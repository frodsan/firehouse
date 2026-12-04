// The coding agents Firehouse can start in a session, and how to start, resume and ask each one.
// mods/chats/agents.js is a copy, because a mod cannot import from another mod's folder. dev/install.sh stops
// when the two differ.
// Every session remembers its agent in the shared key sessions.agent, so a session started with one agent
// always resumes with it. A session without an entry there is a Claude Code one, from before agents.
import { shared, setShared } from "herdr";

export const AGENT_ORDER = ["claude", "opencode"];

export const AGENTS = {
  claude: {
    id: "claude",
    name: "Claude Code",
    bin: "claude",
    install: "npm install -g @anthropic-ai/claude-code",
    // Herdr reports the agent of a pane as `app`, and the program it runs as `program.key`.
    isPane: (p) => p.program?.key === "claude" || /claude/i.test(p.app ?? ""),
    // The first message goes after the flags, as its own argument.
    promptFlag: null,
    // Everything a new session needs but its first message: the model, the effort, the permission mode and a
    // note for the agent that is not part of the conversation.
    start: ({ model, effort, mode, note }) => [
      "claude",
      ...(model ? ["--model", model] : []),
      ...(effort ? ["--effort", effort] : []),
      "--permission-mode", mode || "auto",
      ...(note ? ["--append-system-prompt", note] : []),
    ],
    resume: (id, note = null) => ["claude", ...(id ? ["--resume", id] : []), ...(note ? ["--append-system-prompt", note] : [])],
    // How a skill is called in a message: /firehouse-pr-fix.
    skill: (name) => `/${name}`,
    // A one-shot question for a short answer, such as a branch name, in a login shell.
    quick: (prompt, flags) => ({ script: 'claude -p "$@" < /dev/null', args: [...flags, prompt], read: (out) => out.trim() }),
    // Claude Code makes its own conversation ID, which Firehouse finds afterwards in ~/.claude/projects.
    newSessionId: () => null,
  },
  opencode: {
    id: "opencode",
    name: "opencode",
    bin: "opencode",
    install: "brew install anomalyco/tap/opencode-v2",
    isPane: (p) => p.program?.key === "opencode" || /opencode/i.test(p.app ?? ""),
    promptFlag: "--prompt",
    // opencode has no flag for a model or for a note outside the conversation, so the note goes at the start
    // of the first message, and the session uses opencode's own default model. Auto mode is --auto, which
    // approves what the config does not deny. Other modes use opencode's own rules.
    start: ({ mode, session }) => ["opencode", ...(mode === "auto" ? ["--auto"] : []), ...(session ? ["--session", session] : [])],
    resume: (id) => ["opencode", ...(id ? ["--session", id] : [])],
    skill: (name) => `@${name}`,
    // opencode run answers with one JSON event per line. The answer is the text of the text events. The run
    // leaves an archived session, which the caller deletes with the session ID it reports.
    quick: (prompt, flags) => ({
      script: 'opencode run --archived --format json "$@" < /dev/null',
      args: [...flags, prompt],
      read: (out) => out.split("\n").map((line) => { try { return JSON.parse(line); } catch { return null; } })
        .filter((e) => e?.type === "text").map((e) => e.part?.text ?? "").join("").trim(),
      session: (out) => out.match(/"sessionID":"([^"]+)"/)?.[1] ?? null,
    }),
    // opencode creates a session with the ID it is given, so Firehouse picks it and knows it from the start.
    newSessionId: () => `ses_fh${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`,
  },
};

// Which agents are installed, as { claude: true, opencode: false, at }, kept in the shared key firehouse.agents.
export const installedAgents = () => shared("firehouse.agents") ?? {};
export const setInstalledAgents = (found) => setShared("firehouse.agents", { ...found, at: Date.now() });

// The agent for new sessions. The setting codingAgent is "auto", or the ID of an agent. Auto picks the first
// installed agent of AGENT_ORDER. A chosen agent that is not installed falls back to auto. Before the check has
// run, it is Claude Code, as before agents.
export function defaultAgent(setting) {
  const found = installedAgents();
  if (!found.at) return setting && setting !== "auto" ? setting : "claude";
  if (setting && setting !== "auto" && found[setting]) return setting;
  return AGENT_ORDER.find((id) => found[id]) ?? "claude";
}

// The agent of a session, from sessions.agent, or Claude Code for sessions from before agents.
export const agentOf = (spaceId) => AGENTS[(shared("sessions.agent") ?? {})[spaceId]] ?? AGENTS.claude;
export const setAgentOf = (spaceId, id) => setShared("sessions.agent", { ...(shared("sessions.agent") ?? {}), [spaceId]: id });

// The pane of a session that runs any agent.
export const isAgentPane = (p) => Object.values(AGENTS).some((a) => a.isPane(p));

// A message for a session's agent: a Firehouse skill call at its start, written /firehouse-<name>, takes that
// agent's form, such as @firehouse-<name> in opencode.
export const forAgent = (agent, text) => text.replace(/^\/(firehouse-[a-z-]+)/, (_m, name) => agent.skill(name));

// Asks an agent for a short answer, through the login shell runner the caller gives. Returns "" when it fails.
// opencode's run leaves an archived session, which this deletes.
export async function quickAsk(agent, prompt, flags, shellRun) {
  const q = agent.quick(prompt, flags);
  const r = await shellRun(q.script, q.args).catch(() => null);
  if (!r) return "";
  const session = q.session?.(r.stdout ?? "");
  if (session) shellRun('opencode session delete "$1" >/dev/null 2>&1', [session]).catch(() => null);
  return r.code === 0 ? q.read(r.stdout ?? "") : "";
}
