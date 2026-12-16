import { Hospital } from '@prisma/client';
import { classifyHospital, isMultispecialityCandidate } from './hospitalIntegrity';

export type RecommendationContextMode =
  | 'nearby'
  | 'specialty'
  | 'emergency'
  | 'comparison'
  | 'rating';

// Calculates straight-line distance in km using the Haversine Formula
export const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
  const R = 6371;
  const dLat = (lat2 - lat1) * (Math.PI / 180);
  const dLon = (lon2 - lon1) * (Math.PI / 180);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * (Math.PI / 180)) *
      Math.cos(lat2 * (Math.PI / 180)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

export interface HospitalWithSpecialties extends Partial<Hospital> {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  rating?: number;
  emergencyAvailable?: boolean;
  specialties: Array<{
    specialty: {
      name: string;
      description?: string;
    };
  }>;
}

export interface ScoreHospitalOptions {
  mode?: RecommendationContextMode;
  reviewCount?: number;
  verifiedRating?: number;
  emergencyVerified?: boolean;
}

export const scoreHospital = (
  hospital: HospitalWithSpecialties,
  targetSpecialty: string,
  userLat: number | null,
  userLng: number | null,
  options?: ScoreHospitalOptions
) => {
  const mode: RecommendationContextMode = options?.mode || (targetSpecialty && targetSpecialty !== 'General' ? 'specialty' : 'nearby');
  const reviewCount = options?.reviewCount ?? 0;
  const verifiedRating =
    reviewCount > 0 && typeof options?.verifiedRating === 'number'
      ? options.verifiedRating
      : reviewCount > 0 && typeof hospital.rating === 'number'
        ? hospital.rating
        : 0;
  const emergencyVerified = Boolean(options?.emergencyVerified);

  const hasValidOrigin =
    typeof userLat === 'number' &&
    typeof userLng === 'number' &&
    Number.isFinite(userLat) &&
    Number.isFinite(userLng);

  const distance = hasValidOrigin
    ? calculateDistance(userLat, userLng, hospital.latitude, hospital.longitude)
    : null;

  let distanceScore = 50;
  if (distance !== null) {
    if (distance <= 2) distanceScore = 100;
    else if (distance <= 5) distanceScore = 85;
    else if (distance <= 10) distanceScore = 70;
    else if (distance <= 20) distanceScore = 50;
    else distanceScore = 25;
  }

  const normalizedTarget = (targetSpecialty || '').trim().toLowerCase();
  const hasExplicitSpecialty =
    Boolean(normalizedTarget) &&
    hospital.specialties.some((s) => s.specialty.name.toLowerCase() === normalizedTarget);

  const classification = classifyHospital(hospital.name, {
    specialtyNames: hospital.specialties.map((s) => s.specialty.name),
  });
  const isInferredMultispeciality =
    !hasExplicitSpecialty &&
    Boolean(normalizedTarget) &&
    normalizedTarget !== 'general' &&
    isMultispecialityCandidate(hospital.name, classification);

  const specialtyScore = hasExplicitSpecialty ? 100 : isInferredMultispeciality ? 65 : 0;

  // Never boost unverified/seeded ratings; only genuine Pulse reviews contribute
  const ratingScore = reviewCount > 0 ? Math.min(100, (verifiedRating / 5.0) * 100) : 0;

  // Emergency score distinguishes confirmed ER vs reported-unverified vs unknown
  const emergencyScore = emergencyVerified
    ? 100
    : hospital.emergencyAvailable
      ? 60
      : 20;

  // Metadata completeness bonus (phone/website/address) without penalizing clinics harshly
  const completenessScore =
    (hospital.phone ? 40 : 0) + (hospital.website ? 30 : 0) + (hospital.specialties.length > 0 ? 30 : 0);

  let totalScore = 0;
  switch (mode) {
    case 'emergency':
      totalScore = Math.round(emergencyScore * 0.55 + distanceScore * 0.40 + completenessScore * 0.05);
      break;
    case 'specialty':
      totalScore = Math.round(
        specialtyScore * 0.50 +
          distanceScore * 0.35 +
          (reviewCount > 0 ? ratingScore * 0.10 : completenessScore * 0.10) +
          completenessScore * 0.05
      );
      break;
    case 'rating':
      totalScore = Math.round(
        (reviewCount > 0 ? ratingScore * 0.65 : 0) + distanceScore * 0.25 + completenessScore * 0.10
      );
      break;
    case 'comparison':
      totalScore = Math.round(
        specialtyScore * 0.35 +
          distanceScore * 0.30 +
          completenessScore * 0.20 +
          (reviewCount > 0 ? ratingScore * 0.15 : 0)
      );
      break;
    case 'nearby':
    default:
      totalScore = Math.round(distanceScore * 0.70 + completenessScore * 0.20 + (reviewCount > 0 ? ratingScore * 0.10 : 0));
      break;
  }

  const parts: string[] = [];
  if (hasExplicitSpecialty) {
    parts.push(`lists ${targetSpecialty}`);
  } else if (isInferredMultispeciality) {
    parts.push(`multispeciality candidate for ${targetSpecialty} (confirm with hospital)`);
  }
  if (distance !== null) {
    parts.push(`${distance.toFixed(1)} km straight-line distance`);
  }
  if (reviewCount > 0) {
    parts.push(`${verifiedRating.toFixed(1)}/5 Pulse rating (${reviewCount} reviews)`);
  }
  if (emergencyVerified) {
    parts.push('verified 24/7 emergency');
  } else if (hospital.emergencyAvailable) {
    parts.push('emergency reported (unverified)');
  }

  const explanation =
    parts.length > 0 ? `Matched: ${parts.join(', ')}.` : 'Matched nearby healthcare facility.';

  return {
    score: totalScore,
    distance,
    explanation,
  };
};
