import { authorizeRepo } from "@/lib/auth/viewer";
import { nextPoke } from "@/lib/github/bus";
import { parseRepo } from "@/lib/ingest/repo";
import { ghostState, noteHead, warm } from "@/lib/live/refresh";
import { persist } from "@/lib/persist";
import { LIMITS, rateLimit, tooManySse } from "@/lib/security/ratelimit";

export const maxDuration = 300;

const POLL_MS = 15_000;
const SHARED_POLL_MS = 1_500; // another instance may have taken the event: the in-process wake-up cannot see it, so look often
const SESSION_MS = 280_000;
const MAX_STREAMS = 60;
let open = 0;

const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res) => { const t = setTimeout(res, ms); signal.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true }); });

/** L0: the live agent log, read by maintainers only (paths of in-progress work are as sensitive as findings). History first, then each new event. */
export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.stream);
  if (!rl.ok) return tooManySse(rl);
  let repo: string;
  try { const r = parseRepo(new URL(req.url).searchParams.get("repo") ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) {
    return new Response(sse({ type: "error", fatal: true, message: (e as Error).message }), { status: 400, headers: { "content-type": "text/event-stream" } });
  }
  if (open >= MAX_STREAMS) return new Response(sse({ type: "error", message: "Too many live viewers right now. Retrying…" }), { status: 429, headers: { "content-type": "text/event-stream" } });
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
      try {
        warm(repo);
        const store = persist();
        const poll = store.sharedLive ? SHARED_POLL_MS : POLL_MS;
        const history = await store.listLive(repo);
        let last = history.at(-1)?.seq ?? 0;
        send({ type: "history", events: history });
        let ghostVersion = -1;
        const sendGhost = () => {
          const gs = ghostState(repo);
          if (gs.version === ghostVersion) return;
          ghostVersion = gs.version;
          send({ type: "ghost", ghost: gs.ghost, enabled: gs.enabled, error: gs.error, updatedAt: gs.updatedAt });
        };
        sendGhost();
        while (!abort.signal.aborted && Date.now() < until) {
          const woke = new AbortController();
          const onAbort = () => woke.abort();
          abort.signal.addEventListener("abort", onAbort, { once: true });
          await Promise.race([nextPoke(`live:${repo}`, woke.signal), sleep(poll, woke.signal)]);
          woke.abort();
          abort.signal.removeEventListener("abort", onAbort);
          if (abort.signal.aborted) break;
          void noteHead(repo); // a commit moves HEAD: the uncommitted markers should clear without waiting for the next write
          const fresh = await store.listLive(repo, { afterSeq: last });
          const before = ghostVersion;
          sendGhost();
          if (fresh.length) { last = fresh.at(-1)!.seq; send({ type: "events", events: fresh }); } else if (ghostVersion === before) send({ type: "tick" });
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
