import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { applyOverrides } from "@/lib/graph/overrides";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { renderComplianceHtml } from "@/lib/security/compliance";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";
import { renderReportHtml, toSarif } from "@/lib/security/report";

const NO_STORE = { "cache-control": "private, no-store" };
const LOCKED_CSP = "content-security-policy" as const;
const NO_SCRIPT_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const DEFAULT_PERIOD_MS = 90 * 24 * 3_600_000;

/**
 * The latest security scan as a report: `html` (print-ready, "Save as PDF" from the browser), `sarif` (GitHub code scanning and most
 * tools), `json`, or `compliance` (a continuous-assurance report over a period, Z3 - never needs a scan to exist, since it reports on
 * RUNS, not findings). Push access only, like every other security endpoint. The HTML carries its own locked-down CSP: it needs no
 * scripts at all, so none are allowed.
 */
export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return tooMany(rl);
  const url = new URL(req.url);
  let repo: string;
  try { const r = parseRepo(url.searchParams.get("repo") ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
  const format = url.searchParams.get("format") ?? "html";
  if (!["html", "sarif", "json", "compliance"].includes(format)) return Response.json({ error: "format must be html, sarif, json or compliance." }, { status: 400 });
  const a = await authorizeRepo(req, repo, { need: "push" });
  if (!a.ok) return Response.json({ error: a.message }, { status: a.status, headers: NO_STORE });

  const store = persist();
  const download = url.searchParams.get("download") === "1";
  const disposition = (base: string, ext: string): Record<string, string> => (download ? { "content-disposition": `attachment; filename="${base}.${ext}"` } : {});

  if (format === "compliance") {
    const now = Date.now();
    const to = Number(url.searchParams.get("to")) || now;
    const from = Number(url.searchParams.get("from")) || to - DEFAULT_PERIOD_MS;
    if (!(from < to)) return Response.json({ error: "from must be before to." }, { status: 400, headers: NO_STORE });
    const metas = await store.listRuns(repo, from, to);
    const runs = (await Promise.all(metas.map((m) => store.getRun(repo, m.runId)))).filter((r) => r !== null);
    const set = await store.getFindings(repo);
    const html = renderComplianceHtml({ repo, from, to, runs, set });
    const res = new Response(html, {
      headers: { "content-type": "text/html; charset=utf-8", ...NO_STORE, ...disposition(`compliance-${repo.replace("/", "-")}`, "html"), [LOCKED_CSP]: NO_SCRIPT_CSP, "x-robots-tag": "noindex" },
    });
    return withSetCookie(res, a.setCookie);
  }

  const set = await store.getFindings(repo);
  if (!set) return Response.json({ error: "No security scan yet. Run one first." }, { status: 404, headers: NO_STORE });

  const base = `security-${repo.replace("/", "-")}-${set.sha.slice(0, 7)}`;

  let res: Response;
  if (format === "sarif") {
    res = new Response(JSON.stringify(toSarif(set), null, 1), { headers: { "content-type": "application/sarif+json; charset=utf-8", ...NO_STORE, ...disposition(base, "sarif") } });
  } else if (format === "json") {
    res = new Response(JSON.stringify(set, null, 1), { headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE, ...disposition(base, "json") } });
  } else {
    const snap = await store.getSnapshot(repo, (await store.listSnapshots(repo)).at(-1)?.sha ?? "");
    const graph = snap ? applyOverrides(snap.graph, await store.getOverrides(repo)) : undefined;
    res = new Response(renderReportHtml({ set, graph }), {
      headers: { "content-type": "text/html; charset=utf-8", ...NO_STORE, ...disposition(base, "html"), [LOCKED_CSP]: NO_SCRIPT_CSP, "x-robots-tag": "noindex" },
    });
  }
  return withSetCookie(res, a.setCookie);
}
