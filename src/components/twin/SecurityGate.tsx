"use client";

import { useCallback, useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { SEVERITIES, type Severity } from "@/lib/security/types";

interface Policy { enabled: boolean; minSeverity: Severity; crownPath: boolean; undetectedPrivileged: boolean }

/**
 * The security gate for agent-authored PRs (Z1): a maintainer-configurable policy, loaded and saved straight from
 * the server. Never itself blocks a merge - that still needs this check marked "required" in GitHub's own branch
 * protection settings - it only decides what the check says.
 */
export function SecurityGate({ repo }: { repo: string }) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/security/gate-policy?repo=${encodeURIComponent(repo)}`, { cache: "no-store" });
    const d = (await r.json().catch(() => null)) as Policy | null;
    if (r.ok && d) setPolicy(d);
  }, [repo]);
  useEffect(() => { void load(); }, [load]); // eslint-disable-line react-hooks/set-state-in-effect

  const save = async (next: Policy) => {
    setPolicy(next); // optimistic: this is a toggle, not a form submit
    setBusy(true);
    try {
      const r = await fetch("/api/security/gate-policy", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo, ...next }) });
      const d = (await r.json().catch(() => null)) as Policy | null;
      if (r.ok && d) setPolicy(d);
    } finally { setBusy(false); }
  };

  return (
    <section aria-label="Security gate">
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-faint hover:text-ink">
        <ShieldAlert size={12} aria-hidden /> Security gate {open ? "▾" : "▸"}
      </button>
      {open && policy && (
        <div className="mt-1.5 space-y-1.5 text-[11px] leading-snug">
          <p className="text-ink-faint">For an agent-authored PR only. Posts a failing check instead of an informational one when something new crosses the line below; mark this check &quot;required&quot; in GitHub&apos;s own branch protection settings to actually block the merge.</p>
          <label className="flex items-center gap-2 text-ink">
            <input type="checkbox" checked={policy.enabled} disabled={busy} onChange={(e) => void save({ ...policy, enabled: e.target.checked })} className="accent-[var(--color-accent)]" />
            Turn the gate on
          </label>
          {policy.enabled && (
            <div className="ml-5 space-y-1.5 border-l border-line pl-3">
              <label className="flex items-center gap-2 text-ink-dim">
                At or above
                <select value={policy.minSeverity} disabled={busy} onChange={(e) => void save({ ...policy, minSeverity: e.target.value as Severity })} className="rounded-md border border-line bg-surface px-1.5 py-0.5 text-ink">
                  {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                severity, and:
              </label>
              <label className="flex items-center gap-2 text-ink-dim">
                <input type="checkbox" checked={policy.crownPath} disabled={busy} onChange={(e) => void save({ ...policy, crownPath: e.target.checked })} className="accent-[var(--color-accent)]" />
                a new path to a crown jewel
              </label>
              <label className="flex items-center gap-2 text-ink-dim">
                <input type="checkbox" checked={policy.undetectedPrivileged} disabled={busy} onChange={(e) => void save({ ...policy, undetectedPrivileged: e.target.checked })} className="accent-[var(--color-accent)]" />
                a new weakness the health engine would not notice
              </label>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
