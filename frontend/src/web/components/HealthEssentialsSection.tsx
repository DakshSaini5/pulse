import React, { useRef, useState } from 'react';
import { Droplets, Footprints, Moon, Pill, ShieldCheck } from 'lucide-react';

interface HealthEssentialItem {
  id: string;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

export const HEALTH_ESSENTIALS: HealthEssentialItem[] = [
  {
    id: 'stay-hydrated',
    title: 'Stay hydrated',
    description:
      'Drink water regularly throughout the day. Your fluid needs may increase in hot weather or during physical activity.',
    icon: Droplets,
  },
  {
    id: 'keep-moving',
    title: 'Keep moving',
    description: 'Break up long periods of sitting with short walks or gentle movement.',
    icon: Footprints,
  },
  {
    id: 'sleep-well',
    title: 'Sleep well',
    description: 'Maintain a consistent sleep schedule to support your overall health.',
    icon: Moon,
  },
  {
    id: 'medication-safety',
    title: 'Medication safety',
    description: 'Check with your doctor or pharmacist before changing your prescribed medication.',
    icon: Pill,
  },
  {
    id: 'be-prepared',
    title: 'Be prepared',
    description: 'Keep your emergency contacts and important medical information up to date.',
    icon: ShieldCheck,
  },
];

export const HealthEssentialsSection: React.FC = () => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const firstCard = el.firstElementChild as HTMLElement | null;
    const step = firstCard ? firstCard.offsetWidth + 12 : 272;
    const nextIndex = Math.round(el.scrollLeft / step);
    const clamped = Math.max(0, Math.min(HEALTH_ESSENTIALS.length - 1, nextIndex));
    if (clamped !== activeIndex) {
      setActiveIndex(clamped);
    }
  };

  const scrollToCard = (index: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const target = el.children.item(index) as HTMLElement | null;
    if (target) {
      el.scrollTo({ left: target.offsetLeft - el.offsetLeft, behavior: 'smooth' });
      setActiveIndex(index);
    }
  };

  return (
    <section aria-labelledby="health-essentials-heading" className="w-full">
      <div className="flex items-center justify-between mb-3">
        <h2
          id="health-essentials-heading"
          className="text-lg sm:text-xl font-bold text-[#121414] dark:text-white tracking-tight text-left"
        >
          Health essentials
        </h2>
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        role="region"
        aria-label="Health essentials cards"
        className="flex overflow-x-auto gap-3 pb-2 snap-x snap-mandatory hide-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0"
      >
        {HEALTH_ESSENTIALS.map((item) => {
          const Icon = item.icon;
          return (
            <article
              key={item.id}
              className="w-[260px] sm:w-[272px] shrink-0 snap-start bg-white dark:bg-slate-900 border border-[#E5E7EB] dark:border-slate-800 rounded-xl p-4 flex flex-col gap-2.5 text-left"
            >
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg bg-[#EEF2FC] dark:bg-blue-950/50 text-[#1A3BAA] dark:text-blue-400 flex items-center justify-center shrink-0">
                  <Icon className="w-4 h-4" />
                </span>
                <h3 className="text-[15px] font-semibold text-[#121414] dark:text-white leading-snug">
                  {item.title}
                </h3>
              </div>
              <p className="text-[13px] text-[#4B5563] dark:text-slate-400 leading-relaxed">
                {item.description}
              </p>
            </article>
          );
        })}
      </div>

      <div className="flex items-center justify-center gap-1.5 mt-2.5" aria-label="Card pagination">
        {HEALTH_ESSENTIALS.map((item, idx) => {
          const isActive = idx === activeIndex;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => scrollToCard(idx)}
              aria-label={`View ${item.title}`}
              aria-current={isActive ? 'true' : undefined}
              className={`h-1.5 rounded-full transition-all duration-200 ${
                isActive
                  ? 'w-5 bg-[#1A3BAA] dark:bg-blue-400'
                  : 'w-1.5 bg-slate-300 dark:bg-slate-700 hover:bg-slate-400 dark:hover:bg-slate-600'
              }`}
            />
          );
        })}
      </div>
    </section>
  );
};

export default HealthEssentialsSection;
