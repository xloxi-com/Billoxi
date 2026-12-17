import { useEffect, useRef } from "react";

const BASE_INTERVAL_MS = 30_000;
const MAX_BACKOFF_MS = 120_000;

type RevalidatorLike = {
  state: string;
  revalidate: () => void;
};

/**
 * Lightweight current Sales Order refresh for a visible, online tab.
 * Does not change Shopify orders. Background revalidation keeps existing
 * React Router data on screen, so menus, dialogs, and scroll stay intact.
 */
export function useCurrentSalesOrderRefresh(options: {
  enabled: boolean;
  paused?: boolean;
  failed?: boolean;
  revalidator: RevalidatorLike;
}) {
  const { enabled, paused = false, failed = false, revalidator } = options;
  const revalidatorRef = useRef(revalidator);
  revalidatorRef.current = revalidator;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const failedRef = useRef(failed);
  failedRef.current = failed;
  const backoffMsRef = useRef(BASE_INTERVAL_MS);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (revalidator.state === "idle") {
      inFlightRef.current = false;
      if (!failed) backoffMsRef.current = BASE_INTERVAL_MS;
    }
  }, [failed, revalidator.state]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const canRefresh = () => {
      if (pausedRef.current) return false;
      if (document.visibilityState !== "visible") return false;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return false;
      }
      if (inFlightRef.current) return false;
      if (revalidatorRef.current.state !== "idle") return false;
      return true;
    };

    const refreshNow = () => {
      if (!canRefresh()) return;
      inFlightRef.current = true;
      revalidatorRef.current.revalidate();
    };

    const schedule = () => {
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (document.visibilityState !== "visible") return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return;
      }
      const delay = failedRef.current
        ? backoffMsRef.current
        : BASE_INTERVAL_MS;
      timerRef.current = window.setTimeout(() => {
        const started = canRefresh();
        refreshNow();
        if (started && failedRef.current) {
          backoffMsRef.current = Math.min(
            backoffMsRef.current * 2,
            MAX_BACKOFF_MS,
          );
        } else if (!failedRef.current) {
          backoffMsRef.current = BASE_INTERVAL_MS;
        }
        schedule();
      }, delay);
    };

    const onVisible = () => {
      if (document.visibilityState !== "visible") {
        if (timerRef.current != null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        return;
      }
      refreshNow();
      schedule();
    };

    const onOffline = () => {
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const onOnline = () => {
      refreshNow();
      schedule();
    };

    window.addEventListener("focus", refreshNow);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    schedule();

    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
      window.removeEventListener("focus", refreshNow);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [enabled]);
}
