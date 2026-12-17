import { useEffect, useRef } from "react";

/** Adaptive fallback when webhooks already invalidated server caches. */
const BASE_INTERVAL_MS = 20_000;
const MAX_BACKOFF_MS = 120_000;
const DETAIL_INTERVAL_MS = 12_000;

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
  /** Detail views poll a bit more often than list views. */
  mode?: "list" | "detail";
  revalidator: RevalidatorLike;
}) {
  const {
    enabled,
    paused = false,
    failed = false,
    mode = "list",
    revalidator,
  } = options;
  const baseIntervalMs =
    mode === "detail" ? DETAIL_INTERVAL_MS : BASE_INTERVAL_MS;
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
      if (!failed) backoffMsRef.current = baseIntervalMs;
    }
  }, [baseIntervalMs, failed, revalidator.state]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    backoffMsRef.current = baseIntervalMs;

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
        : baseIntervalMs;
      timerRef.current = window.setTimeout(() => {
        const started = canRefresh();
        refreshNow();
        if (started && failedRef.current) {
          backoffMsRef.current = Math.min(
            backoffMsRef.current * 2,
            MAX_BACKOFF_MS,
          );
        } else if (!failedRef.current) {
          backoffMsRef.current = baseIntervalMs;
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

    // Immediate sync when the merchant opens / returns to the document.
    refreshNow();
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
  }, [baseIntervalMs, enabled]);
}
