import { exec, home, shared } from "herdr";
import { CHATS_CWD } from "./store.js";

const AGENT_ORDER = ["claude", "opencode"];
// Chats from before agents have no agent, and all of them ran Claude Code.
const AGENT_FOR_OLD_CHATS = "claude";
// Found once, by claudeFolder.
let realChatsFolder = null;

export const AGENTS = {
  claude: {
    id: "claude",
    name: "Claude Code",
    // Claude Code sometimes gives a running chat's conversation a new ID.
    idsMove: true,
    titlesItself: false,
    // Its folder holds every conversation started there, also outside Firehouse, and those show as chats too.
    showsUntracked: true,
    trashes: true,

    isPane: (p) => p.program?.key === "claude" || /claude/i.test(p.app ?? ""),
    nameFromPaneTitle: (title) => paneName(title, /^[^\p{L}\p{N}]+/u, /^claude( code)?$/i),
    newId: newUuid,
    resume: (id) => ["claude", "--resume", id],

    quickFlags(settings) {
      const model = settings.quickModel ?? "haiku";
      const effort = settings.quickEffort ?? "low";

      return ["--model", model, ...(effort ? ["--effort", effort] : [])];
    },
    quick: (prompt, flags) => ({
      script: 'claude -p "$@" < /dev/null',
      args: [...flags, prompt],
      read: (out) => out.trim(),
    }),

    async list() {
      const r = await exec("sh", [
        "-c",
        'cd "$1" 2>/dev/null && for f in *.jsonl; do [ -f "$f" ] && printf "%s %s\n" "$(date -r "$f" +%s)" "$f"; done',
        "sh",
        await claudeFolder(),
      ]).catch(() => null);

      return (r?.stdout ?? "")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [at, file] = line.split(" ");

          return { id: file.replace(/\.jsonl$/, ""), at: Number(at) * 1000 };
        });
    },

    async title(id) {
      const r = await exec("sh", [
        "-c",
        'grep -F "$2" "$1" | tail -1',
        "sh",
        await claudeFile(id),
        '"type":"ai-title"',
      ]).catch(() => null);
      try {
        const title = JSON.parse(r?.stdout ?? "").aiTitle;
        if (title) return title;
      } catch {}

      return this.firstMessage(id);
    },

    async firstMessage(id) {
      return userMessageText(await firstLine(await claudeFile(id), '"type":"user"'));
    },

    async exists(id) {
      return (await exec("test", ["-f", await claudeFile(id)]).catch(() => null))?.code === 0;
    },

    async openArgv(id) {
      return (await this.exists(id)) ? this.resume(id) : ["claude", "--session-id", id];
    },

    async remove(id) {
      const script =
        'mkdir -p "$HOME/.Trash" && for p in "$1/$2.jsonl" "$1/$2"; do [ -e "$p" ] && mv "$p" "$HOME/.Trash/chat-$(basename "$p")-$3"; done; true';
      await exec("sh", ["-c", script, "sh", await claudeFolder(), id, String(Date.now())]).catch(() => null);
    },
  },

  opencode: {
    id: "opencode",
    name: "opencode",
    idsMove: false,
    titlesItself: true,
    showsUntracked: false,
    trashes: false,

    isPane: (p) => p.program?.key === "opencode" || /opencode/i.test(p.app ?? ""),
    nameFromPaneTitle: (title) => paneName(title, /^OC \| /, /^opencode$/i),
    // opencode creates a session with the ID it is given, so the chat knows its conversation from the start.
    newId: () => `ses_fh${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`,
    resume: (id) => ["opencode", "--session", id],

    quickFlags(settings) {
      const model = settings.opencodeQuickModel || shared("firehouse.agents")?.opencodeQuick;
      if (!model) return [];

      return ["--model", `${model}${settings.opencodeQuickEffort ? `#${settings.opencodeQuickEffort}` : ""}`];
    },
    // The run answers with one JSON event per line, and leaves an archived session, which quickAsk deletes.
    quick: (prompt, flags) => ({
      script: 'opencode run --archived --format json "$@" < /dev/null',
      args: [...flags, prompt],
      read: (out) =>
        out
          .split("\n")
          .map(parseJson)
          .filter((e) => e?.type === "text")
          .map((e) => e.part?.text ?? "")
          .join("")
          .trim(),
      session: (out) => out.match(/"sessionID":"([^"]+)"/)?.[1] ?? null,
    }),

    async list() {
      const r = await shellRun('cd "$1" && opencode session list --format json -n 200', [CHATS_CWD()]).catch(
        () => null,
      );
      if (r?.code !== 0) return [];

      return (parseJson(r.stdout) ?? []).map((s) => ({ id: s.id, at: s.updated, title: s.title }));
    },

    async title(id) {
      return (await this.list()).find((s) => s.id === id)?.title ?? "";
    },

    async firstMessage() {
      return "";
    },

    // A session that does not exist yet is created by openArgv.
    async exists() {
      return true;
    },

    async openArgv(id) {
      return this.resume(id);
    },

    async remove(id) {
      await shellRun('opencode session delete "$1" >/dev/null 2>&1', [id]).catch(() => null);
    },
  },
};

export function agentOfChat(entry) {
  return AGENTS[entry?.agent ?? AGENT_FOR_OLD_CHATS] ?? AGENTS[AGENT_FOR_OLD_CHATS];
}

export function isAgentPane(pane) {
  return Object.values(AGENTS).some((a) => a.isPane(pane));
}

export function agentOfPane(pane) {
  return Object.values(AGENTS).find((a) => a.isPane(pane)) ?? null;
}

// The setting codingAgent is "auto" or an agent ID. Auto, or an agent that is not installed, picks the first
// installed one. Before the sessions mod has checked what is installed, it is the agent for old chats.
export function defaultAgent() {
  const setting = shared("firehouse.settings")?.codingAgent;
  const found = shared("firehouse.agents") ?? {};
  if (!found.at) return AGENTS[setting] ?? AGENTS[AGENT_FOR_OLD_CHATS];
  if (found[setting]) return AGENTS[setting];

  return AGENTS[AGENT_ORDER.find((id) => found[id]) ?? AGENT_FOR_OLD_CHATS];
}

export async function quickAsk(agent, prompt) {
  const q = agent.quick(prompt, agent.quickFlags(shared("firehouse.settings") ?? {}));
  const r = await shellRun(q.script, q.args).catch(() => null);
  if (!r) return "";
  const session = q.session?.(r.stdout ?? "");
  if (session) shellRun('opencode session delete "$1" >/dev/null 2>&1', [session]).catch(() => null);

  return r.code === 0 ? q.read(r.stdout ?? "") : "";
}

// Agents are installed for the login shell, which has a fuller PATH than Herdr's own.
export async function shellRun(script, args) {
  const shell = await exec("sh", [
    "-c",
    "dscl . -read \"/Users/$USER\" UserShell 2>/dev/null | awk '{print $2}'",
  ]).catch(() => null);

  return exec(shell?.stdout.trim() || "/bin/zsh", ["-ilc", script, "sh", ...args]);
}

function newUuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);

    return (c === "x" ? r : (r & 3) | 8).toString(16);
  });
}

function paneName(title, prefix, ownName) {
  const name = (title ?? "").replace(prefix, "").trim();

  return name && !ownName.test(name) ? name : null;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Claude Code names a project folder after the real path of its folder, with links resolved.
async function claudeFolder() {
  if (!realChatsFolder) {
    const r = await exec("sh", ["-c", 'cd "$1" 2>/dev/null && pwd -P', "sh", CHATS_CWD()]).catch(() => null);
    realChatsFolder = r?.stdout.trim() || null;
  }

  return `${home()}/.claude/projects/${(realChatsFolder ?? CHATS_CWD()).replace(/[^A-Za-z0-9]/g, "-")}`;
}

async function claudeFile(id) {
  return `${await claudeFolder()}/${id}.jsonl`;
}

async function firstLine(path, text) {
  const r = await exec("sh", ["-c", 'head -c 400000 "$1" 2>/dev/null | grep -m1 -F "$2"', "sh", path, text]).catch(
    () => null,
  );

  return r?.stdout ?? "";
}

// A user line's content is a string, or a list of parts.
function userMessageText(line) {
  const c = parseJson(line ?? "")?.message?.content;
  if (typeof c === "string") return c;

  return (c ?? []).map((x) => x.text ?? "").join(" ");
}
