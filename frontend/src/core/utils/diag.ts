import { Capacitor } from '@capacitor/core';

const counters: Record<string, number> = {};
const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
let lifecycleAttached = false;

function isDiagEnabled(): boolean {
  try {
    return typeof window !== 'undefined' && (import.meta.env.DEV || import.meta.env.VITE_ENABLE_DIAG === 'true');
  } catch {
    return false;
  }
}

export function diagCount(key: string): number {
  counters[key] = (counters[key] || 0) + 1;
  return counters[key];
}

export function diagLog(event: string, data?: Record<string, string | number | boolean | null | undefined>) {
  if (!isDiagEnabled()) return;
  const elapsedMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
  const payload = data ? ` ${JSON.stringify(data)}` : '';
  console.log(`[PULSE-DIAG +${elapsedMs}ms] ${event}${payload}`);
}

export function attachGlobalDiagListeners() {
  if (!isDiagEnabled() || lifecycleAttached || typeof window === 'undefined') return;
  lifecycleAttached = true;
  diagLog('diag.init', { platform: Capacitor.getPlatform(), native: Capacitor.isNativePlatform() });
  document.addEventListener('visibilitychange', () => {
    diagLog('doc.visibilitychange', { state: document.visibilityState });
  });
  window.addEventListener('pagehide', (e) => {
    diagLog('win.pagehide', { persisted: (e as PageTransitionEvent).persisted });
  });
  window.addEventListener('pageshow', (e) => {
    diagLog('win.pageshow', { persisted: (e as PageTransitionEvent).persisted });
  });
  window.addEventListener('error', (e) => {
    diagLog('win.error', { message: e.message?.slice(0, 80) });
  });
}
