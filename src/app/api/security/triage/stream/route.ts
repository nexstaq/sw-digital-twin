import { authorizeRepo } from "@/lib/auth/viewer";
import { nextPoke } from "@/lib/github/bus";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { LIMITS, rateLimit, tooManySse } from "@/lib/security/ratelimit";

export const maxDuration = 300;

const POLL_MS = 20_000; // fallback cadence when no webhook arrives
const SESSION_MS = 280_000; // end before maxDuration; the client reconnects on its own
const MAX_STREAMS = 60;
let open = 0;

const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res) => { const t = setTimeout(res, ms); signal.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true }); });

/**
 * Live feed for the Triage dashboard (Y3): the full stored history first (so a reload shows real history without
 * re-running anything), then every new event a push/PR triggers (woken by the same webhook `poke()` Y1/Y2 already
 * call), or a `tick` every POLL_MS so the client knows the connection is still alive.
 */
export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.stream);
  if (!rl.ok) return tooManySse(rl);
  let repo: string;
  try { const r = parseRepo(new URL(req.url).searchParams.get("repo") ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) {
    return new Response(sse({ type: "error", fatal: true, message: (e as Error).message }), { status: 400, headers: { "content-type": "text/event-stream" } });
  }
  if (open >= MAX_STREAMS) {
    return new Response(sse({ type: "error", message: "Too many live viewers right now. Retrying…" }), { status: 429, headers: { "content-type": "text/event-stream" } });
  }
  // same access rule as the Triage page itself: a repo's findings are for maintainers
  const authz = await authorizeRepo(req, repo, { need: "push" });
  if (!authz.ok) return new Response(sse({ type: "error", fatal: true, message: authz.message }), { status: authz.status, headers: { "content-type": "text/event-stream" } });
  open++;

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const abort = new AbortController();
      const stop = () => abort.abort();
      req.signal.addEventListener("abort", stop);
      const send = (ev: unknown) => { try { controller.enqueue(enc.encode(sse(ev))); } catch { stop(); } };
      const until = Date.now() + SESSION_MS;
      const sent = new Set<string>();

      try {
        const history = await persist().getTriageEvents(repo);
        for (const e of history) sent.add(e.id);
        send({ type: "history", events: history });

        while (!abort.signal.aborted && Date.now() < until) {
          const woke = new AbortController();
          const onAbort = () => woke.abort();
          abort.signal.addEventListener("abort", onAbort, { once: true });
          await Promise.race([nextPoke(repo, woke.signal), sleep(POLL_MS, woke.signal)]);
          woke.abort();
          abort.signal.removeEventListener("abort", onAbort);
          if (abort.signal.aborted) break;

          const fresh = (await persist().getTriageEvents(repo)).filter((e) => !sent.has(e.id));
          if (fresh.length) for (const e of fresh) { sent.add(e.id); send({ type: "event", event: e }); }
          else send({ type: "tick" });
        }
      } finally {
        open--;
        req.signal.removeEventListener("abort", stop);
        try { controller.close(); } catch { /* client already left */ }
      }
    },
  });
  const headers = new Headers({ "content-type": "text/event-stream", "cache-control": "no-store, no-transform", connection: "keep-alive" });
  if (authz.setCookie) headers.append("set-cookie", authz.setCookie);
  return new Response(stream, { headers });
}
