"use client";

import { useState } from "react";
import { Check, ClipboardCopy, PlugZap } from "lucide-react";

/**
 * Connect a project's Claude Code sessions to this map. Mints an agent token for THIS repo (shown once, like the Triage page's
 * webhook panel) and shows the exact command to run in the project's folder. The token goes in the environment, not the command
 * line, so it stays out of shell history.
 */
export function ConnectClaude({ repo }: { repo: string }) {
  const [open, setOpen] = useState(false);
  const [cmd, setCmd] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const create = async () => {
    setBusy(true); setError("");
    try {
      const r = await fetch(`/api/agent-tokens?repo=${encodeURIComponent(repo)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: "Claude Code live" }) });
      const j = (await r.json()) as { secret?: string; error?: string };
      if (!r.ok || !j.secret) { setError(j.error ?? "Could not create a token."); return; }
      setCmd(`TWIN_TOKEN=${j.secret} node /path/to/sw-digital-twin/scripts/sw-twin-connect.mjs --url ${location.origin} --repo ${repo} --dir .`);
    } catch { setError("Could not create a token."); } finally { setBusy(false); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(cmd!); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* blocked */ } };

  return (
    <div className="pointer-events-auto mt-2 border-t border-line pt-2">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1.5 text-ink-dim hover:text-ink">
        <PlugZap size={12} aria-hidden /> Connect a project&apos;s Claude Code
      </button>
      {open && (
        <div className="mt-1.5 space-y-1.5 text-ink-dim">
          <p>Run this once in the project&apos;s folder, then restart Claude Code there. Its sessions appear on this map for <span className="font-mono text-ink">{repo}</span>.</p>
          {cmd === null ? (
            <button type="button" onClick={() => void create()} disabled={busy} className="rounded-md bg-accent px-2.5 py-1 font-medium text-void disabled:opacity-50">{busy ? "Creating…" : "Create a token and show the command"}</button>
          ) : (
            <>
              <div className="flex items-start gap-1.5 rounded-md bg-raised p-1.5">
                <code className="min-w-0 flex-1 break-all font-mono text-[10.5px] text-ink" aria-label="Connect command">{cmd}</code>
                <button type="button" onClick={() => void copy()} aria-label="Copy the command" className="shrink-0 rounded border border-line p-1 text-ink-dim hover:text-ink">{copied ? <Check size={11} /> : <ClipboardCopy size={11} />}</button>
              </div>
              <p className="text-ink-faint">The token is shown once and only posts live events for this repo. Replace <span className="font-mono">/path/to/sw-digital-twin</span> with where you cloned this app. Revoke it any time on the Triage page.</p>
            </>
          )}
          {error && <p role="alert" className="text-failing">{error}</p>}
        </div>
      )}
    </div>
  );
}
