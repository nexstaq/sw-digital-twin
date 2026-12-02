"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Trash2, Webhook } from "lucide-react";

interface Row { id: string; label?: string; createdBy: string; createdAt: number; revokedAt?: number }
interface Created { secret: string; endpoint: string }

/**
 * Z5: tokens an agent platform or local workflow that never opens a GitHub PR can use to trigger the same
 * incremental scan a push webhook does, directly. Only for people with push access; the secret is shown once.
 */
export function AgentTokenPanel({ repo }: { repo: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [made, setMade] = useState<Created | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const q = `/api/agent-tokens?repo=${encodeURIComponent(repo)}`;

  const load = useCallback(async () => {
    const r = await fetch(q, { cache: "no-store" });
    if (r.ok) setRows(((await r.json()) as { tokens: Row[] }).tokens.filter((t) => !t.revokedAt));
  }, [q]);
  useEffect(() => { if (open) void load(); }, [open, load]); // eslint-disable-line react-hooks/set-state-in-effect

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const r = await fetch(q, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: label.trim() || undefined }) });
      const d = (await r.json()) as Created & { error?: string };
      if (!r.ok) throw new Error(d.error ?? "Could not create the token.");
      setMade({ secret: d.secret, endpoint: d.endpoint }); setLabel(""); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not create the token."); } finally { setBusy(false); }
  };
  const revoke = async (id: string) => {
    const r = await fetch(`${q}&id=${id}`, { method: "DELETE" });
    if (r.ok) { setMade(null); await load(); } else setError("Could not revoke that token.");
  };
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(what); setTimeout(() => setCopied(null), 1500); } catch { setError("Copy failed. Select the text and copy it."); }
  };
  const [now] = useState(() => Date.now());
  const ago = (t: number) => { const d = Math.round((now - t) / 86_400_000); return d < 1 ? "today" : `${d}d ago`; };

  return (
    <section aria-label="Agent webhook tokens">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-faint hover:text-ink-dim"><Webhook size={12} aria-hidden /> Direct agent webhook</button>
      {open && (
        <div className="mt-2 space-y-3 rounded-xl border border-line bg-surface p-3 text-xs">
          <p className="text-ink-dim">For an agent platform or local workflow that never opens a GitHub PR: a token its own tooling can POST a diff to directly, triggering the same scan a push webhook would. Revoke a token and it stops working at once.</p>
          {made && (
            <div className="space-y-1.5 rounded-lg border border-accent/40 bg-accent/10 p-2">
              <p className="font-medium text-ink">Copy it now. It won&apos;t be shown again.</p>
              <button onClick={() => copy(made.secret, "secret")} className="flex w-full items-center gap-1.5 truncate rounded bg-raised px-2 py-1 text-left font-mono text-[11px]">{copied === "secret" ? <Check size={12} /> : <Copy size={12} />}<span className="truncate">{made.secret}</span></button>
              <button onClick={() => copy(made.endpoint, "endpoint")} className="flex w-full items-center gap-1.5 truncate rounded bg-raised px-2 py-1 text-left font-mono text-[11px]">{copied === "endpoint" ? <Check size={12} /> : <Copy size={12} />}<span className="truncate">{made.endpoint}</span></button>
              <p className="text-ink-faint">POST here with <code>Authorization: Bearer &lt;token&gt;</code> and a JSON body of <code>sha</code>, <code>agent</code>, and <code>files.added/removed/modified</code>.</p>
            </div>
          )}
          <form onSubmit={(e) => { e.preventDefault(); void create(); }} className="flex gap-1.5">
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="Which agent is it for? (optional)" aria-label="Token label" className="min-w-0 flex-1 rounded-lg border border-line bg-raised px-2.5 py-1.5 outline-none focus:border-accent" />
            <button disabled={busy} className="rounded-lg bg-accent px-3 py-1.5 font-medium text-void disabled:opacity-50">New token</button>
          </form>
          {rows.length > 0 && (
            <ul className="space-y-1">
              {rows.map((r) => (
                <li key={r.id} className="flex items-center gap-2 rounded-lg bg-raised px-2.5 py-1.5">
                  <span className="min-w-0 flex-1 truncate">{r.label || "Untitled token"} <span className="text-ink-faint">· {r.createdBy} · {ago(r.createdAt)}</span></span>
                  <button onClick={() => revoke(r.id)} aria-label={`Revoke ${r.label || "token"}`} className="text-ink-dim hover:text-failing"><Trash2 size={13} /></button>
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert" className="text-failing">{error}</p>}
        </div>
      )}
    </section>
  );
}
