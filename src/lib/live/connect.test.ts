import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as connect from "../../../scripts/sw-twin-connect.mjs";
import { config } from "../../../scripts/claude-live-hook.mjs";

const C = connect as {
  parseArgs: (a: string[], env?: Record<string, string>) => Record<string, unknown>;
  validate: (a: Record<string, unknown>) => string[];
  mergeHooks: (s: Record<string, unknown>, cmd: string) => { hooks: Record<string, { hooks: { command: string }[] }[]> } & Record<string, unknown>;
  removeHooks: (s: Record<string, unknown>) => Record<string, unknown>;
  ignoreAdditions: (s: string) => string[];
  checkToken: (u: string, r: string, t: string, f?: typeof fetch) => Promise<{ ok: boolean; why?: string }>;
  HOOK_EVENTS: string[];
};
const hookConfig = config as (dir?: string) => { url?: string; repo?: string; token?: string };

describe("sw-twin-connect: pure parts", () => {
  it("reads options, lets the environment supply the token, and says what is wrong", () => {
    const a = C.parseArgs(["--url", "https://x.dev", "--repo", "o/r"], { TWIN_TOKEN: "tok" });
    expect(a).toMatchObject({ url: "https://x.dev", repo: "o/r", token: "tok" });
    expect(C.validate(a)).toEqual([]);
    expect(C.validate({ url: "nope", repo: "bad", token: "" })).toHaveLength(3);
    expect(() => C.parseArgs(["--wat"])).toThrow(/Unknown option/);
    expect(C.validate({ uninstall: true })).toEqual([]);
  });
  it("adds the hook to every event once, keeping the user's own hooks, and removes only ours", () => {
    const mine = { hooks: { PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] }] }, permissions: { allow: ["Read"] } };
    const cmd = 'node "/h/.sw-twin/claude-live-hook.mjs"';
    const once = C.mergeHooks(mine, cmd);
    expect(Object.keys(once.hooks).sort()).toEqual([...C.HOOK_EVENTS].sort());
    expect(once.hooks.PostToolUse).toHaveLength(2);
    expect(C.mergeHooks(once, cmd)).toEqual(once); // idempotent
    expect(once.permissions).toEqual({ allow: ["Read"] });
    const back = C.removeHooks(once) as { hooks: Record<string, unknown[]>; permissions: unknown };
    expect(back.hooks.PostToolUse).toHaveLength(1);
    expect(Object.keys(back.hooks)).toEqual(["PostToolUse"]);
    expect(C.removeHooks(C.mergeHooks({}, cmd))).toEqual({});
  });
  it("only adds the gitignore lines that are missing", () => {
    expect(C.ignoreAdditions("node_modules\n.claude/settings.local.json\n")).toEqual([".claude/sw-twin-live.json"]);
    expect(C.ignoreAdditions(".claude/sw-twin-live.json\n.claude/settings.local.json")).toEqual([]);
  });
  it("tells a good token from a bad one, a wrong address and an unreachable server", async () => {
    const f = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch;
    expect((await C.checkToken("https://x", "o/r", "t", f(400))).ok).toBe(true);
    expect((await C.checkToken("https://x", "o/r", "t", f(401))).why).toMatch(/rejected the token/);
    expect((await C.checkToken("https://x", "o/r", "t", f(404))).why).toMatch(/no live endpoint/);
    expect((await C.checkToken("https://x", "o/r", "t", (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch)).why).toMatch(/Could not reach/);
  });
});

describe("sw-twin-connect: a real run", () => {
  let server: Server, url = "";
  const seen: { auth?: string; body: string }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = ""; req.on("data", (c) => (body += c));
      req.on("end", () => { seen.push({ auth: req.headers.authorization, body }); res.writeHead(req.headers.authorization === "Bearer good" ? 400 : 401).end("{}"); });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => { server.close(); });

  // async on purpose: the fake server lives in this process, which a synchronous child call would freeze
  const run = async (home: string, args: string[], env: Record<string, string> = {}) =>
    (await promisify(execFile)("node", [join(process.cwd(), "scripts/sw-twin-connect.mjs"), ...args], { env: { PATH: process.env.PATH!, HOME: home, ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8" })).stdout;

  it("installs into a project, wires the hook, hides the token from git, and the hook then reads that project's own repo", async () => {
    const home = mkdtempSync(join(tmpdir(), "twin-home-")), proj = mkdtempSync(join(tmpdir(), "twin-proj-"));
    mkdirSync(join(proj, ".claude"));
    writeFileSync(join(proj, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Read"] } }));
    writeFileSync(join(proj, ".gitignore"), "node_modules\n");
    const out = await run(home, ["--url", url, "--repo", "acme/shop", "--dir", proj], { TWIN_TOKEN: "good" });
    expect(out).toContain("Connected");
    expect(seen.at(-1)).toMatchObject({ auth: "Bearer good", body: "{}" }); // checked with an empty body: no event was created

    const cfg = join(proj, ".claude", "sw-twin-live.json");
    expect(JSON.parse(readFileSync(cfg, "utf8"))).toEqual({ url, repo: "acme/shop", token: "good" });
    expect(statSync(cfg).mode & 0o777).toBe(0o600);
    expect(existsSync(join(home, ".sw-twin", "claude-live-hook.mjs"))).toBe(true);
    const settings = JSON.parse(readFileSync(join(proj, ".claude", "settings.local.json"), "utf8"));
    expect(settings.permissions).toEqual({ allow: ["Read"] });
    expect(Object.keys(settings.hooks)).toHaveLength(5);
    expect(readFileSync(join(proj, ".gitignore"), "utf8")).toContain(".claude/sw-twin-live.json");
    expect(hookConfig(proj)).toMatchObject({ repo: "acme/shop", token: "good" }); // the project's own config wins

    await run(home, ["--dir", proj, "--uninstall"]);
    expect(existsSync(cfg)).toBe(false);
    expect(JSON.parse(readFileSync(join(proj, ".claude", "settings.local.json"), "utf8"))).toEqual({ permissions: { allow: ["Read"] } });
  });
  it("refuses a bad token without touching the project", async () => {
    const home = mkdtempSync(join(tmpdir(), "twin-home-")), proj = mkdtempSync(join(tmpdir(), "twin-proj-"));
    await expect(run(home, ["--url", url, "--repo", "acme/shop", "--dir", proj], { TWIN_TOKEN: "bad" })).rejects.toThrow(/rejected the token/);
    expect(existsSync(join(proj, ".claude"))).toBe(false);
  });
  it("--dry-run says what it would do and writes nothing", async () => {
    const home = mkdtempSync(join(tmpdir(), "twin-home-")), proj = mkdtempSync(join(tmpdir(), "twin-proj-"));
    expect(await run(home, ["--url", url, "--repo", "acme/shop", "--dir", proj, "--dry-run"], { TWIN_TOKEN: "good" })).toContain("[dry run]");
    expect(existsSync(join(proj, ".claude"))).toBe(false);
  });
});
