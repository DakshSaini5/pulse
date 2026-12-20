import React, { useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { hospitalAPI, Hospital } from '@core/services/api';
import { useUserLocation } from '@core/context/LocationContext';
import { 
  ArrowLeft, MapPin, Phone, Globe, Clock, Star, 
  AlertCircle, Heart, User, CheckCircle2, ShieldCheck
} from 'lucide-react';
import { useAuth } from '@core/context/AuthContext';
import { formatIndianPhoneNumber, getDialerHref } from '@core/utils/phoneFormatter';
import { buildHospitalGoogleSearchUrl, handleExternalLinkClick, hasGenuinePulseRating } from '@core/utils/hospitalLinks';
import { getConsultationFeePresentation, getDistancePresentation } from '@core/utils/hospitalPresentation';
import { formatCoordinate, formatRating } from '@core/utils/safeFormat';
import EmergencyBadge from '../components/EmergencyBadge';
import { getHospitalLocality } from '@core/utils/utils';
import toast from 'react-hot-toast';

export const HospitalDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const specParam = searchParams.get('specialty') || undefined;
  
  const queryClient = useQueryClient();
  const { searchCoords, hasUsableLocation } = useUserLocation();
  const activeLat = hasUsableLocation && searchCoords ? searchCoords.latitude : undefined;
  const activeLng = hasUsableLocation && searchCoords ? searchCoords.longitude : undefined;
  const latKey = formatCoordinate(activeLat, 3, { min: -90, max: 90 }) ?? 'none';
  const lngKey = formatCoordinate(activeLng, 3, { min: -180, max: 180 }) ?? 'none';

  // PT-018: new reviews start with NO selected stars (deliberate 1-5 selection required)
  const [reviewRating, setReviewRating] = useState<number | null>(null);
  const [reviewText, setReviewText] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);
  const [deletingReview, setDeletingReview] = useState(false);

  const detailQuery = useQuery<Hospital>({
    queryKey: ['hospitals', 'detail', id, { latKey, lngKey, specParam: specParam || '' }],
    queryFn: () => hospitalAPI.getById(id!, activeLat, activeLng, specParam),
    enabled: Boolean(id),
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const reviewsQuery = useQuery({
    queryKey: ['hospitals', 'reviews', id],
    queryFn: () => hospitalAPI.getReviews(id!),
    enabled: Boolean(id),
    staleTime: 60 * 1000,
  });

  const myReviewQuery = useQuery({
    queryKey: ['account', user?.id, 'hospitalReview', id],
    queryFn: () => hospitalAPI.getMyReview(id!),
    enabled: Boolean(id && user?.id),
    staleTime: 60 * 1000,
  });

  const hospital = detailQuery.data ?? null;
  const loading = detailQuery.isLoading;
  const reviews = reviewsQuery.data?.reviews ?? [];
  const totalReviews = reviewsQuery.data?.pagination?.total ?? 0;
  const myReview = myReviewQuery.data ?? null;

  // Reset form state cleanly whenever switching hospitals; prepopulate only when user has an existing review (PT-018)
  useEffect(() => {
    if (myReview) {
      setReviewRating(myReview.rating);
      setReviewText(myReview.reviewText);
    } else {
      setReviewRating(null);
      setReviewText('');
    }
  }, [id, myReview?.id, myReview?.rating, myReview?.reviewText]);

  const fetchDetails = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['hospitals', 'detail', id] }),
      queryClient.invalidateQueries({ queryKey: ['hospitals', 'reviews', id] }),
      queryClient.invalidateQueries({ queryKey: ['account', user?.id, 'hospitalReview', id] }),
      queryClient.invalidateQueries({ queryKey: ['hospitals', 'search'] }),
    ]);
  };

  useEffect(() => {
    if (hospital) {
      document.title = `${hospital.name} | Pulse`;
      const metaDesc = document.querySelector('meta[name="description"]');
      if (metaDesc) metaDesc.setAttribute('content', `${hospital.name} in ${hospital.address}. View specialties, emergency availability, and contact information.`);
    }
  }, [hospital]);

  const handleAddReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id) return;
    
    if (!user) {
      toast.error("Please sign in to submit a review.");
      return;
    }

    if (reviewRating === null || reviewRating < 1 || reviewRating > 5) {
      toast.error("Please select a star rating between 1 and 5.");
      return;
    }

    if (reviewText.trim().length < 10) {
      toast.error("Your review must be at least 10 characters long.");
      return;
    }
    
    setSubmittingReview(true);
    try {
      if (myReview) {
        await hospitalAPI.updateMyReview(id, reviewRating, reviewText.trim());
        toast.success("Your review has been updated!");
      } else {
        await hospitalAPI.postReview(id, reviewRating, reviewText.trim());
        toast.success("Review submitted successfully!");
      }
      await fetchDetails();
    } catch (err: any) {
      const validationMessage = err.response?.data?.errors
        ? err.response.data.errors.map((e: any) => `${e.field}: ${e.message}`).join('\n')
        : null;
      toast.error(validationMessage || err.response?.data?.message || 'Failed to submit review');
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleDeleteReview = async () => {
    if (!id || !myReview || deletingReview) return;
    setDeletingReview(true);
    try {
      await hospitalAPI.deleteMyReview(id);
      setReviewRating(null);
      setReviewText('');
      toast.success("Your review was deleted.");
      await fetchDetails();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to delete review');
    } finally {
      setDeletingReview(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6 max-w-4xl mx-auto py-12 animate-pulse text-left">
        <div className="h-6 bg-slate-200 dark:bg-slate-700 rounded w-1/4" />
        <div className="h-48 bg-slate-200 dark:bg-slate-700 rounded-2xl" />
        <div className="h-64 bg-slate-200 dark:bg-slate-700 rounded-2xl" />
      </div>
    );
  }

  if (!hospital) {
    return (
      <div className="rounded-2xl p-10 text-center max-w-md mx-auto my-12 bg-white dark:bg-slate-900 border border-pulseBorder dark:border-slate-800">
        <AlertCircle className="w-12 h-12 text-pulseRed mx-auto mb-3" />
        <h2 className="text-xl font-bold text-slate-900 dark:text-white">Hospital not found</h2>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">The hospital listing does not exist or has been removed.</p>
        <Link to="/search" className="mt-5 px-4 py-2 bg-primary text-white rounded-xl text-sm font-semibold inline-block hover:bg-primary-hover transition-colors">
          Back to hospital search
        </Link>
      </div>
    );
  }

  return (
    <div className="w-full max-w-5xl mx-auto space-y-6 pb-16 text-left">
      <Link to="/search" className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors text-sm font-medium">
        <ArrowLeft className="w-4 h-4" />
        Back to hospital list
      </Link>

      {/* Hospital Hero Card */}
      <div className="rounded-2xl p-4 sm:p-6 md:p-8 border border-pulseBorder dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div className="space-y-2">
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tracking-tight">
              {hospital.name}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 flex items-start gap-1.5">
              <MapPin className="w-4 h-4 text-[#1A3BAA] shrink-0 mt-0.5" />
              <span>
                {getHospitalLocality(hospital.address) && getHospitalLocality(hospital.address) !== hospital.address ? (
                  <>
                    <strong className="text-slate-900 dark:text-white font-semibold">{getHospitalLocality(hospital.address)}</strong> — {hospital.address}
                  </>
                ) : (
                  hospital.address
                )}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              to={`/compare?add=${hospital.id}`}
              className="px-4 py-2 border border-pulseBorder dark:border-slate-700 rounded-xl text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              Compare hospital
            </Link>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2 text-sm font-semibold">
          {hasGenuinePulseRating({ rating: hospital.rating, reviewCount: totalReviews, ratingVerified: hospital.ratingVerified }) ? (
            <span className="flex items-center gap-1.5 text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-lg text-sm font-semibold">
              <Star className="w-4 h-4 fill-[#B45309] text-[#B45309]" />
              <span>Pulse rating {formatRating(hospital.rating)} ({totalReviews} reviews)</span>
            </span>
          ) : (
            <a
              href={buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'reviews and rating')}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'reviews and rating'))}
              className="flex items-center gap-1.5 text-[#1A3BAA] dark:text-blue-400 bg-[#EEF2FC] dark:bg-blue-950/40 px-3 py-1.5 rounded-lg text-sm font-semibold hover:underline"
            >
              <Star className="w-4 h-4 text-[#1A3BAA] dark:text-blue-400" />
              <span>Search rating on Google</span>
            </a>
          )}

          <EmergencyBadge hospital={hospital} surface="detail" className="px-3 py-1.5 rounded-lg text-sm" />

          {getDistancePresentation(hospital.distance, hasUsableLocation) ? (
            <span className="bg-[#EEF2FC] dark:bg-blue-950/50 text-[#1A3BAA] dark:text-blue-300 border border-[#1A3BAA]/20 dark:border-blue-800/60 px-3 py-1.5 rounded-lg text-sm font-medium">
              {getDistancePresentation(hospital.distance, hasUsableLocation)} from your location
            </span>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
        {/* Left column: Specialties & Reviews */}
        <div className="md:col-span-8 space-y-6">
          {/* Specialties */}
          <div className="rounded-2xl p-4 sm:p-6 md:p-8 border border-pulseBorder dark:border-slate-800 bg-white dark:bg-slate-900 space-y-5">
            <h2 className="text-lg font-bold text-slate-900 dark:text-white border-b border-pulseBorder dark:border-slate-800 pb-3">
              Departments and specialties
            </h2>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {hospital.specialties && hospital.specialties.length > 0 ? (
                hospital.specialties.map((spec, index) => (
                  <div key={index} className="p-4 bg-surface dark:bg-slate-800 border border-pulseBorder dark:border-slate-700 rounded-xl space-y-2">
                    <span className="text-sm font-bold text-slate-900 dark:text-white block">
                      {spec.specialty.name}
                    </span>
                    <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                      {spec.specialty.description}
                    </p>
                    <div className="pt-2 border-t border-pulseBorder dark:border-slate-700 flex justify-between items-center text-sm text-slate-600 dark:text-slate-400">
                      <span>Consultation fee</span>
                      {getConsultationFeePresentation(spec) ? (
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {getConsultationFeePresentation(spec)}
                        </span>
                      ) : (
                        <a
                          href={buildHospitalGoogleSearchUrl(hospital.name, hospital.address, `${spec.specialty.name} consultation fee`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hospital.name, hospital.address, `${spec.specialty.name} consultation fee`))}
                          className="text-xs font-semibold text-[#1A3BAA] dark:text-blue-400 hover:underline"
                        >
                          Check fee on Google
                        </a>
                      )}
                    </div>
                  </div>
                ))
              ) : (
                <div className="col-span-full p-4 bg-surface dark:bg-slate-800 border border-pulseBorder dark:border-slate-700 rounded-xl flex items-center justify-between gap-3">
                  <span className="text-sm text-slate-600 dark:text-slate-400">Department list not available.</span>
                  <a
                    href={buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'departments and specialties')}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'departments and specialties'))}
                    className="text-sm font-semibold text-[#1A3BAA] dark:text-blue-400 hover:underline shrink-0"
                  >
                    Search departments on Google
                  </a>
                </div>
              )}
            </div>
          </div>

          {/* Reviews section - "Patient" word banned */}
          <div className="rounded-2xl p-4 sm:p-6 md:p-8 border border-pulseBorder dark:border-slate-800 bg-white dark:bg-slate-900 space-y-6">
            <h2 className="text-lg font-bold text-slate-900 dark:text-white border-b border-pulseBorder dark:border-slate-800 pb-3">
              {totalReviews > 0 ? `Hospital reviews (${totalReviews})` : 'Hospital reviews'}
            </h2>

            {/* Compose Review form */}
            <form onSubmit={handleAddReview} className="space-y-4 bg-surface dark:bg-slate-800 border border-pulseBorder dark:border-slate-700 p-4 rounded-xl">
              <span className="text-sm font-semibold text-slate-900 dark:text-white block">
                {myReview ? 'Edit your review' : 'Leave a review for this hospital'}
              </span>
              
              <div className="flex items-center gap-3">
                <span className="text-sm text-slate-600 dark:text-slate-400">Rating:</span>
                <div className="flex gap-1" role="radiogroup" aria-label="Select hospital rating">
                  {[1, 2, 3, 4, 5].map(num => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => setReviewRating(num)}
                      className="p-1 rounded transition-colors"
                      aria-label={`Rate ${num} star${num > 1 ? 's' : ''}`}
                      aria-checked={reviewRating === num}
                      role="radio"
                    >
                      <Star className={`w-5 h-5 ${reviewRating !== null && num <= reviewRating ? 'fill-amber-400 text-amber-400' : 'text-slate-300 dark:text-slate-600'}`} />
                    </button>
                  ))}
                </div>
                {reviewRating === null && (
                  <span className="text-xs text-slate-500">Select 1–5 stars</span>
                )}
              </div>

              <textarea
                value={reviewText}
                onChange={(e) => setReviewText(e.target.value)}
                placeholder="Share details of your experience (care quality, waiting time, staff cleanliness)..."
                rows={3}
                required
                className="w-full bg-white dark:bg-slate-900 border border-pulseBorder dark:border-slate-700 rounded-xl p-3 text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary resize-none"
              />
              <p className="text-sm text-slate-500">Reviews help other people make informed healthcare decisions (minimum 10 characters).</p>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={submittingReview || reviewRating === null || reviewText.trim().length < 10}
                  className="px-4 py-2 bg-[#1A3BAA] hover:bg-[#142E86] text-white text-sm font-semibold rounded-xl disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {submittingReview ? 'Saving...' : myReview ? 'Update review' : 'Submit review'}
                </button>
                {myReview && (
                  <button
                    type="button"
                    onClick={handleDeleteReview}
                    disabled={deletingReview}
                    className="px-4 py-2 border border-red-200 dark:border-red-900/50 text-[#C62828] dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-sm font-semibold rounded-xl disabled:opacity-50 transition-colors"
                  >
                    {deletingReview ? 'Deleting...' : 'Delete review'}
                  </button>
                )}
              </div>
            </form>

            <div className="space-y-3">
              {reviews.length === 0 ? (
                <p className="text-sm text-slate-500 py-2">No reviews yet. Be the first to share your experience with this hospital.</p>
              ) : (
                reviews.map((rev) => (
                  <div key={rev.id} className="p-4 border border-pulseBorder dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 space-y-2">
                    <div className="flex justify-between items-center">
                      <div className="flex items-center gap-2">
                        <div className="w-8 h-8 rounded-lg bg-[#EEF2FC] text-[#1A3BAA] flex items-center justify-center text-sm font-bold">
                          <User className="w-4 h-4" />
                        </div>
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">{rev.user.name}</span>
                      </div>
                      <span className="text-sm text-slate-400">{new Date(rev.createdAt).toLocaleDateString()}</span>
                    </div>
                    <div className="flex gap-0.5">
                      {[1, 2, 3, 4, 5].map(n => (
                        <Star key={n} className={`w-4 h-4 ${n <= rev.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300 dark:text-slate-700'}`} />
                      ))}
                    </div>
                    <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">{rev.reviewText}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Right column: Contact & Facility Verification */}
        <div className="md:col-span-4 space-y-6">
          <div className="rounded-2xl p-6 border border-pulseBorder dark:border-slate-800 bg-white dark:bg-slate-900 space-y-5">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Hospital contact
            </h3>
            
            <div className="space-y-4 text-sm font-medium">
              {hospital.workingHours && !hospital.workingHours.toLowerCase().includes('contact facility') ? (
                <div className="flex items-start gap-3">
                  <Clock className="w-5 h-5 text-[#1A3BAA] shrink-0 mt-0.5" />
                  <div>
                    <span className="text-sm text-slate-500 font-semibold block">Visiting and OPD hours</span>
                    <span className="text-sm text-slate-900 dark:text-white mt-1 block">{hospital.workingHours}</span>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-3">
                  <Clock className="w-5 h-5 text-[#1A3BAA] shrink-0 mt-0.5" />
                  <div>
                    <span className="text-sm text-slate-500 font-semibold block">Visiting and OPD hours</span>
                    <a
                      href={buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'opening hours and OPD timings')}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'opening hours and OPD timings'))}
                      className="text-sm text-[#1A3BAA] dark:text-blue-400 hover:underline mt-1 block font-semibold"
                    >
                      Search OPD & opening hours on Google
                    </a>
                  </div>
                </div>
              )}

              <div className="flex items-start gap-3">
                <Phone className="w-5 h-5 text-[#1A3BAA] shrink-0 mt-0.5" />
                <div>
                  <span className="text-sm text-slate-500 font-semibold block">Telephone</span>
                  {hospital.phone ? (
                    <div>
                      <a href={getDialerHref(hospital.phone, hospital.address)} className="text-base text-[#1A3BAA] hover:underline mt-1 block font-bold">
                        {formatIndianPhoneNumber(hospital.phone, hospital.address)}
                      </a>
                      <p className="text-sm text-slate-500 mt-1">Call the hospital to confirm before visiting.</p>
                    </div>
                  ) : (
                    <a 
                      href={buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'phone number')}
                      target="_blank" 
                      rel="noopener noreferrer"
                      onClick={(e) => handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'phone number'))}
                      className="text-[#1A3BAA] dark:text-blue-400 hover:underline mt-1 block font-semibold flex items-center gap-1"
                    >
                      <span>Search helpline on Google</span>
                      <Globe className="w-4 h-4 text-slate-400" />
                    </a>
                  )}
                </div>
              </div>

              {hospital.website ? (
                <div className="flex items-start gap-3">
                  <Globe className="w-5 h-5 text-[#1A3BAA] shrink-0 mt-0.5" />
                  <div>
                    <span className="text-sm text-slate-500 font-semibold block">Website</span>
                    <a
                      href={hospital.website.startsWith('http') ? hospital.website : `https://${hospital.website}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => handleExternalLinkClick(e, hospital.website!.startsWith('http') ? hospital.website! : `https://${hospital.website}`)}
                      className="text-sm text-[#1A3BAA] dark:text-blue-400 hover:underline mt-1 block break-all"
                    >
                      {hospital.website}
                    </a>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-3">
                  <Globe className="w-5 h-5 text-[#1A3BAA] shrink-0 mt-0.5" />
                  <div>
                    <span className="text-sm text-slate-500 font-semibold block">Website</span>
                    <a
                      href={buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'official website')}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'official website'))}
                      className="text-sm text-[#1A3BAA] dark:text-blue-400 hover:underline mt-1 block font-semibold"
                    >
                      Search official website on Google
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Honest Listing Guarantee */}
          <div className="rounded-2xl p-6 border border-pulseBorder dark:border-slate-800 bg-surface dark:bg-slate-900 space-y-3">
            <div className="flex items-center gap-2 text-[#1A3BAA] font-bold text-sm">
              <ShieldCheck className="w-5 h-5" />
              <span>Unbiased listing</span>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              This hospital profile is compiled from public directory information. Pulse does not accept payment to alter rankings or promote specific hospitals.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default HospitalDetail;
