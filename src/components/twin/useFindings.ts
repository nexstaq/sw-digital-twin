"use client";

import { useEffect, useState } from "react";
import type { FindingSet } from "@/lib/security/types";

/** The latest security scan of a repo, for rating the map's connections. Maintainers only (the server refuses anyone else): a refusal is just "no scan", never an error on the map. */
export function useFindings(enabled: boolean, repo: string): { set: FindingSet | null; loaded: boolean } {
  const [state, setState] = useState<{ set: FindingSet | null; loaded: boolean }>({ set: null, loaded: false });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    (async () => {
      try {
        const r = await fetch(`/api/security/findings?repo=${encodeURIComponent(repo)}`, { cache: "no-store" });
        const set = r.ok ? ((await r.json()) as { set: FindingSet | null }).set : null;
        if (live) setState({ set, loaded: true });
      } catch { if (live) setState({ set: null, loaded: true }); }
    })();
    return () => { live = false; };
  }, [enabled, repo]);
  return state;
}
