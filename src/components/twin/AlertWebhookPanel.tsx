"use client";

import { useCallback, useEffect, useState } from "react";
import { BellRing, Check, Copy, Trash2 } from "lucide-react";

interface Config { url: string; createdBy: string; createdAt: number }
interface Created { secret: string }

/**
 * T2: a maintainer-configured outbound webhook, POSTed a signed alert whenever a telemetry series' health
 * transitions (never on every unchanged poll of an ongoing incident). Only for people with push access.
 */
export function AlertWebhookPanel({ repo }: { repo: string }) {
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<Config | null | undefined>(undefined);
  const [made, setMade] = useState<Created | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const q = `/api/alert-webhook?repo=${encodeURIComponent(repo)}`;

  const load = useCallback(async () => {
    const r = await fetch(q, { cache: "no-store" });
    if (r.ok) setConfig(((await r.json()) as { webhook: Config | null }).webhook);
  }, [q]);
  useEffect(() => { if (open) void load(); }, [open, load]); // eslint-disable-line react-hooks/set-state-in-effect

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const r = await fetch(q, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: url.trim() }) });
      const d = (await r.json()) as { secret?: string; error?: string };
      if (!r.ok) throw new Error(d.error ?? "Could not save the webhook.");
      setMade({ secret: d.secret! }); setUrl(""); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save the webhook."); } finally { setBusy(false); }
  };
  const remove = async () => {
    const r = await fetch(q, { method: "DELETE" });
    if (r.ok) { setMade(null); await load(); } else setError("Could not remove the webhook.");
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { setError("Copy failed. Select the text and copy it."); }
  };

  return (
    <section aria-label="Alert webhook">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-faint hover:text-ink-dim"><BellRing size={12} aria-hidden /> Alert webhook</button>
      {open && (
        <div className="mt-2 space-y-3 rounded-xl border border-line bg-surface p-3 text-xs">
          <p className="text-ink-dim">POSTed, signed, whenever a telemetry series&rsquo; health changes state - never on every unchanged check of an ongoing incident. One webhook per repository; saving a new one replaces it.</p>
          {made && (
            <div className="space-y-1.5 rounded-lg border border-accent/40 bg-accent/10 p-2">
              <p className="font-medium text-ink">Copy the signing secret now. It won&apos;t be shown again.</p>
              <button onClick={() => copy(made.secret)} className="flex w-full items-center gap-1.5 truncate rounded bg-raised px-2 py-1 text-left font-mono text-[11px]">{copied ? <Check size={12} /> : <Copy size={12} />}<span className="truncate">{made.secret}</span></button>
              <p className="text-ink-faint">Verify each delivery with its <code>x-twin-signature-256</code> header: <code>sha256=hmac(secret, body)</code>.</p>
            </div>
          )}
          {config === null && (
            <form onSubmit={(e) => { e.preventDefault(); void create(); }} className="flex gap-1.5">
              <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-receiver.example.com/hook" aria-label="Webhook URL" className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-2.5 py-1.5 font-mono outline-none focus:border-accent" />
              <button disabled={busy || !url.trim()} className="rounded-lg bg-accent px-3 py-1.5 font-medium text-void disabled:opacity-50">Save</button>
            </form>
          )}
          {config && (
            <div className="flex items-center gap-2 rounded-lg bg-raised px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate font-mono">{config.url}</span>
              <button onClick={remove} aria-label="Remove alert webhook" className="text-ink-dim hover:text-failing"><Trash2 size={13} /></button>
            </div>
          )}
          {error && <p role="alert" className="text-failing">{error}</p>}
        </div>
      )}
    </section>
  );
}
