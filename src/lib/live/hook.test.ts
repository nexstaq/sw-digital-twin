import { describe, expect, it } from "vitest";
// the hook is a plain, dependency-free .mjs script (it runs outside the app), so it is typed loosely here
import { reduce as reduceUntyped } from "../../../scripts/claude-live-hook.mjs";

const reduce = reduceUntyped as (p: Record<string, unknown>, dir: string) => Record<string, unknown> | null;

describe("claude-live-hook reduce", () => {
  it("reduces an Edit to repo-relative op/path and nothing else", () => {
    const out = reduce({ session_id: "s", hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: "/p/src/a.ts", old_string: "SECRET", new_string: "x" } }, "/p");
    expect(out).toEqual({ session: "s", kind: "tool", agent: "main", agentId: undefined, tool: "Edit", op: "edit", path: "src/a.ts" });
    expect(JSON.stringify(out)).not.toContain("SECRET");
  });
  it("omits paths outside the project and ignores events it does not know", () => {
    expect(reduce({ session_id: "s", hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "/etc/hosts" } }, "/p")?.path).toBeUndefined();
    expect(reduce({ session_id: "s", hook_event_name: "UserPromptSubmit", prompt: "hi" }, "/p")).toBeNull();
    expect(reduce({ hook_event_name: "SessionStart" }, "/p")).toBeNull();
  });
  it("drops the harness's own SubagentHandback pseudo-tool", () => {
    expect(reduce({ session_id: "s", hook_event_name: "PostToolUse", tool_name: "SubagentHandback", agent_id: "a", agent_type: "Explore" }, "/p")).toBeNull();
  });
  it("tags subagents", () => {
    expect(reduce({ session_id: "s", hook_event_name: "SubagentStart", agent_type: "Explore", agent_id: "a1" }, "/p")).toMatchObject({ kind: "subagent_start", agent: "Explore", agentId: "a1" });
  });
  it("keeps a spawn's short description and the id it started, but never the prompt", () => {
    const out = reduce({ session_id: "s", hook_event_name: "PostToolUse", tool_name: "Agent",
      tool_input: { description: "Build the flow model\n  with   extra   space", subagent_type: "general-purpose", prompt: "SECRET PROMPT: do the thing" },
      tool_response: "Async agent launched successfully.\nagentId: ae2bc4f6f32c0d340 (internal ID)" }, "/p");
    expect(out).toMatchObject({ tool: "Agent", op: "other", label: "Build the flow model with extra space", spawns: "ae2bc4f6f32c0d340" });
    expect(JSON.stringify(out)).not.toContain("SECRET");
  });
  it("caps a label at 80 characters and sends the skill's name for a Skill call", () => {
    expect((reduce({ session_id: "s", hook_event_name: "PostToolUse", tool_name: "Agent", tool_input: { description: "x".repeat(300) } }, "/p")?.label as string).length).toBe(80);
    expect(reduce({ session_id: "s", hook_event_name: "PostToolUse", tool_name: "Skill", agent_id: "a1", agent_type: "general-purpose", tool_input: { skill: "vercel:deploy", args: "prod" } }, "/p")).toMatchObject({ tool: "Skill", label: "vercel:deploy", agentId: "a1" });
  });
});
