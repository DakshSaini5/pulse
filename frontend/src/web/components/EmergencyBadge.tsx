import React from 'react';
import { getEmergencyPresentation, PresentationSurface } from '@core/utils/hospitalPresentation';

interface EmergencyBadgeProps {
  hospital: {
    emergencyStatus?: string | null;
    emergencyAvailable?: boolean | null;
    emergencyVerified?: boolean | null;
  };
  surface?: PresentationSurface;
  className?: string;
}

export const EmergencyBadge: React.FC<EmergencyBadgeProps> = ({ hospital, surface = 'card', className = '' }) => {
  const info = getEmergencyPresentation(hospital, surface);
  if (!info.showBadge) return null;

  const toneClasses: Record<typeof info.tone, string> = {
    verified: 'bg-emerald-50 text-[#12805C] border-[#12805C]/30 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-700/50',
    info: 'bg-blue-50 text-[#1A3BAA] border-blue-200 dark:bg-blue-950/30 dark:text-blue-300 dark:border-blue-800/60',
    unverified: 'bg-amber-50 text-amber-800 border-amber-300/60 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-700/50',
    neutral: 'bg-slate-50 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
  };

  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded text-xs font-semibold border ${toneClasses[info.tone]} ${className}`}>
      {info.label}
    </span>
  );
};

export default EmergencyBadge;
