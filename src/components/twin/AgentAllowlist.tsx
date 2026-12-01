"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Plus, X } from "lucide-react";

/**
 * A maintainer's own list of agent/bot account names to recognise on top of the built-in known ones (Z0). Loads
 * and saves straight from the server: no deploy needed to add a name, and it takes effect on the very next webhook
 * delivery.
 */
export function AgentAllowlist({ repo }: { repo: string }) {
  const [names, setNames] = useState<string[] | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/security/agents?repo=${encodeURIComponent(repo)}`, { cache: "no-store" });
    const d = (await r.json().catch(() => null)) as { names?: string[] } | null;
    if (r.ok && d) setNames(d.names ?? []);
  }, [repo]);
  useEffect(() => { void load(); }, [load]); // eslint-disable-line react-hooks/set-state-in-effect

  const save = async (next: string[]) => {
    setBusy(true);
    try {
      const r = await fetch("/api/security/agents", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo, names: next }) });
      const d = (await r.json().catch(() => null)) as { names?: string[] } | null;
      if (r.ok && d) setNames(d.names ?? next);
    } finally { setBusy(false); }
  };

  const add = () => {
    const name = draft.trim();
    if (!name || !names || names.some((n) => n.toLowerCase() === name.toLowerCase())) { setDraft(""); return; }
    setDraft("");
    void save([...names, name]);
  };
  const remove = (name: string) => { if (names) void save(names.filter((n) => n !== name)); };

  return (
    <section aria-label="Known agent accounts">
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-faint hover:text-ink">
        <Bot size={12} aria-hidden /> Known agent accounts {open ? "▾" : "▸"}
      </button>
      {open && (
        <div className="mt-1.5 space-y-1.5">
          <p className="text-[11px] leading-snug text-ink-faint">Claude Code, GitHub Copilot, Cursor and Devin are recognised automatically. Add any other bot or agent account name here; it is checked against commit co-authors, PR authors and labels on the very next push or PR.</p>
          {names === null ? <p className="text-[11px] text-ink-faint">Loading…</p> : (
            <ul className="flex flex-wrap gap-1.5" aria-label="Allow-listed accounts">
              {names.length === 0 && <li className="text-[11px] text-ink-faint">None added.</li>}
              {names.map((n) => (
                <li key={n} className="flex items-center gap-1 rounded-full border border-line bg-raised px-2 py-0.5 text-[11px] text-ink">
                  {n}
                  <button onClick={() => remove(n)} disabled={busy} aria-label={`Remove ${n}`} className="text-ink-faint hover:text-failing"><X size={10} aria-hidden /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center gap-1.5">
            <input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} placeholder="account-name[bot]" disabled={busy || names === null} className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 py-1 text-[11px]" />
            <button onClick={add} disabled={busy || names === null || !draft.trim()} aria-label="Add" className="rounded-lg border border-line p-1 text-ink-dim hover:text-ink disabled:opacity-40"><Plus size={12} aria-hidden /></button>
          </div>
        </div>
      )}
    </section>
  );
}
