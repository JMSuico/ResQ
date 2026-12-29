// [Layer: Hooks]
// Responsibility: Automatic polling, interval refresh, and event-based refresh hook for UI values.
// Supports dynamic polling interval with minimum floor, in-flight promise lock, tab visibility guard,
// manual trigger, and last refreshed telemetry.
// Strictly 100% arrow lambdas (=>), ZERO 'any', ZERO emojis.

import { useState, useEffect, useCallback, useRef } from 'react';

const MIN_REFRESH_INTERVAL_MS = 5000;

export interface UseValueRefreshAutoOptions {
  intervalMs?: number;
  enabled?: boolean;
  pauseOnHidden?: boolean;
  onRefresh?: () => void | Promise<void>;
}

export interface UseValueRefreshAutoReturn {
  isRefreshing: boolean;
  lastRefreshedAt: Date;
  refreshNow: () => Promise<void>;
  toggleAutoRefresh: (val?: boolean) => void;
  isEnabled: boolean;
}

export const useValueRefreshAuto = (
  callback?: () => void | Promise<void>,
  options: UseValueRefreshAutoOptions = {}
): UseValueRefreshAutoReturn => {
  const {
    intervalMs = 8000,
    enabled = true,
    pauseOnHidden = true,
    onRefresh
  } = options;

  const [isEnabled, setIsEnabled] = useState<boolean>(enabled);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date>(new Date());

  const savedCallback = useRef<(() => void | Promise<void>) | undefined>(callback || onRefresh);
  const isInFlightRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    setIsEnabled(enabled);
  }, [enabled]);

  useEffect(() => {
    savedCallback.current = callback || onRefresh;
  }, [callback, onRefresh]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      isInFlightRef.current = false;
    };
  }, []);

  const refreshNow = useCallback(async (): Promise<void> => {
    if (!savedCallback.current || isInFlightRef.current) return;
    isInFlightRef.current = true;
    if (isMountedRef.current) {
      setIsRefreshing(true);
    }
    try {
      await savedCallback.current();
      if (isMountedRef.current) {
        setLastRefreshedAt(new Date());
      }
    } catch (err: unknown) {
      console.error('[useValueRefreshAuto] Refresh failed:', err);
    } finally {
      isInFlightRef.current = false;
      if (isMountedRef.current) {
        setIsRefreshing(false);
      }
    }
  }, []);

  const toggleAutoRefresh = useCallback((val?: boolean): void => {
    setIsEnabled((prev) => (val !== undefined ? val : !prev));
  }, []);

  const effectiveIntervalMs = intervalMs > 0 ? Math.max(intervalMs, MIN_REFRESH_INTERVAL_MS) : 0;

  useEffect(() => {
    if (!isEnabled || effectiveIntervalMs <= 0) return;

    const timer = globalThis.setInterval(() => {
      if (pauseOnHidden && typeof document !== 'undefined' && document.hidden) {
        return;
      }
      if (isInFlightRef.current) {
        return;
      }
      void refreshNow();
    }, effectiveIntervalMs);

    return () => {
      globalThis.clearInterval(timer);
    };
  }, [isEnabled, effectiveIntervalMs, pauseOnHidden, refreshNow]);

  // Trigger a single clean refresh when returning to a visible tab
  useEffect(() => {
    if (!isEnabled || !pauseOnHidden || typeof document === 'undefined') return;

    const handleVisibility = (): void => {
      if (!document.hidden && !isInFlightRef.current) {
        void refreshNow();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isEnabled, pauseOnHidden, refreshNow]);

  return {
    isRefreshing,
    lastRefreshedAt,
    refreshNow,
    toggleAutoRefresh,
    isEnabled
  };
};

export default useValueRefreshAuto;
