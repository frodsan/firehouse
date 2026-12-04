import { exec, home } from "herdr";
import { AGENTS } from "./agents.js";
import { CHATS_CWD } from "./store.js";
import { shellRun } from "./shell.js";
import { userMessageText } from "./utils.js";

// Each agent keeps its conversations in its own place. These adapters answer the same questions for each.

const claudeFolder = () => `${home()}/.claude/projects/${CHATS_CWD().replace(/[^A-Za-z0-9]/g, "-")}`;
const claudeFile = (id) => `${claudeFolder()}/${id}.jsonl`;
const firstLine = (path, text) =>
  exec("sh", ["-c", 'head -c 400000 "$1" 2>/dev/null | grep -m1 -F "$2"', "sh", path, text])
    .then((r) => r.stdout ?? "")
    .catch(() => "");

const claude = {
  // Claude Code sometimes gives a conversation a new ID, so a chat can lose its file.
  idsMove: true,
  titlesItself: false,

  async list() {
    const r = await exec("sh", [
      "-c",
      'cd "$1" 2>/dev/null && for f in *.jsonl; do [ -f "$f" ] && printf "%s %s\n" "$(date -r "$f" +%s)" "$f"; done',
      "sh",
      claudeFolder(),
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
    const r = await exec("sh", ["-c", 'grep -F "$2" "$1" | tail -1', "sh", claudeFile(id), '"type":"ai-title"']).catch(
      () => null,
    );
    try {
      const title = JSON.parse(r?.stdout ?? "").aiTitle;
      if (title) return title;
    } catch {}
    return this.firstMessage(id);
  },

  async firstMessage(id) {
    return userMessageText(await firstLine(claudeFile(id), '"type":"user"'));
  },

  async exists(id) {
    return (await exec("test", ["-f", claudeFile(id)]).catch(() => null))?.code === 0;
  },

  async openArgv(id) {
    return (await this.exists(id)) ? AGENTS.claude.resume(id) : ["claude", "--session-id", id];
  },

  async remove(id) {
    const script =
      'mkdir -p "$HOME/.Trash" && for p in "$1/$2.jsonl" "$1/$2"; do [ -e "$p" ] && mv "$p" "$HOME/.Trash/chat-$(basename "$p")-$3"; done; true';
    await exec("sh", ["-c", script, "sh", claudeFolder(), id, String(Date.now())]).catch(() => null);
  },
};

const opencode = {
  idsMove: false,
  titlesItself: true,

  async list() {
    const r = await shellRun('cd "$1" && opencode session list --format json -n 200', [CHATS_CWD()]).catch(() => null);
    try {
      return (r?.code === 0 ? JSON.parse(r.stdout) : []).map((s) => ({ id: s.id, at: s.updated, title: s.title }));
    } catch {
      return [];
    }
  },

  async title(id) {
    return (await this.list()).find((s) => s.id === id)?.title ?? "";
  },

  async firstMessage() {
    return "";
  },

  // opencode creates the session with this ID the first time, and resumes it after that.
  async exists() {
    return true;
  },

  async openArgv(id) {
    return AGENTS.opencode.resume(id);
  },

  async remove(id) {
    await shellRun('opencode session delete "$1" >/dev/null 2>&1', [id]).catch(() => null);
  },
};

const CONVERSATIONS = { claude, opencode };

// A chat without an agent is a Claude Code one, as all chats were before agents.
export const conversationsOf = (entry) => CONVERSATIONS[entry?.agent] ?? claude;
export const conversationsFor = (agentId) => CONVERSATIONS[agentId] ?? claude;
