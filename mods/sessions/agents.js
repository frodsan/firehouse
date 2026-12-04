// The coding agents Firehouse can start in a session, and how to start, resume and ask each one.
// mods/chats/agents.js is a copy, because a mod cannot import from another mod's folder. dev/install.sh stops
// when the two differ.
// Every session remembers its agent in the shared key sessions.agent, so a session started with one agent
// always resumes with it. A session without an entry there is a Claude Code one, from before agents.
import { shared, setShared } from "herdr";

export const AGENT_ORDER = ["claude", "opencode"];

const shellQuote = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;

// Creates an opencode session through the API of opencode's background server, in the current folder, with a model,
// an effort and a note that stays out of the conversation, as an instruction entry. Arguments: the session ID,
// provider/model or "", the effort or "", and the path of the note file or "", which it deletes.
export const OPENCODE_SESSION_SCRIPT = `#!/bin/sh
SID="$1"; MODEL="$2"; VARIANT="$3"; NOTE="$4"
q() { printf '%s' "$1" | tr '\\n\\t' '  ' | sed -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g'; }
M=""
if [ -n "$MODEL" ]; then
  M=",\\"model\\":{\\"providerID\\":\\"$(q "\${MODEL%%/*}")\\",\\"id\\":\\"$(q "\${MODEL#*/}")\\"\${VARIANT:+,\\"variant\\":\\"$(q "$VARIANT")\\"}}"
fi
opencode api POST /api/session -d "{\\"id\\":\\"$SID\\",\\"location\\":{\\"directory\\":\\"$(q "$PWD")\\"}$M}" >/dev/null 2>&1
if [ -n "$NOTE" ] && [ -f "$NOTE" ]; then
  opencode api PUT "/api/experimental/session/$SID/instructions/entries/firehouse" -d "{\\"value\\":\\"$(q "$(cat "$NOTE")")\\"}" >/dev/null 2>&1
  rm -f "$NOTE"
fi
`;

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
      "--permission-mode",
      mode || "auto",
      ...(note ? ["--append-system-prompt", note] : []),
    ],
    resume: (id, note = null) => [
      "claude",
      ...(id ? ["--resume", id] : []),
      ...(note ? ["--append-system-prompt", note] : []),
    ],
    // How a skill is called in a message: /firehouse-pr-fix.
    skill: (name) => `/${name}`,
    // A one-shot question for a short answer, such as a branch name, in a login shell.
    quick: (prompt, flags) => ({
      script: 'claude -p "$@" < /dev/null',
      args: [...flags, prompt],
      read: (out) => out.trim(),
    }),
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
    // opencode's start command has no flag for a model, an effort or a note outside the conversation. So the start
    // script first creates the session through opencode's API, with them, by running SESSION_SCRIPT in the session's
    // folder, then opens it. Auto mode is --auto, which approves what the config does not deny. Other modes use
    // opencode's own rules.
    start: ({ mode, session }) => [
      "opencode",
      ...(mode === "auto" ? ["--auto"] : []),
      ...(session ? ["--session", session] : []),
    ],
    // The command the start script runs first, in the session's folder: SESSION_SCRIPT with the session ID, the model
    // as provider/model, the effort and the path of a file with the note. Empty when there is nothing to set.
    setup: ({ script, session, model, effort, notePath }) =>
      session && (model || notePath)
        ? ["sh", script, session, model || "", model ? effort || "" : "", notePath || ""].map(shellQuote).join(" ")
        : "",
    resume: (id) => ["opencode", ...(id ? ["--session", id] : [])],
    skill: (name) => `@${name}`,
    // opencode run takes the model as provider/model#effort. It answers with one JSON event per line. The answer is the text of the text events. The run
    // leaves an archived session, which the caller deletes with the session ID it reports.
    quick: (prompt, flags) => ({
      script: 'opencode run --archived --format json "$@" < /dev/null',
      args: [...flags, prompt],
      read: (out) =>
        out
          .split("\n")
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return null;
            }
          })
          .filter((e) => e?.type === "text")
          .map((e) => e.part?.text ?? "")
          .join("")
          .trim(),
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
export const setAgentOf = (spaceId, id) => setShared("sessions.agent", { ...shared("sessions.agent"), [spaceId]: id });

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
