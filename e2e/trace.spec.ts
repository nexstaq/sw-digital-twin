import { expect, test, type APIRequestContext } from "@playwright/test";
import { mapRepo } from "./helpers";

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const attrs = (o: Record<string, string>) => Object.entries(o).map(([key, v]) => ({ key, value: { stringValue: v } }));
async function send(request: APIRequestContext, repo: string, svc: string, spans: object[]) {
  const headers = { authorization: "Bearer e2e-otlp-key", "x-twin-repo": repo, "content-type": "application/json" };
  const res = await request.post("/api/otlp/v1/traces", { headers, data: JSON.stringify({ resourceSpans: [{ resource: { attributes: attrs({ "service.name": svc }) }, scopeSpans: [{ spans }] }] }) });
  expect(res.ok()).toBe(true);
}

test("follow a request: the diagram shows what it reached and where it stopped, and a private repository adds nothing", async ({ page, request }) => {
  const t = Date.now() - 5_000;
  const span = (id: string, kind: number, at: number, ms: number, a: Record<string, string>, parent?: string) => ({ traceId: TRACE, spanId: id, ...(parent ? { parentSpanId: parent } : {}), kind, startTimeUnixNano: `${t + at}000000`, endTimeUnixNano: `${t + at + ms}000000`, attributes: attrs(a) });
  await send(request, "acme/flows", "acme-shop", [
    span("1111111111111111", 3, 0, 40, { "peer.service": "ledger" }),
    span("2222222222222222", 2, 12, 25, { "http.route": "/api/ledger", "http.request.method": "POST", "enduser.id": "u-77" }, "1111111111111111"),
  ]);
  await send(request, "acme/vault", "vault-core", [span("3333333333333333", 2, 20, 5, { "http.route": "/internal/vault-secret", "http.request.method": "POST" }, "2222222222222222")]);

  await mapRepo(page, "acme/flows");
  await page.goto("/workspace/process?home=acme/flows");
  await page.getByTestId("to-trace").click();
  await expect(page.getByTestId("trace-recent-0af76519")).toContainText("2 steps"); // the private repository's span is not counted
  await page.getByTestId("trace-recent-0af76519").click();

  await expect(page.getByTestId("trace-summary")).toContainText('It stopped after "Ledger route": "Removed route" was never reached.');
  await expect(page.getByTestId("trace-step-client")).toContainText("Reached +0 ms");
  await expect(page.getByTestId("trace-step-api")).toContainText("Reached +12 ms");
  await expect(page.getByTestId("trace-step-ghost")).toContainText("Not reached");
  await expect(page.getByTestId("process-handoff-client-api")).toContainText("followed +12 ms");
  await expect(page.getByTestId("process-handoff-api-ghost")).toContainText("stopped here");
  await expect(page.getByTestId("trace-advice")).toContainText("traceparent");
  const spans = page.getByTestId("trace-spans");
  await expect(spans).toContainText("POST /api/ledger");
  await expect(spans).toContainText("peer:ledger");

  // nothing from the private repository, and nothing beyond the allowlist, reaches the page or the API
  expect(await page.content()).not.toMatch(/vault-secret|u-77/);
  const api = await (await page.request.get(`/api/workspace/process/trace?home=acme/flows&trace=${TRACE}`)).text();
  expect(api).not.toMatch(/vault-secret|vault-core|u-77/);

  // a trace id typed by hand, and one that is not a trace id
  await page.getByLabel("Trace id").fill("nope");
  await page.getByTestId("trace-go").click();
  await expect(page.getByTestId("trace-summary")).toContainText("not a trace id");
});
