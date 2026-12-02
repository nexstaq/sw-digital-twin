import { verifyChain, type StoredRun } from "@/lib/sim/audit";
import { esc } from "./report";
import type { FindingSet } from "./types";

export interface ComplianceInput {
  repo: string;
  from: number;
  to: number;
  /** full runs (with their audit log), oldest first, already fetched from Persist for this repo and period */
  runs: StoredRun[];
  /** the repo's current findings, so each run can show what it still backs; null if never scanned */
  set: FindingSet | null;
  generatedAt?: number;
}

const KIND_LABEL: Record<StoredRun["kind"], string> = {
  whitebox: "Verify by simulation — code-level checks (white-box)",
  graybox: "Verify by simulation — access control from the outside (gray-box)",
  redteam: "Verify by simulation — reachability to the crown jewels (red-team)",
  "ci-runner": "Authorised run from your own CI (X9)",
};

const dt = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

function runHtml(run: StoredRun, set: FindingSet | null): string {
  const chain = verifyChain(run.audit, { expectedHead: run.head });
  const backed = set ? set.findings.filter((f) => f.simulation?.runId === run.runId) : [];
  const counts = new Map<string, number>();
  for (const f of backed) counts.set(f.simulation!.verdict, (counts.get(f.simulation!.verdict) ?? 0) + 1);
  const countsLine = [...counts].map(([v, n]) => `${n} ${esc(v)}`).join(", ");
  return `<article class="run" style="--c:${chain.ok ? "#1a7f37" : "#d1242f"}">
  <h4>${esc(KIND_LABEL[run.kind])} <code class="muted">${esc(run.runId)}</code></h4>
  <p class="loc">${esc(dt(run.ts))} UTC · window ${esc(dt(run.window.notBefore))} – ${esc(dt(run.window.notAfter))} UTC · rules of engagement <code>${esc(run.roeHash.slice(0, 16))}</code></p>
  <p>${run.approvedBy ? `<b>Approved by:</b> ${esc(run.approvedBy)}${run.approvedAt ? ` at ${esc(dt(run.approvedAt))} UTC` : ""}` : "<b>Approval:</b> none needed — this run only ever touches a simulated copy of the system, by construction."}</p>
  <p><b>Audit chain:</b> ${chain.ok ? `independently re-verified just now, head <code>${esc(chain.head.slice(0, 16))}</code>` : `<b style="color:#d1242f">NOT VERIFIED</b> — ${esc(chain.why)} (at entry ${chain.index})`}</p>
  <p><b>What it found:</b> ${backed.length ? `currently backs ${backed.length} finding${backed.length === 1 ? "" : "s"} (${countsLine}).` : "backs no finding still open as of the most recent scan — either nothing was confirmed, or it has since been fixed."}</p>
</article>`;
}

/**
 * An auditor-facing report proving continuous, authorised, scoped testing happened over a chosen period, sourced
 * from the hash-chained audit log each run already produces (X0) and kept past the run itself (B19). Every claim
 * here is independently checkable: the chain is re-verified from each run's own cited head, not assumed from
 * storage. Never source, a patch diff or a secret value — only what every other report already allows.
 */
export function renderComplianceHtml(input: ComplianceInput): string {
  const generatedAt = input.generatedAt ?? Date.now();
  const checked = input.runs.map((r) => ({ run: r, chain: verifyChain(r.audit, { expectedHead: r.head }) }));
  const verifiedCount = checked.filter((c) => c.chain.ok).length;
  const brokenCount = checked.length - verifiedCount;
  const byKind = new Map<string, number>();
  for (const r of input.runs) byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);

  const css = `body{font:15px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1f2328;max-width:860px;margin:2rem auto;padding:0 1.25rem}
h1{font-size:1.7rem;margin:.2rem 0}h2{font-size:1.2rem;margin:2rem 0 .6rem;border-bottom:1px solid #d1d9e0;padding-bottom:.3rem}h4{margin:0 0 .3rem;font-size:1rem}
.muted{color:#57606a;font-size:.88em}code{background:#f6f8fa;padding:.1em .35em;border-radius:4px}
.run{border:1px solid #d1d9e0;border-left:5px solid var(--c);border-radius:6px;padding:.7rem 1rem;margin:.8rem 0;break-inside:avoid}
.loc{margin:.1rem 0 .5rem}.note{background:#fff8c5;border:1px solid #d4a72c;border-radius:6px;padding:.6rem .9rem}
@media print{body{margin:0;max-width:none}.noprint{display:none}}`;

  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Continuous-assurance report: ${esc(input.repo)}</title><style>${css}</style></head><body>`;

  const summary = `<h1>Continuous-assurance report</h1>
<p class="muted"><b>${esc(input.repo)}</b> · period ${esc(dt(input.from))} – ${esc(dt(input.to))} UTC · generated ${esc(dt(generatedAt))} UTC</p>
<p class="noprint muted">To save as a PDF, use your browser's Print command and choose "Save as PDF".</p>
<h2>Summary</h2>
<p><b>${checked.length} run${checked.length === 1 ? "" : "s"}</b> in this period${checked.length ? `, <b style="color:${brokenCount ? "#d1242f" : "#1a7f37"}">${verifiedCount} of ${checked.length} audit chains verify cleanly</b>` : ""}.</p>
<p class="muted">${[...byKind].map(([k, n]) => `${esc(KIND_LABEL[k as StoredRun["kind"]])}: ${n}`).join(" · ") || "No runs were recorded in this period."}</p>
${brokenCount ? `<div class="note"><b>${brokenCount} run${brokenCount === 1 ? "" : "s"} could not be verified.</b> This means the stored log for that run no longer matches the hash it was sealed with — tampering, truncation or storage corruption, not a clean testing period. See the entry below for which one and why.</div>` : ""}`;

  const runs = checked.length
    ? `<h2>Runs in this period</h2>${checked.map((c) => runHtml(c.run, input.set)).join("")}`
    : `<h2>Runs in this period</h2><p>No authorised run (verify by simulation, or an external CI run) happened in this period.</p>`;

  const method = `<h2>How to check this yourself</h2>
<p class="muted">Each run's audit log is a hash chain: every entry commits to the one before it, and the run's own "head" hash is recorded separately from the log at the time it finished. This report re-computes that chain from the stored entries and compares it to the recorded head — it does not just trust what is in the database. A chain that still verifies means nothing in it was edited, deleted, reordered or cut short after the fact. It does not prove the testing itself was exhaustive, only that this is an unaltered record of what actually ran.</p>`;

  return `${head}${summary}${runs}${method}<p class="muted">Generated by Mission Control for Code.</p></body></html>`;
}
