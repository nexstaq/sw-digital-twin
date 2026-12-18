import { create } from "zustand";

import type { Highlight } from "@/lib/ask/types";
import type { TwinGraph } from "@/lib/graph/types";

export type Lens = "overview" | "architecture" | "flow" | "ops" | "risk" | "tour" | "simulate";

interface TwinState {
  path: string[];
  selectedId: string | null;
  /** L2: a block the camera should centre on once its level has been laid out (set by "jump to", cleared when done) */
  focusId: string | null;
  setFocus: (id: string | null) => void;
  lens: Lens;
  /** hours ago; 0 = live */
  scrub: number;
  tourStep: number;
  tourPlaying: boolean;
  /** result of a ⌘K question, rendered on the canvas */
  highlight: Highlight | null;
  paletteOpen: boolean;
  /** Simulate lens: the block being simulated (kept when the camera moves), and the map as the simulation sees it (health from the range, not from the real system) */
  simFocusId: string | null;
  simOverlay: TwinGraph | null;
  setSimOverlay: (g: TwinGraph | null) => void;
  /** incident replay in progress */
  replay: { playing: boolean; speed: 1 | 2 | 4 } | null;
  setReplay: (r: TwinState["replay"]) => void;
  setHighlight: (h: Highlight | null) => void;
  setPalette: (open: boolean) => void;
  setPath: (path: string[]) => void;
  drill: (id: string) => void;
  upTo: (depth: number) => void;
  select: (id: string | null) => void;
  setLens: (l: Lens) => void;
  setScrub: (h: number) => void;
  setTour: (step: number, playing?: boolean) => void;
}

export const useTwin = create<TwinState>((set) => ({
  path: [],
  selectedId: null,
  focusId: null,
  setFocus: (focusId) => set({ focusId }),
  lens: "ops",
  scrub: 0,
  tourStep: 0,
  tourPlaying: true,
  highlight: null,
  paletteOpen: false,
  simFocusId: null,
  simOverlay: null,
  setSimOverlay: (simOverlay) => set({ simOverlay }),
  replay: null,
  setReplay: (replay) => set({ replay }),
  setHighlight: (highlight) => set({ highlight }),
  setPalette: (paletteOpen) => set({ paletteOpen }),
  setPath: (path) => set({ path, selectedId: null }),
  drill: (id) => set((s) => (s.path.at(-1) === id ? s : { path: [...s.path, id], selectedId: null })),
  upTo: (depth) => set((s) => ({ path: s.path.slice(0, depth), selectedId: null })),
  select: (id) => set((s) => ({ selectedId: id, ...(id && s.lens === "simulate" ? { simFocusId: id } : {}) })),
  setLens: (lens) => set({ lens }),
  setScrub: (scrub) => set({ scrub }),
  setTour: (tourStep, playing) => set((s) => ({ tourStep, tourPlaying: playing ?? s.tourPlaying })),
}));
