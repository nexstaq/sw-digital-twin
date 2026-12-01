"use client";

import { useEffect, useMemo, useState } from "react";
import { marksFrom, type OverlayMark } from "@/lib/security/overlay";
import { useTriageFeed } from "./useTriageFeed";

const RECHECK_MS = 5_000; // re-checks the fade even with no new event; cheap, since marksFrom is pure and small

/** Which map blocks an agent touched inside `windowMs`, and how far into their fade-out each one is (Z4). */
export function useLiveActivity(enabled: boolean, repo: string, windowMs: number): Map<string, OverlayMark> {
  const feed = useTriageFeed(enabled, repo);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => setTick((n) => n + 1), RECHECK_MS);
    return () => clearInterval(t);
  }, [enabled]);
  // `tick` is read only to force a recompute on its own timer: marksFrom() calls Date.now() itself when not passed one
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (enabled ? marksFrom(feed.events, windowMs) : new Map()), [enabled, feed.events, windowMs, tick]);
}
