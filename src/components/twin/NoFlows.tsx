"use client";

import { Check, Copy, Route } from "lucide-react";
import { useMemo, useState } from "react";
import { starterFlows } from "@/lib/flows/starter";
import type { TwinGraph } from "@/lib/graph/types";

/** Shown instead of the flow picker when no flow could be traced: says why, and offers a starter file to declare them by hand. */
export function NoFlows({ graph }: { graph: TwinGraph }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const starter = useMemo(() => starterFlows(graph), [graph]);
  const copy = () => { void navigator.clipboard?.writeText(starter.yaml).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {}); };
  return (
    <div className="pointer-events-auto absolute bottom-14 right-3 z-20 w-80 rounded-xl border border-line bg-surface/95 p-2.5 text-xs shadow-xl backdrop-blur" data-testid="no-flows">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-2 text-left text-ink">
        <Route size={14} className="text-ink-faint" aria-hidden />
        <span className="font-medium">No flows traced</span>
        <span className="ml-auto text-ink-dim">{open ? "Hide" : "Why?"}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2 text-ink-dim">
          <p>A flow is traced when a route&apos;s code (or the files it imports) shows what it touches. Nothing on this map had enough to trace, so none is drawn: a guessed path would look like a fact.</p>
          <p>If this map was scanned before flows existed, rescan it. Otherwise you can <span className="text-ink">declare the paths that matter</span> in <span className="font-mono">.twin/flows.yml</span>; declared flows are checked against this map and shown as declared.</p>
          <div className="rounded-md bg-raised p-2">
            <div className="mb-1 flex items-center justify-between text-[11px] text-ink-faint">
              <span>{starter.suggestions ? `A draft from this map (${starter.suggestions})` : "An example"}</span>
              <button type="button" onClick={copy} className="inline-flex items-center gap-1 text-accent hover:underline" data-testid="copy-starter">{copied ? <Check size={11} aria-hidden /> : <Copy size={11} aria-hidden />}{copied ? "Copied" : "Copy"}</button>
            </div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[10px] leading-snug text-ink" data-testid="starter-yaml">{starter.yaml}</pre>
          </div>
          <p className="text-[11px] text-ink-faint">Commit it to the repository and rescan. A step with no known link to the one before shows as &quot;declared, no link known&quot; until telemetry or code confirms it.</p>
        </div>
      )}
    </div>
  );
}
