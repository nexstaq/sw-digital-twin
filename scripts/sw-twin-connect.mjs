#!/usr/bin/env node
// Connect ONE project to a Mission Control server, so its Claude Code sessions show up live (and get recorded).
//
//   node sw-twin-connect.mjs --url https://your-app.example --repo owner/name --token <agent token> [--dir .] [--dry-run]
//   node sw-twin-connect.mjs --dir . --uninstall
//
// The token comes from the app (Triage -> Direct agent webhook -> New token) and only posts live events for that one repo.
// Prefer TWIN_TOKEN in the environment over --token, which lands in your shell history.
// What it does, all inside the project's .claude/ folder plus one copy of the hook under ~/.sw-twin/:
//   1. checks the token against the server (no event is created)
//   2. copies the hook to ~/.sw-twin/claude-live-hook.mjs
//   3. writes .claude/sw-twin-live.json (mode 600) with { url, repo, token }
//   4. adds the hook to .claude/settings.local.json, keeping everything else in it
//   5. makes sure git ignores both files
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HOOK_EVENTS = ["SessionStart", "PostToolUse", "SubagentStart", "SubagentStop", "SessionEnd"];
const MARK = "claude-live-hook.mjs";

export function parseArgs(argv, env = {}) {
  const a = { dir: ".", dryRun: false, uninstall: false, check: true };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--dry-run") a.dryRun = true;
    else if (k === "--uninstall") a.uninstall = true;
    else if (k === "--no-check") a.check = false;
    else if (["--url", "--repo", "--token", "--dir"].includes(k)) a[k.slice(2)] = argv[++i];
    else throw new Error(`Unknown option ${k}`);
  }
  a.token ??= env.TWIN_TOKEN; a.url ??= env.TWIN_URL; a.repo ??= env.TWIN_REPO;
  return a;
}

export function validate(a) {
  if (a.uninstall) return [];
  const problems = [];
  if (!a.url || !/^https?:\/\/[^\s/]+/.test(a.url)) problems.push("--url must be the app's address, like https://your-app.example");
  if (!a.repo || !/^[\w.-]+\/[\w.-]+$/.test(a.repo)) problems.push("--repo must look like owner/name");
  if (!a.token || /\s/.test(a.token)) problems.push("--token (or TWIN_TOKEN) is required: create one in the app under Triage -> Direct agent webhook");
  return problems;
}

/** Add our hook to every event, leaving the user's other hooks alone. Idempotent. Pure. */
export function mergeHooks(settings, command) {
  const out = { ...settings, hooks: { ...(settings.hooks ?? {}) } };
  for (const ev of HOOK_EVENTS) {
    const groups = [...(out.hooks[ev] ?? [])];
    const has = groups.some((g) => (g.hooks ?? []).some((h) => h.command === command));
    if (!has) groups.push({ hooks: [{ type: "command", command }] });
    out.hooks[ev] = groups;
  }
  return out;
}

/** Remove only the hooks whose command runs our script; drop events and the hooks key when that leaves them empty. Pure. */
export function removeHooks(settings) {
  const hooks = {};
  for (const [ev, groups] of Object.entries(settings.hooks ?? {})) {
    const kept = (groups ?? []).map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !String(h.command ?? "").includes(MARK)) })).filter((g) => g.hooks.length);
    if (kept.length) hooks[ev] = kept;
  }
  const rest = { ...settings };
  delete rest.hooks;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

export const IGNORE_LINES = [".claude/sw-twin-live.json", ".claude/settings.local.json"];
export function ignoreAdditions(existing) {
  const have = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
  return IGNORE_LINES.filter((l) => !have.has(l));
}

/** 401 = wrong, revoked or missing token; 400 = the token was accepted and the empty body was refused, which is the good outcome. */
export async function checkToken(url, repo, token, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`${url.replace(/\/$/, "")}/api/live/events?repo=${encodeURIComponent(repo)}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: "{}", signal: AbortSignal.timeout(8000) });
  } catch (e) { return { ok: false, why: `Could not reach ${url}: ${e.message}` }; }
  if (res.status === 400) return { ok: true };
  if (res.status === 401) return { ok: false, why: "The server rejected the token for that repo (wrong, revoked, or minted for another repo)." };
  if (res.status === 404) return { ok: false, why: "That address answers, but it has no live endpoint. Is it the Mission Control app, and a recent version?" };
  return { ok: false, why: `Unexpected answer from the server (HTTP ${res.status}).` };
}

async function main() {
  const args = parseArgs(process.argv.slice(2), process.env);
  const bad = validate(args);
  if (bad.length) { console.error(bad.map((b) => `  - ${b}`).join("\n")); process.exit(2); }
  const dir = resolve(args.dir), claude = join(dir, ".claude");
  const settingsFile = join(claude, "settings.local.json"), cfgFile = join(claude, "sw-twin-live.json");
  const hookDest = join(homedir(), ".sw-twin", "claude-live-hook.mjs");
  const say = (m) => console.log(args.dryRun ? `[dry run] ${m}` : m);
  const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return {}; } };

  if (args.uninstall) {
    say(`Removing the live hook from ${settingsFile} and deleting ${cfgFile}`);
    if (!args.dryRun) {
      if (existsSync(settingsFile)) writeFileSync(settingsFile, JSON.stringify(removeHooks(readJson(settingsFile)), null, 2) + "\n");
      rmSync(cfgFile, { force: true });
    }
    console.log("Done. Restart Claude Code in that folder. (~/.sw-twin/ is shared by your other projects and was left alone.)");
    return;
  }

  if (args.check) {
    const c = await checkToken(args.url, args.repo, args.token);
    if (!c.ok) { console.error(`Not connected: ${c.why}`); process.exit(1); }
    say("Token accepted by the server.");
  }
  say(`Copying the hook to ${hookDest}`);
  say(`Writing ${cfgFile} (mode 600)`);
  say(`Adding the hook to ${settingsFile}`);
  if (!args.dryRun) {
    mkdirSync(dirname(hookDest), { recursive: true });
    copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "claude-live-hook.mjs"), hookDest);
    mkdirSync(claude, { recursive: true });
    writeFileSync(cfgFile, JSON.stringify({ url: args.url.replace(/\/$/, ""), repo: args.repo, token: args.token }, null, 2) + "\n", { mode: 0o600 });
    chmodSync(cfgFile, 0o600);
    writeFileSync(settingsFile, JSON.stringify(mergeHooks(readJson(settingsFile), `node ${JSON.stringify(hookDest)}`), null, 2) + "\n");
    const gi = join(dir, ".gitignore");
    const add = ignoreAdditions(existsSync(gi) ? readFileSync(gi, "utf8") : "");
    if (add.length) { appendFileSync(gi, `${existsSync(gi) && !readFileSync(gi, "utf8").endsWith("\n") ? "\n" : ""}# Mission Control live hook (holds a token)\n${add.join("\n")}\n`); console.log(`Added ${add.join(" and ")} to .gitignore.`); }
  }
  console.log(`\nConnected ${dir}\n  -> ${args.repo} on ${args.url}\nRestart Claude Code in that folder; its sessions then appear on the map (open /scan?repo=${args.repo}).\nThe hook sends who did what to which file, plus a spawn's short description and a skill's name: never prompts or file contents.\nUndo: node ${process.argv[1]} --dir ${args.dir} --uninstall`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
