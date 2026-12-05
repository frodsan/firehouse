import { View, div, svg, image } from "gpui-kit";
import { initBar, renderBar } from "./bar.js";
import { PullRequestPanel, updateBranchCommand } from "./pr.js";
import {
  AGENTS,
  AGENT_ORDER,
  OPENCODE_SESSION_SCRIPT,
  defaultAgent,
  agentOf,
  setAgentOf,
  isAgentPane,
  installedAgents,
  setInstalledAgents,
  forAgent,
  quickAsk,
} from "./agents.js";
import { conf, setConf, openSettings, quickFlags, inMergeHours, mergeHoursLabel } from "./config.js";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, TextView } from "gpui-base";
import {
  hc,
  keys,
  spaces,
  panes,
  machines,
  layout,
  run,
  exec,
  theme,
  shared,
  setShared,
  openOverlay,
  closeOverlay,
  props,
  nextCommand,
  playSound,
  readTextFile,
  writeTextFile,
  appHome,
  home,
  window,
  pickFolder,
  notify,
} from "herdr";

const GIT_REFRESH_MS = 60000;
const PR_FRESH_MS = 5000;
const REVIEW_CHECK_MS = 2 * 60000;
const AUTO_FIX_MS = 2 * 60000;
// How long auto-fix waits while you are in the session, before it sends the round anyway.
const OFFER_WAIT_MS = 3 * 60000;
const MEMBER = ["OWNER", "MEMBER", "COLLABORATOR"];
const THREADS = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviews(last: 30) { nodes { id state body url authorAssociation author { __typename login } reactions(first: 20) { nodes { content user { login } } } } }
    reviewThreads(first: 100) { nodes {
    id isResolved path line
    comments(first: 30) { nodes { id body url authorAssociation author { __typename login } reactions(first: 20) { nodes { content user { login } } } } }
  } } } }
}`;

const AGENT_REPLY = /\[AI-generated\]/;
const AUTOFIX_ROUNDS = 5;

const requiredCache = {};
const DEFAULT_BRANCHES = new Set(["master", "main"]);
const TOOLS = { files: { name: "Files", script: "nvim ." }, changes: { name: "Changes", script: "lazygit" } };
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SNOOZE = [
  ["1h", "In 1 hour", () => Date.now() + 60 * 60000],
  ["3h", "In 3 hours", () => Date.now() + 3 * 60 * 60000],
  ["tomorrow", "Tomorrow", () => dayAt(1, conf().tomorrowHour)],
  ["week", "Next week", () => dayAt((1 - new Date().getDay() + 7) % 7 || 7, conf().tomorrowHour)],
];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MODELS = [
  [null, "Default model"],
  ["fable", "Fable"],
  ["opus", "Opus"],
  ["sonnet", "Sonnet"],
  ["haiku", "Haiku"],
];
const EFFORTS = [
  [null, "Default"],
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max"],
];
const MODES = [
  ["auto", "Auto"],
  ["plan", "Plan"],
  ["acceptEdits", "Accept edits"],
  ["manual", "Manual"],
];
const BRANCH_PROMPT =
  "You name git branches for a developer. Reply with only 2 to 5 lowercase English words joined by hyphens that say what the change does, for example rename-ci-test-databases. Never more than 5 words. Start with a ticket ID like pla-2525 when the request names one; it does not count as a word. Never use the names of repositories or folders where the work happens. No filler words, no prefix, no quotes.";
const FILLER = new Set([
  "a",
  "an",
  "the",
  "in",
  "on",
  "at",
  "of",
  "to",
  "for",
  "from",
  "with",
  "by",
  "and",
  "or",
  "is",
  "are",
  "be",
  "it",
  "this",
  "that",
  "i",
  "we",
  "you",
  "me",
  "my",
  "can",
  "could",
  "would",
  "should",
  "please",
  "need",
  "want",
  "like",
  "let",
  "lets",
  "just",
  "some",
  "also",
  "how",
  "what",
  "why",
  "do",
  "does",
  "under",
  "into",
  "folder",
  "repo",
  "hey",
  "hi",
  "ok",
  "maybe",
  "try",
  "help",
]);
const START_SCRIPT = `#!/bin/sh
FOLDER="$1"; BRANCH="$2"; MESSAGE_FILE="$3"; WORKTREE="$4"; shift 4
cd "$FOLDER" || exit 1
if [ "$WORKTREE" = 1 ] || [ "$WORKTREE" = 2 ]; then
  if [ "$WORKTREE" = 1 ]; then
    DEFAULT=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##'); DEFAULT=\${DEFAULT:-master}
    printf '\\033[2mUpdating %s…\\033[0m\\n' "$DEFAULT"
    if git fetch --no-tags -q origin "$DEFAULT"; then
      if [ "$(git branch --show-current)" = "$DEFAULT" ]; then git merge -q --ff-only "origin/$DEFAULT" || true; else git fetch -q . "origin/$DEFAULT:$DEFAULT" || true; fi
    else
      printf 'Could not update %s, using the local copy.\\n' "$DEFAULT"
    fi
    printf '\\033[2mCreating the worktree %s…\\033[0m\\n' "$BRANCH"
    OUT=$(command wt switch "$BRANCH" --create \${HERDR_BASE:+--base "$HERDR_BASE"} --no-cd --format json -y 2>&1) || { printf '%s\\n' "$OUT"; exit 1; }
  else
    printf '\\033[2mChecking out %s…\\033[0m\\n' "$BRANCH"
    OUT=$(command wt switch "$BRANCH" --no-cd --format json -y 2>&1) || { printf '%s\\n' "$OUT"; exit 1; }
  fi
  JSON=$(printf '%s\\n' "$OUT" | grep '^{' | tail -1)
  if command -v jq >/dev/null 2>&1; then DIR=$(printf '%s' "$JSON" | jq -r '.path // empty'); else DIR=$(printf '%s' "$JSON" | sed -n 's/.*"path" *: *"\\([^"]*\\)".*/\\1/p'); fi
  if [ -z "$DIR" ] || [ ! -d "$DIR" ]; then printf 'Could not find the new worktree folder. wt said:\\n%s\\n' "$OUT"; exit 1; fi
  cd "$DIR" || exit 1
  printf "%s" "$DIR" > "$MESSAGE_FILE.dir"
fi
TEXT=$(cat "$MESSAGE_FILE" 2>/dev/null)
rm -f "$MESSAGE_FILE"
# An agent that needs a step before it starts, in the session's folder: opencode creates its session there.
[ -n "$SETUP" ] && sh -c "$SETUP"
[ -z "$TEXT" ] && exec "$@"
[ -n "$PROMPT_FLAG" ] && exec "$@" "$PROMPT_FLAG" "$TEXT"
exec "$@" "$TEXT"
`;

const KEY_MODIFIERS = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘" };

const WELCOME_TOOLS = [
  ["wt", "command -v wt", "Creates the worktree of each new session.", "brew install worktrunk"],
  ["gh", "gh auth status", "Pull requests, auto-fix and merge when ready.", "brew install gh, then gh auth login"],
  [
    "nvim",
    "command -v nvim",
    "Files opens Neovim beside the agent.",
    "brew install neovim ripgrep fd tree-sitter-cli, then git clone https://github.com/LazyVim/starter ~/.config/nvim",
  ],
  ["lazygit", "command -v lazygit", "Changes opens lazygit beside the agent.", "brew install lazygit"],
];
const WELCOME_SKILLS = ["firehouse-pr-autofix", "firehouse-pr-fix", "firehouse-update-branch", "firehouse-spin-off"];
// Installs the skills of the release of version $1: each skills/firehouse-<name> goes to ~/.agents/skills,
// which opencode and other coding agents read, with a link from ~/.claude/skills for Claude Code. A skill
// that is a link already comes from a clone, where dev/install.sh keeps it. The old plugin folder,
// ~/.claude/skills/firehouse, goes away.
const SKILLS_SCRIPT = `set -e
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
curl -fsSL -o "$T/release.tar.gz" "https://github.com/frodsan/firehouse/archive/refs/tags/v$1.tar.gz" || { echo "Could not download Firehouse $1 from GitHub." >&2; exit 1; }
tar -xzf "$T/release.tar.gz" -C "$T"
mkdir -p "$HOME/.agents/skills" "$HOME/.claude/skills"
for S in "$T"/firehouse-*/skills/firehouse-*/; do
  N=$(basename "$S"); A="$HOME/.agents/skills/$N"; C="$HOME/.claude/skills/$N"
  [ -L "$A" ] && continue
  rm -rf "$A.new"; cp -R "$S" "$A.new"; rm -rf "$A"; mv "$A.new" "$A"
  [ -L "$C" ] || { rm -rf "$C"; ln -s "$A" "$C"; }
done
[ -L "$HOME/.claude/skills/firehouse" ] || rm -rf "$HOME/.claude/skills/firehouse"`;

let composerKeysBound = false;
const PR_LINK = /https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/;

const PR_QUEUE = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
  id state isDraft mergeable mergeStateStatus reviewDecision isMergeQueueEnabled isInMergeQueue autoMergeRequest { enabledAt } baseRefName headRefOid
  repository { defaultBranchRef { name } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
} } }`;

// Updates. The list asks GitHub for the latest release twice a day and saves it in firehouse.latest.
// firehouse.seenVersion is the installed version once the list has started.
const UPDATE_CHECK_MS = 12 * 3600000;
const UPDATE_PROMPT =
  "Read ~/.config/herdr-app/AGENTS.md, then add this layout from its latest release: https://github.com/frodsan/firehouse/releases/latest";

export function toolPane(kind, s, ps = panes()) {
  const id = (shared("tools.panes") ?? {})[`${s?.id}|${kind}`];

  return id ? (ps.find((p) => p.pane === id) ?? null) : null;
}

export function parseSnooze(text) {
  const value = text.trim().toLowerCase();
  if (!value) return null;
  const span = value.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)$/);
  if (span) {
    const n = Number(span[1]);
    const unit = span[2][0];

    return Date.now() + n * (unit === "m" ? 60000 : unit === "h" ? 3600000 : 86400000);
  }
  const timed = value.match(/^(?:(tomorrow|tmr|[a-z]{3})[a-z]*\s+)?(\d{1,2})(?:[:h.](\d{2}))?\s*(am|pm)?$/);
  if (!timed) return null;
  let hour = Number(timed[2]);
  const minute = Number(timed[3] ?? 0);
  if (timed[4] === "pm" && hour < 12) hour += 12;
  if (timed[4] === "am" && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  const day = timed[1];
  if (!day) {
    const today = dayAt(0, hour, minute);

    return today > Date.now() ? today : dayAt(1, hour, minute);
  }
  if (day === "tomorrow" || day === "tmr") return dayAt(1, hour, minute);
  const target = WEEKDAYS.indexOf(day);
  if (target === -1) return null;

  return dayAt((target - new Date().getDay() + 7) % 7 || 7, hour, minute);
}

export function snoozed(id, now = Date.now()) {
  return (
    Boolean(map("focus.untilReview")[id]) ||
    Boolean(map("focus.untilQueue")[id]) ||
    Boolean(map("focus.untilNeeded")[id]) ||
    (map("focus.snoozed")[id] ?? 0) > now
  );
}

export function hidden(id, now = Date.now()) {
  return Boolean(shared("focus.on")) && (!map("focus.starred")[id] || snoozed(id, now));
}

export default class Sessions extends View {
  init(_props, cx) {
    if (props()?.brand) return;
    if (props()?.bar) {
      initBar(this);
      // Herdr sends a command only to copies on screen, so the header misses them while the sidebar is hidden.
      // The tab bar takes them then.
      return this.readCommands(cx, () => !sidebarHidden());
    }
    if (props()?.pr) {
      this.panel = new PullRequestPanel();

      return this.panel.init(_props, cx);
    }
    if (props()?.header) {
      cx.timer.every(2000, (cx) => cx.notify());

      return this.readCommands(cx, sidebarHidden);
    }
    if (props()?.composer) return this.initComposer(cx);
    if (props()?.menu?.snoozeOnly) return this.initSnooze(cx);
    if (props()?.welcome) return this.initWelcome(cx);
    if (props()?.whatsNew) return this.initWhatsNew(cx);
    if (props()?.cleanUp) return;
    if (props()?.menu) {
      const entry = props().menu.entry;
      if (entry?.branch && !entry.pr?.baseRefName && entry.cwd)
        cx.spawn(async (cx) => {
          const r = await exec("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], {
            cwd: entry.cwd,
            on: entry.machine ?? undefined,
          }).catch(() => null);
          this.defaultBranch = r?.code === 0 ? r.stdout.trim().replace(/^origin\//, "") : null;
          cx.notify();
        });
      if (entry?.cwd)
        cx.spawn(async (cx) => {
          const r = await exec("git", ["remote", "get-url", "origin"], {
            cwd: entry.cwd,
            on: entry.machine ?? undefined,
          }).catch(() => null);
          this.repoUrl = r?.code === 0 ? githubUrl(r.stdout.trim()) : null;
          cx.notify();
        });

      return;
    }
    this.git = {};
    this.checked = {};
    this.collapsed = new Set(JSON.parse(localStorage.getItem("folders.collapsed") ?? "[]"));
    this.known = new Set(spaces().map((s) => s.id));
    this.statuses = Object.fromEntries(spaces().map((s) => [s.id, s.status]));
    this.pressed = null;
    this.over = null;
    this.editing = null;
    cx.spawn(async (cx) => {
      await syncSounds();
      cx.notify();
    });
    this.focusMute = conf().focusMute;
    cx.spawn(async () => loadExtensions());
    cx.timer.every(60000, () => {
      loadExtensions();
    });
    this.forwardedAt = Date.now();
    cx.timer.every(250, (cx) => {
      const job = shared("sessions.forward");
      if (!job || job.at <= this.forwardedAt) return;
      this.forwardedAt = job.at;
      try {
        this.command(job.command, cx);
      } catch (e) {
        notify({ title: `Could not run sessions.${job.command}`, body: String(e?.message ?? e), level: "error" });
      }
      cx.notify();
    });
    if (!shared("sessions.welcomed"))
      cx.timer.after(1500, () => {
        setShared("sessions.welcomed", true);
        openWelcome();
      });
    // After an update, show what changed since the version this person last saw. A new install sees the welcome instead.
    // On a clone install, where the layout links into a git repo, the person wrote the changes, so What's new
    // stays closed and the version is only saved. The link in Firehouse settings still shows it.
    cx.spawn(async () => {
      const clone = (await configFolder()) !== appHome();
      await syncInstalledVersion(clone ? () => {} : (since) => cx.timer.after(1500, () => openWhatsNew(since)));
    });
    const updateDue = () => Date.now() - (shared("firehouse.latest")?.at ?? 0) > UPDATE_CHECK_MS;
    cx.timer.after(10000, () => {
      if (updateDue()) checkUpdate();
    });
    cx.timer.every(3600000, () => {
      syncInstalledVersion();
      if (updateDue()) checkUpdate();
    });
    this.refreshGit(cx);
    cx.timer.every(2000, (cx) => {
      if (conf().focusMute !== this.focusMute) {
        this.focusMute = conf().focusMute;
        syncSounds();
      }
      this.refreshGit(cx);
      this.autoSettle(cx);
      this.runRequests(cx);
      this.kickAutoFix(cx);
      this.runSpinoffs(cx);
      this.readWorktreePaths(cx);
    });
    cx.timer.every(PR_FRESH_MS, (cx) => this.refreshPullRequests(cx));
    cx.timer.every(REVIEW_CHECK_MS, (cx) => {
      this.checkReviews(cx);
      this.checkNeeded(cx);
    });
    cx.timer.every(AUTO_FIX_MS, (cx) => {
      this.runAutoFix(cx);
      this.runMergeWhenReady(cx);
    });
    cx.timer.every(5000, (cx) => this.readAutoFixStatus(cx));
    cx.timer.after(20000, (cx) => this.purgeSettled(cx));
    cx.timer.every(10 * 60000, (cx) => this.purgeSettled(cx));
    cx.timer.after(8000, () => {
      this.resumeAfterBoot().catch(() => null);
    });
    cx.spawn(async () => {
      await checkAgents().catch(() => null);
    });
    cx.timer.every(30000, (cx) => cx.notify());
  }

  where(s, ps) {
    return JSON.stringify([s.machine ?? null, map("sessions.repoOf")[s.id] ?? place(s, ps)]);
  }

  checkMainCheckouts(cx, force = false) {
    if (this.checkingMains || (!force && Date.now() - (this.mainsCheckedAt ?? 0) < GIT_REFRESH_MS)) return;
    this.checkingMains = true;
    this.mainsCheckedAt = Date.now();
    const ps = panes();
    const keys = [
      ...new Set([...spaces().map((sp) => this.info(sp, ps).folderKey), ...(shared("sessions.folders") ?? [])]),
    ].filter((key) => JSON.parse(key)[1] !== home());
    cx.spawn(async (cx) => {
      this.mains ??= {};
      for (const key of keys) {
        const [on, path] = JSON.parse(key);
        try {
          const branch = (await exec("git", ["branch", "--show-current"], { cwd: path, on })).stdout.trim();
          const def = (
            await exec("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: path, on })
          ).stdout
            .trim()
            .replace(/^origin\//, "");
          const dirty = Boolean(
            (
              await exec("git", ["--no-optional-locks", "status", "--porcelain", "--untracked-files=no"], {
                cwd: path,
                on,
              })
            ).stdout.trim(),
          );
          this.mains[key] = { branch, def, dirty };
        } catch {}
      }
      this.checkingMains = false;
      cx.notify();
    });
  }

  switchToDefault(key, cx) {
    const [on, path] = JSON.parse(key);
    const main = this.mains?.[key];
    if (!main?.def) return;
    cx.spawn(async (cx) => {
      const switched = await exec("git", ["switch", main.def], { cwd: path, on }).catch((e) => ({
        code: 1,
        stderr: e.message,
      }));
      if (switched.code !== 0)
        notify({
          title: `Could not switch ${base(path)} to ${main.def}`,
          body: (switched.stderr || switched.stdout).trim(),
          level: "error",
        });
      else {
        const pulled = await exec("git", ["pull", "-q", "--ff-only", "origin", main.def], { cwd: path, on }).catch(
          (e) => ({ code: 1, stderr: e.message }),
        );
        if (pulled.code !== 0)
          notify({
            title: `${base(path)} is on ${main.def}, but not up to date`,
            body: (pulled.stderr || pulled.stdout).trim().split("\n").slice(-2).join(" "),
            level: "warning",
          });
      }
      this.checkMainCheckouts(cx, true);
    });
  }

  refreshGit(cx) {
    this.checkMainCheckouts(cx);
    if (this.refreshing) return;
    const ps = panes();
    const now = Date.now();
    const due = [...new Set(spaces().map((s) => this.where(s, ps)))].filter(
      (k) => !(k in this.git) || (window().active && now - (this.checked[k] ?? 0) > GIT_REFRESH_MS),
    );
    this.watchStatuses();
    if (!due.length) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      for (const key of due) await this.check(key);
      this.refreshing = false;
      this.refreshPullRequests(cx);
      cx.notify();
    });
  }

  watchStatuses() {
    for (const s of spaces()) {
      const before = this.statuses[s.id];
      if (s.status !== before && s.status === "blocked" && snoozed(s.id)) wakeForYou(s.id);
      else if (s.status !== before && s.status === "blocked" && shared("focus.on") && !hidden(s.id) && !s.active)
        playSound("blocked");
      if (before === "working" && s.status !== "working") {
        const k = this.where(s, panes());
        delete this.checked[k];
      }
      this.statuses[s.id] = s.status;
    }
  }

  async check(key) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    try {
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
      if (top.code !== 0) {
        this.git[key] = null;

        return;
      }
      const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on });
      const branch = await exec("git", ["branch", "--show-current"], { cwd, on });
      const dir = common.stdout.trim();
      const root = dir.endsWith("/.git") ? dir.slice(0, -5) : top.stdout.trim();
      this.git[key] = {
        on,
        cwd,
        root,
        top: top.stdout.trim(),
        linked: dir !== `${top.stdout.trim()}/.git`,
        branch: branch.stdout.trim() || null,
      };
    } catch {
      this.git[key] ??= null;
    }
  }

  prKey(g) {
    return `${g.on ?? ""}|${g.root}|${g.branch}`;
  }

  async repoOf(g) {
    this.remotes ??= {};
    const key = `${g.on ?? ""}|${g.root}`;
    if (key in this.remotes) return this.remotes[key];
    const r = await exec("git", ["remote", "get-url", "origin"], { cwd: g.root, on: g.on }).catch(() => null);
    const m = r?.code === 0 ? r.stdout.trim().match(/github\.com[:/]([^/]+)\/(.+?)(\.git)?$/) : null;
    this.remotes[key] = m ? { owner: m[1], name: m[2] } : null;

    return this.remotes[key];
  }

  // The Refresh button. It asks git and GitHub now, and shows a spinner until the pull requests come back.
  refreshNow(cx) {
    if (this.manualRefresh) return;
    this.manualRefresh = true;
    this.prsRefreshedAt = 0;
    this.refreshGit(cx);
    this.refreshPullRequests(cx);
    if (!this.prsRefreshing) this.manualRefresh = false;
    cx.notify();
  }

  refreshPullRequests(cx) {
    if (this.prsRefreshing || Date.now() - (this.prsRefreshedAt ?? 0) < prInterval() - 500) return;
    const branches = [
      ...new Map(
        Object.values(this.git)
          .filter((g) => g?.branch && !DEFAULT_BRANCHES.has(g.branch))
          .map((g) => [this.prKey(g), g]),
      ).values(),
    ];
    if (!branches.length) return;
    this.prsRefreshing = true;
    cx.spawn(async (cx) => {
      try {
        const byMachine = new Map();
        for (const g of branches) {
          const repo = await this.repoOf(g);
          if (!repo) continue;
          if (!byMachine.has(g.on ?? "")) byMachine.set(g.on ?? "", []);
          byMachine.get(g.on ?? "").push({ g, repo });
        }
        const fields =
          "number title state isDraft url reviewDecision createdAt baseRefName autoMergeRequest { enabledAt }";
        let changed = false;
        for (const [on, items] of byMachine) {
          const query = `query { rateLimit { cost used remaining limit resetAt } ${items.map(({ g, repo }, i) => `b${i}: repository(owner: ${JSON.stringify(repo.owner)}, name: ${JSON.stringify(repo.name)}) { defaultBranchRef { name } pullRequests(headRefName: ${JSON.stringify(g.branch)}, first: 5, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ${fields} } } }`).join(" ")} }`;
          const r = await exec("gh", ["api", "graphql", "-f", `query=${query}`], { on: on || undefined }).catch(
            () => null,
          );
          if (r?.code !== 0) continue;
          const data = JSON.parse(r.stdout).data ?? {};
          if (data.rateLimit && !on) setShared("github.rateLimit", { ...data.rateLimit, at: Date.now() });
          const prs = { ...map("sessions.prs") };
          items.forEach(({ g }, i) => {
            const nodes = data[`b${i}`]?.pullRequests?.nodes;
            if (!nodes) return;
            const found = nodes.find((n) => n.state === "OPEN") ?? nodes[0] ?? null;
            const base = data[`b${i}`]?.defaultBranchRef?.name;
            const pr = found ? { ...found, stacked: Boolean(base) && found.baseRefName !== base } : null;
            const key = this.prKey(g);
            if (JSON.stringify(prs[key]?.pr ?? null) !== JSON.stringify(pr)) changed = true;
            prs[key] = { pr, at: Date.now() };
          });
          setShared("sessions.prs", prs);
        }
        if (changed) cx.notify();
      } finally {
        this.prsRefreshing = false;
        this.prsRefreshedAt = Date.now();
        if (this.manualRefresh) {
          this.manualRefresh = false;
          cx.notify();
        }
      }
    });
  }

  info(s, ps) {
    const g = this.git[this.where(s, ps)] ?? null;
    const pr = g?.branch ? (map("sessions.prs")[this.prKey(g)]?.pr ?? null) : null;
    const folder = g ? g.root : place(s, ps);
    const name = pr?.title ?? (s.named ? s.name : g?.linked && g.branch ? g.branch : s.name);

    return { s, g, pr, folder, folderKey: JSON.stringify([s.machine ?? null, folder]), name };
  }

  addFolders(keys) {
    const saved = shared("sessions.folders") ?? [];
    const next = [...new Set([...saved, ...keys])];
    if (next.length !== saved.length) setShared("sessions.folders", next);
  }

  async addPickedFolder() {
    const path = await pickFolder({ prompt: "Add folder" });
    if (!path) return;
    const top = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: path }).catch(
      () => null,
    );
    const dir = top?.code === 0 ? top.stdout.trim() : "";
    this.addFolders([JSON.stringify([null, dir.endsWith("/.git") ? dir.slice(0, -5) : path])]);
  }

  folderSessions(folderKey) {
    const ps = panes();

    return spaces().filter((sp) => !isSideSpace(sp) && this.info(sp, ps).folderKey === folderKey);
  }

  removeFolder() {
    const folderKey = shared("sessions.removing")?.folder;
    if (!folderKey) return;
    setShared("sessions.removing", null);
    for (const sp of this.folderSessions(folderKey)) run("space.close", { id: sp.id, confirmed: true });
    setShared(
      "sessions.folders",
      (shared("sessions.folders") ?? []).filter((key) => key !== folderKey),
    );
  }

  async forgetPending(cx) {
    const job = shared("sessions.removing");
    if (!job?.settled && !job?.keptAll && !job?.all && !job?.skip) return;
    setShared("sessions.removing", null);
    if (job.all || job.skip) {
      // Clean up: the settled sessions leave the list at once, and their cleanup runs now instead of after the keep
      // time. "Clean up all" forces it; "Only the ones without changes" skips those the dialog named.
      const skip = new Set(job.skip ?? []);
      const due = allSettled().filter((e) => !skip.has(e.key));
      setShared(
        "sessions.archive",
        allSettled().filter((e) => skip.has(e.key)),
      );
      cx.notify();
      let kept = 0;
      for (const entry of due) {
        const reason = await cleanUpSettled(entry, Boolean(job.force)).catch((e) => String(e?.message ?? e));
        if (reason) {
          kept += 1;
          setShared("sessions.archive", [...allSettled(), { ...entry, kept: reason }]);
        }
      }
      if (kept)
        notify({
          title: `Kept ${kept} of ${due.length} worktrees`,
          body: `${kept === 1 ? "It has" : "They have"} uncommitted changes or commits that are not on GitHub. ${kept === 1 ? "It stays" : "They stay"} under Settled.`,
          level: "warning",
          timeout: 8000,
        });

      return cx.notify();
    }
    const entries = job.keptAll
      ? allSettled().filter((e) => e.kept)
      : allSettled().filter((e) => e.key === job.settled);
    const failed = [];
    for (const entry of entries) {
      const kept = await forgetSettled(entry, job.keptAll || Boolean(job.force)).catch((e) => e.message);
      if (kept) failed.push(`${entry.name}: ${kept}`);
    }
    if (failed.length === 1 && !job.keptAll)
      notify({
        title: `Kept the worktree of “${entries[0].name}”`,
        body: `It has ${failed[0].split(": ").slice(1).join(": ")}. Push or discard them, then remove it again.`,
        level: "warning",
      });
    else if (failed.length)
      notify({
        title: `Could not remove ${failed.length} of ${entries.length} settled sessions`,
        body: failed.slice(0, 3).join("\n"),
        level: "warning",
      });
    cx.notify();
  }

  active() {
    return spaces().find((space) => space.active) ?? null;
  }

  readCommands(cx, skip) {
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (skip()) continue;
        try {
          if (command.startsWith("ext-")) this.toggleExtension(command.slice(4));
          else if (command === "focus") await this.focusPressed();
          else if (command === "chats") this.toggleChats();
          else if (command === "reviews") this.toggleReviews();
          else setShared("sessions.forward", { command, at: Date.now() });
        } catch (e) {
          notify({ title: `Could not run sessions.${command}`, body: String(e?.message ?? e), level: "error" });
        }
        cx.notify();
      }
    });
  }

  async focusPressed() {
    const elsewhere = this.chatsMode || this.reviewsMode || this.activeView() !== "work";
    this.setChatsMode(false);
    if (elsewhere) {
      if (this.activeView() !== "work") this.showView("work");
      if (!shared("focus.on")) await setFocus(true);

      return;
    }
    await setFocus(!shared("focus.on"));
  }

  get chatsMode() {
    return !listVisible() && sidebarList() === "chats";
  }

  get reviewsMode() {
    return !listVisible() && sidebarList() === "reviews";
  }

  toggleReviews() {
    if (this.reviewsMode || this.activeView() === "reviews-view") return this.showView("work");
    run("layout.select", { stack: "sidebar-lists", child: "reviews" });
    if (shared("reviews.selected")) run("layout.select", { stack: "views", child: "reviews-view" });
  }

  setChatsMode(on) {
    if (on !== this.chatsMode) run("layout.select", { stack: "sidebar-lists", child: on ? "chats" : "sessions" });
  }

  toggleChats() {
    const on = !(this.chatsMode && this.activeView() === "work");
    if (this.activeView() !== "work") this.showView("work");
    this.setChatsMode(on);
  }

  activeView() {
    const find = (node, id) => (node?.id === id ? node : (node?.children ?? []).map((c) => find(c, id)).find(Boolean));

    return find(layout(), "views")?.active ?? "work";
  }

  showView(id) {
    const ext = extensions().find((e) => e.view === id);
    run("layout.select", { stack: "views", child: id });
    run("layout.select", { stack: "sidebar-lists", child: ext?.sidebar ?? "sessions" });
  }

  toggleExtension(id) {
    const ext = extensions().find((e) => e.id === id);
    if (!ext) return;
    this.setChatsMode(false);
    this.showView(this.activeView() === ext.view ? "work" : ext.view);
  }

  runSpinoffs(cx) {
    this.spinning ??= new Set();
    cx.spawn(async (cx) => {
      const list = await exec("sh", ["-c", 'ls "$1"/*.json 2>/dev/null', "sh", SPINOFF_DIR()]).catch(() => null);
      const files = (list?.stdout ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((path) => path && !this.spinning.has(path));
      for (const path of files) {
        this.spinning.add(path);
        try {
          const text = await readTextFile(path).catch(() => null);
          await exec("rm", ["-f", path]);
          if (text) await spinOff(JSON.parse(text));
        } catch (e) {
          notify({ title: "Could not spin off", body: e.message, level: "error" });
        } finally {
          this.spinning.delete(path);
        }
        cx.notify();
      }
    });
  }

  runRequests(cx) {
    const jobs = shared("sessions.requests") ?? [];
    if (!jobs.length) return;
    setShared("sessions.requests", []);
    for (const job of jobs) {
      if (Date.now() - job.at > 60000) continue;
      cx.spawn(async (cx) => {
        try {
          if (job.kind === "settle") await settleSession(job.entry);
          if (job.kind === "automerge") await setAutoMerge(job.entry, job.on);
          if (job.kind === "ready") await markReadyNow(job.entry);
          if (job.kind === "reopen") await reopenNow(job.entry);
          if (job.kind === "remove-ask") await this.askRemove(job.entry);
        } catch (e) {
          notify({
            title:
              {
                automerge: "Could not change auto-merge",
                ready: "Could not mark ready for review",
                reopen: "Could not reopen the pull request",
              }[job.kind] ?? "Could not settle",
            body: e.message,
            level: "error",
          });
        }
        cx.notify();
      });
    }
  }

  command(command, cx) {
    if (command.startsWith("ext-")) return this.toggleExtension(command.slice(4));
    if (command === "github" && this.activeView() === "reviews-view") {
      const url = shared("reviews.selected");
      if (url) exec("open", [url]);

      return;
    }
    if (command === "requests") return this.runRequests(cx);
    if (command === "autofix-now") {
      // Run now: a round right away, even after needs you or a pause. It starts the round count again and forgets
      // what it already tried, so failing checks and open threads go to the agent again. 👎 warnings stay handled.
      const space = this.active();
      if (!space) return;
      const config = map("pr.autoFix")[space.id];
      if (config) {
        const { paused: _paused, ...rest } = config;
        const handled = (rest.handled ?? []).filter((key) => key.startsWith("dislike:"));
        setShared("pr.autoFix", { ...map("pr.autoFix"), [space.id]: { ...rest, handled, rounds: 0 } });
        const status = { ...map("pr.autoFixStatus") };
        if (status[space.id]?.state === "needs_you") {
          delete status[space.id];
          setShared("pr.autoFixStatus", status);
        }
      }

      return this.runAutoFix(cx, space.id);
    }
    if (command === "spinoff") return this.runSpinoffs(cx);
    if (command === "remove-folder") return this.removeFolder();
    if (command === "forget-settled") return cx.spawn(async (cx) => this.forgetPending(cx));
    if (command === "new-chat") return run("chats.new");
    if (command === "chats") return this.toggleChats();
    if (command === "remove-confirmed") {
      const job = shared("sessions.removeAsk");
      setShared("sessions.removeAsk", null);
      if (!job?.entry || Date.now() - job.at > 10 * 60000) return;
      const e = job.entry;
      run("space.close", { id: e.id, confirmed: true });

      return cx.spawn(async (cx) => {
        // Remove means remove: the worktree goes even with uncommitted changes, and so does the conversation, once the
        // space is gone. The branch stays, with every commit.
        const failed = await cleanUpSettled({ key: `remove-${e.id}`, cwd: e.top, claude: null }, true).catch((err) =>
          String(err?.message ?? err),
        );
        if (failed)
          notify({
            title: `Could not delete the worktree of “${e.name}”`,
            body: `${failed}. It is in ${e.top}.`,
            level: "error",
            timeout: 8000,
          });
        if (job.claude) await deleteConversation(job.agent ?? "claude", e.top, job.claude);
        cx.notify();
      });
    }
    if (command === "list") {
      run("layout.show", { id: "sidebar" });
      this.showView("work");
      if (shared("focus.on"))
        return cx.spawn(async (cx) => {
          await setFocus(false);
          cx.notify();
        });

      return;
    }
    if (command === "reviews") return this.toggleReviews();
    if (command === "checkout-pr") return this.checkoutPr(cx);
    if (command === "new-session") return sidebarList() === "chats" ? run("chats.new") : this.openComposer();
    if (command === "dev") return cx.spawn(async () => this.openDev());
    if (command === "settings") return openSettings();
    if (command === "welcome") return openWelcome();
    if (command === "whats-new") return openWhatsNew();
    if (command === "update") return cx.spawn(async () => this.openUpdate());
    if (command === "shortcuts") return openOverlay({ mod: "shortcuts", kind: "dialog", width: 880, height: 420 });
    const s = this.active();
    if (command === "next" || command === "prev") {
      const order = this.visibleOrder ?? [];
      if (!order.length) return;
      const index = s ? order.indexOf(s.id) : -1;
      const next =
        index === -1
          ? command === "next"
            ? 0
            : order.length - 1
          : Math.min(Math.max(index + (command === "next" ? 1 : -1), 0), order.length - 1);
      const target = spaces().find((space) => space.id === order[next]);
      if (target && target.id !== s?.id) {
        run("space.select", { id: target.id });
        this.openClaude(target, cx);
      }

      return;
    }
    if (!s) return;
    const ps = panes();
    const info = this.info(s, ps);
    const viewExt = command === "github" ? extensions().find((e) => e.view === this.activeView() && e.github) : null;
    if (viewExt) return run(viewExt.github);
    if (command === "github") {
      if (info.pr?.url) exec("open", [info.pr.url]);
    } else if (command === "files" || command === "changes") {
      const ps = panes();
      const pane = toolPane(command, s, ps);
      if (pane) {
        if (ps.find((p) => p.focused)?.pane === pane.pane) run("pane.close", { pane: pane.pane });
        else run("pane.focus", { pane: pane.pane });
        return;
      }
      const folder = place(s, ps);
      const tab = s.tabs.find((x) => x.active)?.id;
      const before = new Set(ps.map((p) => p.pane));
      const key = `${s.id}|${command}`;
      cx.spawn(async (cx) => {
        const shell = await exec("sh", [
          "-c",
          "dscl . -read \"/Users/$USER\" UserShell 2>/dev/null | awk '{print $2}'",
        ]).catch(() => null);
        if (command === "changes") {
          // lazygit exits at once outside a git repo, so say why here instead of opening a pane that fails.
          const on = s.machine ?? undefined;
          const repo = await exec("git", ["rev-parse", "--is-inside-work-tree"], { cwd: folder, on }).catch(() => null);
          if (repo?.code !== 0 || repo.stdout.trim() !== "true") {
            notify({
              title: "Changes needs a git repository",
              body: `${folder.replace(home(), "~")} is not in a git repository. Open Changes from a session in a repo.`,
              level: "info",
            });

            return;
          }
          const found = await exec(shell?.stdout.trim() || "/bin/zsh", ["-ilc", "command -v lazygit"], { on }).catch(
            () => null,
          );
          if (found?.code !== 0) {
            notify({
              title: "lazygit is not installed",
              body: "Changes opens lazygit. Install it with brew install lazygit.",
              level: "info",
            });

            return;
          }
        }
        run("terminal.open", {
          argv: [shell?.stdout.trim() || "/bin/zsh", "-ilc", TOOLS[command].script],
          folder,
          place: "right",
        });
        for (let i = 0; i < 20; i++) {
          const added = panes().find((p) => p.tab === tab && !before.has(p.pane));
          if (added) {
            setShared("tools.panes", { ...shared("tools.panes"), [key]: added.pane });
            break;
          }
          await new Promise((resolve) => cx.timer.after(100, resolve));
        }
      });
    } else if (command === "pull-request") {
      const find = (node, id) =>
        node?.id === id ? node : (node?.children ?? []).map((c) => find(c, id)).find(Boolean);
      const root = layout();
      const panel = find(root, "panel");
      const body = find(root, "panel-body");
      if (panel && !panel.hidden && body?.active === command) run("layout.hide", { id: "panel" });
      else {
        run("layout.select", { stack: "panel-body", child: command });
        run("layout.show", { id: "panel" });
      }
    } else if (command === "rails") {
      const existing = s.tabs.find((tab) => tab.named && tab.name === "Rails console");
      if (existing) run("tab.select", { id: existing.id });
      else run("tab.new", { space: s.id, name: "Rails console", folder: place(s, ps), argv: ["bin/rails", "console"] });
    } else if (command === "new") {
      return this.openComposer();
    } else if (command === "new-worktree-dialog") {
      const root = info.g?.root;
      if (root)
        openOverlay({
          mod: "worktree",
          kind: "dialog",
          width: 460,
          height: 420,
          props: { folder: root, machine: s.machine, action: "new", argv: [AGENTS[newSessionAgent()].bin] },
        });
      else run("space.new", { argv: [AGENTS[newSessionAgent()].bin] });
    }
  }

  async markReady(row, state) {
    if (!state.readyForReview || map("pr.readyFor")[row.s.id] === state.headRefOid) return;
    setShared("pr.readyFor", { ...map("pr.readyFor"), [row.s.id]: state.headRefOid });
    const ready = await exec("gh", ["pr", "ready", state.url], { cwd: row.g.top, on: row.g.on }).catch(() => null);
    if (ready?.code === 0) {
      const prs = { ...map("sessions.prs") };
      for (const [key, value] of Object.entries(prs))
        if (value?.pr?.url === state.url) prs[key] = { ...value, pr: { ...value.pr, isDraft: false } };
      setShared("sessions.prs", prs);
      autoNotify({
        title: `Ready for review: ${row.name}`,
        body: "Auto-fix is done: CI is green and every thread is resolved.",
        level: "success",
        timeout: 5000,
      });
    } else
      autoNotify({
        title: `Could not mark ready: ${row.name}`,
        body: ((ready?.stderr || ready?.stdout) ?? "").trim(),
        level: "error",
      });
  }

  runMergeWhenReady(cx) {
    const waiting = map("pr.mergeWhenReady");
    if (!Object.keys(waiting).length || this.merging) return;
    this.merging = true;
    cx.spawn(async (cx) => {
      for (const [id, job] of Object.entries(waiting)) {
        const space = spaces().find((sp) => sp.id === id);
        const update = (change) =>
          setShared(
            "pr.mergeWhenReady",
            change
              ? { ...map("pr.mergeWhenReady"), [id]: { ...map("pr.mergeWhenReady")[id], ...change } }
              : Object.fromEntries(Object.entries(map("pr.mergeWhenReady")).filter(([key]) => key !== id)),
          );
        try {
          const pr = await queueState(job.url, job.cwd, job.machine);
          if (pr.state !== "OPEN") {
            update(null);
            clearQueueSnooze(id);
            continue;
          }
          if (job.direct) {
            if (space?.status === "working" || space?.status === "blocked" || pr.stacked || autoFixBusy(id)) continue;
            if (
              pr.isDraft ||
              pr.mergeable !== "MERGEABLE" ||
              pr.reviewDecision !== "APPROVED" ||
              !["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(pr.mergeStateStatus)
            )
              continue;
            if (!inMergeHours()) continue;
            const r = await exec(
              "gh",
              [
                "pr",
                "merge",
                job.url,
                job.method === "SQUASH" ? "--squash" : job.method === "REBASE" ? "--rebase" : "--merge",
              ],
              { cwd: job.cwd, on: job.machine ?? undefined },
            );
            if (r.code === 0) {
              update(null);
              autoNotify({ title: `Merged: ${space?.name ?? job.url}`, level: "success", timeout: 5000 });
            } else
              autoNotify({
                title: `Could not merge ${space?.name ?? job.url}`,
                body: (r.stderr || r.stdout || "").trim().slice(0, 300),
                level: "error",
              });
            continue;
          }
          if (pr.isInMergeQueue) {
            if (autoFixBusy(id) || space?.status === "blocked") {
              const out = await exec(
                "gh",
                [
                  "api",
                  "graphql",
                  "-f",
                  "query=mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { mergeQueueEntry { id } } }",
                  "-f",
                  `id=${pr.id}`,
                ],
                { cwd: job.cwd, on: job.machine ?? undefined },
              ).catch(() => null);
              if (out?.code === 0) {
                update({ state: "waiting" });
                autoNotify({
                  title: `Left the merge queue: ${space?.name ?? job.url}`,
                  body: "Auto-fix is working on it again. Herdr queues it back when auto-fix is done.",
                  level: "info",
                  action: { name: "space.select", args: { id } },
                });
              }
              continue;
            }
            if (job.state !== "queued") {
              update({ state: "queued" });
              queueSnooze(id);
            }
            continue;
          }
          if (job.state === "queued" && (autoFixBusy(id) || space?.status === "blocked")) {
            update({ state: "waiting" });
            continue;
          }
          if (job.state === "dropped") {
            const status = map("pr.autoFixStatus")[id];
            if (map("pr.autoFix")[id] && status?.state === "done" && status.at > (job.droppedAt ?? job.at))
              update({ state: "waiting" });
            else if (job.droppedHead && pr.headRefOid !== job.droppedHead) update({ state: "waiting" });
            else continue;
          }
          if (job.state === "queued") {
            update({ state: "dropped", droppedAt: Date.now(), droppedHead: pr.headRefOid });
            // Auto-fix sees conflicts and failing checks on the PR's own commit, so it can fix those and
            // the session stays snoozed. It cannot see merge group checks, so any other drop needs you.
            const fix = map("pr.autoFix")[id];
            const fixable =
              fix &&
              !fix.paused &&
              (pr.mergeable === "CONFLICTING" || pr.checks === "FAILURE" || pr.checks === "ERROR");
            if (fixable) {
              if (map("focus.untilQueue")[id]) snooze(id, "needed");
              autoNotify({
                title: `Left the merge queue: ${space?.name ?? job.url}`,
                body: `${pr.mergeable === "CONFLICTING" ? "It has conflicts" : "A check failed"}. Auto-fix works on it, and Herdr queues it again after the fix.`,
                level: "info",
                action: { name: "space.select", args: { id } },
              });
              continue;
            }
            wakeForYou(id);
            autoNotify({
              title: `Left the merge queue: ${space?.name ?? job.url}`,
              body: "Look at the PR. Push a fix to queue it again, or turn Merge when ready off and on.",
              level: "error",
              action: { name: "space.select", args: { id } },
            });
            continue;
          }
          if (space?.status === "working" || space?.status === "blocked" || pr.stacked) continue;
          if (autoFixBusy(id)) continue;
          if (
            pr.isDraft ||
            pr.mergeable !== "MERGEABLE" ||
            pr.reviewDecision !== "APPROVED" ||
            !["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(pr.mergeStateStatus)
          )
            continue;
          if (!inMergeHours()) continue;
          const r = await exec(
            "gh",
            [
              "api",
              "graphql",
              "-f",
              "query=mutation($id: ID!) { enqueuePullRequest(input: { pullRequestId: $id }) { mergeQueueEntry { position } } }",
              "-f",
              `id=${pr.id}`,
            ],
            { cwd: job.cwd, on: job.machine ?? undefined },
          );
          if (r.code === 0) {
            update({ state: "queued" });
            queueSnooze(id);
          }
        } catch {}
      }
      this.merging = false;
      cx.notify();
    });
  }

  purgeSettled(cx) {
    if (this.purging) return;
    const due = allSettled().filter(expired);
    if (!due.length) return;
    this.purging = true;
    cx.spawn(async (cx) => {
      for (const entry of due) await forgetSettled(entry, true).catch(() => null);
      this.purging = false;
      cx.notify();
    });
  }

  readAutoFixStatus(cx) {
    const enabled = map("pr.autoFix");
    const ids = Object.keys(enabled);
    if (!ids.length) return;
    cx.spawn(async (cx) => {
      const status = { ...map("pr.autoFixStatus") };
      let changed = false;
      for (const id of ids) {
        const number = enabled[id].number;
        if (!number) continue;
        const text = await readTextFile(`${AUTOFIX_DIR()}/${number}.json`).catch(() => null);
        if (!text) {
          // Claude can finish a round without writing its report. Without this, the round never ends
          // and merge when ready waits forever. After a minute of Claude idle, count the round as done.
          const round = enabled[id].round;
          const space = spaces().find((sp) => sp.id === id);
          const open = round && (!status[id] || status[id].at < round.at);
          const idle =
            open && space && space.status !== "working" && space.status !== "blocked" && Date.now() - round.at > 60000;
          this.fixIdleSince ??= {};
          if (!idle) {
            delete this.fixIdleSince[id];
            continue;
          }
          this.fixIdleSince[id] ??= Date.now();
          if (Date.now() - this.fixIdleSince[id] < 60000) continue;
          delete this.fixIdleSince[id];
          status[id] = { state: "done", reason: "The agent finished without a report", at: Date.now() };
          endFixRound(id, "Finished without a report");
          changed = true;
          continue;
        }
        await exec("rm", ["-f", `${AUTOFIX_DIR()}/${number}.json`]);
        const report = JSON.parse(text);
        status[id] = {
          state: report.state === "needs_you" ? "needs_you" : "done",
          reason: report.reason ?? "",
          at: Date.now(),
        };
        endFixRound(
          id,
          report.reason || (status[id].state === "needs_you" ? "Needs you" : "Done"),
          status[id].state === "needs_you",
        );
        if (status[id].state === "needs_you") wakeForYou(id);
        changed = true;
      }
      if (changed) {
        setShared("pr.autoFixStatus", status);
        cx.notify();
      }
    });
  }

  setAutoFixOffer(id, offer) {
    const all = { ...map("pr.autoFixOffer") };
    if (JSON.stringify(all[id] ?? null) === JSON.stringify(offer)) return;
    if (offer) all[id] = offer;
    else delete all[id];
    setShared("pr.autoFixOffer", all);
  }

  // The start script writes the new worktree folder to <message file>.dir. Saving it in sessions.repoOf
  // makes where() use it, so the sidebar shows the worktree even when Herdr reports the pane's folder late or never.
  readWorktreePaths(cx) {
    const waiting = Object.entries(map("sessions.whereFile"));
    if (!waiting.length || this.readingPaths) return;
    this.readingPaths = true;
    cx.spawn(async (cx) => {
      try {
        for (const [id, w] of waiting) {
          const drop = () =>
            setShared(
              "sessions.whereFile",
              Object.fromEntries(Object.entries(map("sessions.whereFile")).filter(([key]) => key !== id)),
            );
          if (Date.now() - w.at > 10 * 60000) {
            drop();
            continue;
          }
          const r = await exec("cat", [w.file], { on: w.machine ?? undefined }).catch(() => null);
          const path = r?.code === 0 ? r.stdout.trim() : "";
          if (!path) continue;
          setShared("sessions.repoOf", { ...map("sessions.repoOf"), [id]: path });
          drop();
          exec("rm", ["-f", w.file], { on: w.machine ?? undefined }).catch(() => null);
          cx.notify();
        }
      } finally {
        this.readingPaths = false;
      }
    });
  }

  // Starts the first round of a session that just turned auto-fix on, once Claude is idle.
  kickAutoFix(cx) {
    const idle = (id) => {
      const s = spaces().find((sp) => sp.id === id);

      return s && s.status !== "working" && s.status !== "blocked";
    };
    const id = Object.entries(map("pr.autoFix")).find(([id, c]) => c.kick && idle(id))?.[0];
    if (id) this.runAutoFix(cx, id);
  }

  runAutoFix(cx, now = null) {
    const enabled = map("pr.autoFix");
    if (!Object.keys(enabled).length) return;
    if (this.fixing) {
      if (now) this.fixNow = now;

      return;
    }
    this.fixing = true;
    cx.spawn(async (cx) => {
      const ps = panes();
      for (const [id, config] of Object.entries(enabled)) {
        const space = spaces().find((sp) => sp.id === id);
        if (now && id !== now) continue;
        if (!space) continue;
        if (space.status === "working" || space.status === "blocked") {
          if (!config.round || map("pr.autoFixStatus")[id])
            setFixWhy(
              id,
              "waiting",
              space.status === "working"
                ? "The agent is busy. Auto-fix runs when it is idle."
                : "The session waits for you, so auto-fix waits too.",
            );
          continue;
        }
        if (config.kick) {
          const { kick: _kick, ...rest } = map("pr.autoFix")[id] ?? {};
          setShared("pr.autoFix", { ...map("pr.autoFix"), [id]: rest });
        }
        // You look at the session only while it is selected and Herdr is the app in front. Then auto-fix waits,
        // so a round does not land in the middle of your message, but at most OFFER_WAIT_MS.
        this.offerSince ??= {};
        const looking = space.active && id !== now && Boolean(window()?.active);
        if (!looking) delete this.offerSince[id];
        if (map("pr.autoFixStatus")[id]?.state === "needs_you" || config.paused) continue;
        const row = this.info(space, ps);
        if (!row.g) {
          setFixWhy(id, "waiting", "This session is not in a git repository.");
          continue;
        }
        const state = await autoFixState(row.g.top, row.g.on).catch(() => null);
        if (!state) {
          setFixWhy(id, "waiting", "Could not read the pull request from GitHub.");
          continue;
        }
        if (state.state === "NONE") {
          setFixWhy(id, "waiting", "Waiting for a pull request. Auto-fix starts when one opens.");
          continue;
        }
        if (state.state !== "OPEN") {
          setFixWhy(id, "watching", `The pull request is ${state.state.toLowerCase()}.`);
          continue;
        }
        const handled = new Set(config.handled ?? []);
        const dislikes = (state.disliked ?? []).filter((x) => !handled.has(x.key));
        if (dislikes.length) {
          for (const x of dislikes) handled.add(x.key);
          setShared("pr.autoFix", {
            ...map("pr.autoFix"),
            [id]: { ...map("pr.autoFix")[id], handled: [...handled].slice(-500) },
          });
          const who = [...new Set(dislikes.map((x) => `@${x.by}`))].join(", ");
          notify({
            title: `👎 on an automated reply: ${row.name}`,
            body: `${who} disliked ${dislikes.length === 1 ? "a reply" : `${dislikes.length} replies`} from the agent. ${dislikes[0].url}`,
            level: "warning",
            action: { name: "space.select", args: { id } },
          });
          wakeForYou(id);
        }
        const conflict = state.conflict && !handled.has(`conflict:${state.headRefOid}`);
        const checks = state.failing.filter((x) => !handled.has(x.key));
        const threads = state.threads.filter((x) => !handled.has(x.key));
        const rounds = (config.rounds ?? 0) + (threads.length ? 1 : 0);
        const base = { ...config, handled: [...handled].slice(-500), number: state.number };
        delete base.kick;
        if (threads.length && rounds > AUTOFIX_ROUNDS) {
          setShared("pr.autoFix", {
            ...map("pr.autoFix"),
            [id]: { ...base, paused: `${AUTOFIX_ROUNDS} rounds on review comments` },
          });
          autoNotify({
            title: `Auto-fix paused: ${row.name}`,
            body: `It handled review comments ${AUTOFIX_ROUNDS} times. Look at the PR, then turn auto-fix off and on to continue.`,
            level: "warning",
          });
          continue;
        }
        if (!conflict && !checks.length && !threads.length) {
          this.setAutoFixOffer(id, null);
          if (config.number !== state.number) setShared("pr.autoFix", { ...map("pr.autoFix"), [id]: base });
          await this.markReady(row, state);
          // Each failing check and thread goes to the agent once per commit. Say so when that is why nothing runs.
          const tried = state.failing.length || state.threads.length || state.conflict;
          setFixWhy(
            id,
            "watching",
            tried
              ? "It already sent this commit's failures and comments. It tries again after a new push or comment, or with Run now."
              : state.pending
                ? "Nothing failing yet. Checks are still running."
                : "Nothing to fix.",
          );
          continue;
        }
        const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
        const summary = [
          conflict ? "conflicts" : "",
          checks.length ? count(checks.length, "failing check", "failing checks") : "",
          threads.length ? count(threads.length, "comment", "comments") : "",
        ]
          .filter(Boolean)
          .join(", ");
        if (looking) this.offerSince[id] ??= Date.now();
        if (looking && Date.now() - this.offerSince[id] < OFFER_WAIT_MS) {
          this.setAutoFixOffer(id, { summary, head: state.headRefOid });
          const left = Math.max(1, Math.ceil((this.offerSince[id] + OFFER_WAIT_MS - Date.now()) / 60000));
          setFixWhy(
            id,
            "waiting",
            `You are in this session, so it waits up to ${left} min to fix ${summary}. Run now starts it.`,
          );
          continue;
        }
        delete this.offerSince[id];
        this.setAutoFixOffer(id, null);
        if (conflict) handled.add(`conflict:${state.headRefOid}`);
        for (const x of checks) handled.add(x.key);
        for (const x of threads) handled.add(x.key);
        const kinds = [conflict ? "conflicts" : "", checks.length ? "CI" : "", threads.length ? "comments" : ""].filter(
          Boolean,
        );
        setShared("pr.autoFix", {
          ...map("pr.autoFix"),
          [id]: { ...base, handled: [...handled].slice(-500), rounds, round: { kinds, at: Date.now() } },
        });
        const status = { ...map("pr.autoFixStatus") };
        delete status[id];
        setShared("pr.autoFixStatus", status);
        this.sendToClaude(space, autoFixPrompt(state, { conflict, checks, threads }));
        setFixWhy(id, "fixing", `Fixing ${summary}${threads.length ? `, round ${rounds} of ${AUTOFIX_ROUNDS}` : ""}.`);
        addFixRound(id, summary);
      }
      setShared("pr.autoFixPassAt", Date.now());
      this.fixing = false;
      const next = this.fixNow;
      this.fixNow = null;
      if (next) this.runAutoFix(cx, next);
      cx.notify();
    });
  }

  autoFixMarker(s, t) {
    const config = map("pr.autoFix")[s.id];
    if (!config) return null;
    const status = map("pr.autoFixStatus")[s.id];
    if (config.paused || status?.state === "needs_you")
      return {
        color: t.blocked,
        tip: config.paused
          ? `Auto-fix paused: ${config.paused}`
          : `Auto-fix needs you: ${status.reason || "the agent asked a question"}`,
      };
    const fresh = config.round && Date.now() - config.round.at < 3 * 60 * 60000;
    if (fresh && (s.status === "working" || Date.now() - config.round.at < 15000) && !status)
      return { color: t.working, tip: `Auto-fix is fixing ${config.round.kinds.join(", ")}` };

    return {
      color: t.dim,
      tip: status?.reason
        ? `Auto-fix is on. Last round: ${status.reason}`
        : "Auto-fix is on: the agent gets failing CI, conflicts and review comments when this session is idle. When all of it is fixed, Herdr marks the draft ready for review.",
    };
  }

  // Checks a worktree before Remove, so the confirm dialog says what goes with it.
  async askRemove(e) {
    const run2 = (args) =>
      exec("git", ["-C", e.top, ...args])
        .then((r) => (r.code === 0 ? r.stdout.trim() : ""))
        .catch(() => "");
    const dirty = await run2(["status", "--porcelain"]);
    const unpushed = await run2(["log", "--oneline", "HEAD", "--not", "--remotes"]);
    const agent = agentOf(e.id);
    const claude = map("sessions.claude")[e.id] ?? (await conversationFor(agent.id, e.top).catch(() => null));
    setShared("sessions.removeAsk", { entry: e, claude, agent: agent.id, at: Date.now() });
    // What would be lost goes on its own line, so it stands out.
    const lose = dirty
      ? "\n\nIt has uncommitted changes. They are deleted too."
      : unpushed
        ? "\n\nIts commits that aren't on GitHub stay on the branch."
        : "";
    confirmRemove(
      "Remove session?",
      `Herdr closes “${e.name}” and deletes its worktree and conversation.${lose}`,
      "sessions.remove-confirmed",
      {},
    );
  }

  // Clean up in Settled: checks every settled worktree for uncommitted changes, then asks. With none, a plain
  // confirm. With some, a dialog names them and offers to clean up all, or only the ones without changes.
  async askCleanUp() {
    const due = allSettled();
    // All worktrees at once, not one after another.
    const states = await Promise.all(
      due.map((e) => (e.cwd ? exec("git", ["-C", e.cwd, "status", "--porcelain"]).catch(() => null) : null)),
    );
    const dirty = due.filter((_e, i) => states[i]?.code === 0 && states[i].stdout.trim());
    const n = due.length;
    if (!dirty.length) {
      setShared("sessions.removing", { all: true, force: true });

      return confirmRemove(
        `Remove ${n} settled ${n === 1 ? "session" : "sessions"}?`,
        `Herdr deletes ${n === 1 ? "its worktree and conversation" : "their worktrees and conversations"} now. The branches stay, unless merged.`,
        "sessions.forget-settled",
      );
    }
    // Sized to its text: about 60 characters a line at 480px, as in the confirm dialog.
    const names = dirty.slice(0, 3).reduce((len, e) => len + e.name.length + 4, 0);
    openOverlay({
      mod: "sessions",
      kind: "dialog",
      width: 480,
      height: 150 + 20 * Math.max(2, Math.ceil((70 + names) / 60)),
      props: { cleanUp: { total: n, dirty: dirty.map((e) => ({ key: e.key, name: e.name })) } },
    });
  }

  renderCleanUp() {
    const t = theme();
    const { total, dirty } = props().cleanUp;
    const close = () => closeOverlay(props().overlay);
    const clean = total - dirty.length;
    const go = (job) => {
      setShared("sessions.removing", job);
      run("sessions.forget-settled");
      close();
    };
    const button = (id, label, primary, onClick) =>
      div()
        .id(id)
        .px(14)
        .py(6)
        .rounded(8)
        .text_size(12.5)
        .cursor_pointer()
        .when(primary, (el) =>
          el
            .bg(t.solid)
            .text_color(t.solid_foreground)
            .hover((st) => st.opacity(0.88)),
        )
        .when(!primary, (el) =>
          el
            .border_1()
            .border_color(t.input)
            .text_color(t.foreground)
            .hover((st) => st.bg(t.hover)),
        )
        .on_click(onClick)
        .child(label);
    const names =
      dirty
        .slice(0, 3)
        .map((d) => `“${d.name}”`)
        .join(", ") + (dirty.length > 3 ? ` and ${dirty.length - 3} more` : "");

    return v_flex()
      .id("clean-up")
      .size_full()
      .p(22)
      .gap(10)
      .bg(t.popover)
      .text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          close();
          cx.stop_propagation();
        }
      })
      .child(
        div()
          .text_size(16)
          .font_semibold()
          .child(`Remove ${total} settled ${total === 1 ? "session" : "sessions"}?`),
      )
      .child(
        div()
          .text_size(12.5)
          .text_color(t.muted)
          .child(
            `${dirty.length === 1 ? "One has" : `${dirty.length} have`} uncommitted changes: ${names}. Removing ${dirty.length === 1 ? "it" : "them"} deletes those changes.`,
          ),
      )
      .child(div().flex_1())
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(button("clean-cancel", "Cancel", false, close))
          .child(div().flex_1())
          .when(clean > 0, (el) =>
            el.child(
              button("clean-some", `Only the ${clean} without changes`, false, () =>
                go({ skip: dirty.map((d) => d.key), force: true }),
              ),
            ),
          )
          .child(button("clean-all", "Remove all", true, () => go({ all: true, force: true }))),
      );
  }

  sendToClaude(space, text) {
    const ps = panes();
    const agent = agentOf(space.id);
    const message = forAgent(agent, text);
    const claude = claudePane(space, ps);
    if (claude) {
      hc(["send", claude.terminal, message]);

      return;
    }
    const id = map("sessions.claude")[space.id];
    run("tab.new", { space: space.id, folder: place(space, ps), argv: agent.resume(id), task: message });
  }

  // Wakes an "Until you need me" snooze when a person asks for changes or writes a PR comment, when the
  // PR closes, when a person approves and nothing will merge it, or, without auto-fix, when a person leaves a review. Bots, your own comments and
  // review threads that auto-fix handles do not wake it. Auto-fix needs_you and queue drops that auto-fix
  // cannot fix wake every snooze through wakeForYou.
  checkNeeded(cx) {
    const ids = Object.keys(map("focus.untilNeeded"));
    if (!ids.length || this.checkingNeeded) return;
    this.checkingNeeded = true;
    cx.spawn(async (cx) => {
      try {
        const ps = panes();
        for (const id of ids) {
          const space = spaces().find((sp) => sp.id === id);
          const row = space ? this.info(space, ps) : null;
          const [, owner, name, number] = row?.pr?.url?.match(PR_LINK) ?? [];
          if (!number) continue;
          const query = `query { viewer { login } repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${number}) {
            state autoMergeRequest { enabledAt } reviews(last: 100) { nodes { state author { __typename login } } } comments(last: 100) { nodes { author { __typename login } } } } } }`;
          const r = await exec("gh", ["api", "graphql", "-f", `query=${query}`], {
            cwd: row.g?.top,
            on: row.g?.on,
          }).catch(() => null);
          if (r?.code !== 0) continue;
          const data = JSON.parse(r.stdout).data;
          const pr = data?.repository?.pullRequest;
          if (!pr) continue;
          const me = data.viewer?.login;
          const person = (a) => a && a.__typename !== "Bot" && a.login !== me;
          const reviews = (pr.reviews?.nodes ?? []).filter((v) => person(v.author));
          const counts = {
            changes: reviews.filter((v) => v.state === "CHANGES_REQUESTED").length,
            approvals: reviews.filter((v) => v.state === "APPROVED").length,
            reviews: reviews.filter((v) => v.state === "COMMENTED").length,
            comments: (pr.comments?.nodes ?? []).filter((c) => person(c.author)).length,
          };
          const entry = map("focus.untilNeeded")[id];
          if (!entry) continue;
          if (!entry.baseline) {
            setShared("focus.untilNeeded", { ...map("focus.untilNeeded"), [id]: { ...entry, baseline: counts } });
            continue;
          }
          const more = (key) => counts[key] > (entry.baseline[key] ?? 0);
          const reason =
            pr.state === "CLOSED"
              ? "closed"
              : more("changes")
                ? "changes requested"
                : more("comments")
                  ? "new comment"
                  : more("approvals") && !mergeWaiting(id) && !pr.autoMergeRequest
                    ? "approved"
                    : more("reviews") && !map("pr.autoFix")[id]
                      ? "new review"
                      : null;
          if (!reason) continue;
          snooze(id, null);
          if (shared("focus.on") && !space?.active) playSound("blocked");
          autoNotify({
            title: `${row.name}: ${reason}`,
            body: "Back in focus.",
            level: "info",
            action: { name: "space.select", args: { id } },
          });
        }
      } finally {
        this.checkingNeeded = false;
        cx.notify();
      }
    });
  }

  checkReviews(cx) {
    const waiting = map("focus.untilReview");
    const ids = Object.keys(waiting);
    if (!ids.length || this.checkingReviews) return;
    this.checkingReviews = true;
    cx.spawn(async (cx) => {
      const ps = panes();
      for (const id of ids) {
        const space = spaces().find((sp) => sp.id === id);
        const row = space ? this.info(space, ps) : null;
        if (!row?.g) continue;
        const r = await exec("gh", ["pr", "view", "--json", "state,reviewDecision,reviews,comments"], {
          cwd: row.g.top,
          on: row.g.on,
        }).catch(() => null);
        if (r?.code !== 0) continue;
        const pr = JSON.parse(r.stdout);
        const count = (pr.reviews?.length ?? 0) + (pr.comments?.length ?? 0);
        const entry = map("focus.untilReview")[id];
        if (!entry) continue;
        const reason =
          pr.reviewDecision === "APPROVED"
            ? "approved"
            : pr.state !== "OPEN"
              ? pr.state.toLowerCase()
              : entry.baseline !== null && count > entry.baseline
                ? "new review or comment"
                : null;
        if (!reason) {
          if (entry.baseline === null)
            setShared("focus.untilReview", { ...map("focus.untilReview"), [id]: { ...entry, baseline: count } });
          continue;
        }
        snooze(id, null);
        autoNotify({
          title: `${row.name}: ${reason}`,
          body: "Back in focus.",
          level: "info",
          action: { name: "space.select", args: { id } },
        });
      }
      this.checkingReviews = false;
      cx.notify();
    });
  }

  autoSettle(cx) {
    if (machines().some((m) => m.layout !== "ready")) return;
    this.settling ??= new Set();
    const off = map("sessions.noAutoSettle");
    const seen = map("sessions.prOpenSeen");
    const ps = panes();
    for (const s of spaces()) {
      const row = this.info(s, ps);
      if (row.pr?.state === "OPEN" && seen[s.id] !== row.pr.number)
        setShared("sessions.prOpenSeen", { ...map("sessions.prOpenSeen"), [s.id]: row.pr.number });
      if (
        !conf().autoSettle ||
        off[s.id] ||
        this.settling.has(s.id) ||
        s.status === "working" ||
        s.status === "blocked"
      )
        continue;
      if (!["MERGED", "CLOSED"].includes(row.pr?.state) || seen[s.id] !== row.pr.number) continue;
      this.settling.add(s.id);
      const entry = this.entry(row);
      cx.spawn(async () => settleSession(entry));
    }
  }

  // Claude in the config folder, on its current branch. It reuses a session already open there.
  async openDev() {
    const folder = await configFolder();
    const there = spaces().filter((space) => space.folder === folder && !isSideSpace(space));
    const existing = there.find((space) => space.id === shared("sessions.dev")) ?? there[0];
    if (this.activeView() !== "work") this.showView("work");
    run("layout.select", { stack: "sidebar-lists", child: "sessions" });
    if (existing) {
      run("space.select", { id: existing.id });
      this.openNewClaude(existing);

      return;
    }
    setShared("sessions.pending", [
      ...(shared("sessions.pending") ?? []),
      { name: "Herdr config", dev: true, at: Date.now() },
    ]);
    run("space.new", { name: "Herdr config", folder, argv: [AGENTS[newSessionAgent()].bin] });
  }

  openNewClaude(s) {
    const ps = panes();
    const open = claudePane(s, ps);
    if (open) {
      run("tab.select", { id: open.tab });
      run("pane.focus", { pane: open.pane });

      return;
    }
    const { [s.id]: _, ...pins } = map("sessions.claude");
    setShared("sessions.claude", pins);
    run("tab.new", { space: s.id, folder: place(s, ps), argv: agentOf(s.id).resume(null) });
  }

  async resumeAfterBoot() {
    if (!(await firstStartSinceBoot("sessions.bootResumed"))) return;
    const ps = panes();
    for (const s of spaces().filter((sp) => !isSideSpace(sp))) {
      if (claudePane(s, ps)) continue;
      const shell = s.tabs
        .map((tab) => ps.filter((p) => p.tab === tab.id))
        .find((own) => own.length === 1 && own[0].terminal && own[0].program?.key === "shell")?.[0];
      if (!shell) continue;
      const agent = agentOf(s.id);
      const id = map("sessions.claude")[s.id] ?? (await conversationFor(agent.id, shell.cwd ?? place(s, ps)));
      if (!id) continue;
      setShared("sessions.claude", { ...map("sessions.claude"), [s.id]: id });
      hc(["send", shell.terminal, agent.resume(id).join(" ")]);
    }
  }

  openClaude(s, cx) {
    const ps = panes();
    const existing = claudePane(s, ps);
    if (existing) {
      run("tab.select", { id: existing.tab });
      run("pane.focus", { pane: existing.pane });

      return;
    }
    const cwd = place(s, ps);
    if (!this.git[this.where(s, ps)] && !map("sessions.claude")[s.id]) return;
    cx.spawn(async () => {
      const agent = agentOf(s.id);
      const id = map("sessions.claude")[s.id] ?? (await conversationFor(agent.id, cwd));
      const here = this.git[JSON.stringify([s.machine ?? null, cwd])];
      const argv = agent.resume(id, here && !here.linked ? mainCheckoutNote(base(here.root)) : null);
      if (id) setShared("sessions.claude", { ...map("sessions.claude"), [s.id]: id });
      run("tab.new", { space: s.id, folder: cwd, argv });
    });
  }

  hovering(key) {
    return (hovered, cx) => {
      const next = hovered ? key : this.hover === key ? null : this.hover;
      if (next !== this.hover) {
        this.hover = next;
        cx.notify();
      }
    };
  }

  reveal(key) {
    return (el) => (this.hover !== key ? el.invisible() : el);
  }

  openComposer(preferred = null, preferredSection = null) {
    const ps = panes();
    const all = spaces()
      .filter((space) => !isSideSpace(space))
      .map((space) => this.info(space, ps));
    const folders = [...new Set([...all.map((r) => r.folderKey), ...(shared("sessions.folders") ?? [])])]
      .filter((key) => JSON.parse(key)[1] !== home())
      .sort((a, b) => byName(base(JSON.parse(a)[1]), base(JSON.parse(b)[1])));
    const active = all.find((r) => r.s.active);
    const folder =
      preferred && folders.includes(preferred)
        ? preferred
        : active && folders.includes(active.folderKey)
          ? active.folderKey
          : (folders[0] ?? null);
    const section =
      preferredSection ??
      (!preferred && active && active.folderKey === folder ? (map("sessions.membership")[active.s.id] ?? null) : null);
    const text = shared("sessions.composerText") ?? "";
    if (text) setShared("sessions.composerText", null);
    openOverlay({
      mod: "sessions",
      kind: "dialog",
      width: 720,
      height: 640,
      props: { composer: { folders, folder, section, text } },
    });
  }

  // A session started outside Firehouse, or before agents, has no entry in sessions.agent. Its agent is the one its
  // pane runs, once Herdr reports it.
  learnAgents(sp) {
    const known = map("sessions.agent");
    const ps = panes();
    for (const s of sp) {
      if (known[s.id]) continue;
      const pane = claudePane(s, ps);
      const agent = pane && Object.values(AGENTS).find((a) => a.isPane(pane));
      if (agent && agent.id !== "claude") setAgentOf(s.id, agent.id);
    }
  }

  adoptCreated(sp) {
    const pending = shared("sessions.pending") ?? [];
    if (!pending.length) return;
    const taken = new Set([...Object.keys(map("sessions.membership")), ...this.known]);
    const left = pending.filter((p) => {
      if (Date.now() - p.at > 120000) return false;
      const space = sp.find((s) => s.named && s.name === p.name && !taken.has(s.id));
      if (!space) return true;
      if (p.section) moveTo(space.id, p.section);
      if (p.dev) setShared("sessions.dev", space.id);
      if (p.focus) star(space.id, true);
      if (p.claude) setShared("sessions.claude", { ...map("sessions.claude"), [space.id]: p.claude });
      if (p.agent) setAgentOf(space.id, p.agent);
      if (p.where)
        setShared("sessions.whereFile", {
          ...map("sessions.whereFile"),
          [space.id]: { file: p.where, machine: space.machine ?? null, at: Date.now() },
        });

      return false;
    });
    if (left.length !== pending.length) setShared("sessions.pending", left);
  }

  prune(sp) {
    this.adoptCreated(sp);
    this.learnAgents(sp);
    if (machines().some((m) => m.layout !== "ready")) return;
    const ids = new Set(sp.map((s) => s.id));
    for (const key of [
      "focus.starred",
      "focus.snoozed",
      "focus.untilReview",
      "focus.untilQueue",
      "focus.untilNeeded",
      "focus.pinned",
      "sessions.membership",
      "sessions.repoOf",
      "sessions.whereFile",
      "sessions.noAutoSettle",
      "sessions.prOpenSeen",
      "pr.autoFix",
      "pr.autoFixStatus",
      "pr.autoFixOffer",
      "pr.autoFixWhy",
      "pr.autoFixRounds",
      "pr.mergeWhenReady",
      "pr.readyFor",
    ]) {
      const value = map(key);
      const kept = Object.fromEntries(Object.entries(value).filter(([id]) => ids.has(id)));
      if (Object.keys(kept).length !== Object.keys(value).length) setShared(key, kept);
    }
    const fresh = sp.filter((s) => !this.known.has(s.id));
    for (const s of fresh) {
      this.known.add(s.id);
      if (shared("focus.on")) star(s.id, true);
    }
  }

  toggleFolder(key, cx) {
    if (this.collapsed.has(key)) this.collapsed.delete(key);
    else this.collapsed.add(key);
    localStorage.setItem("folders.collapsed", JSON.stringify([...this.collapsed]));
    cx.notify();
  }

  sections(folderKey) {
    return (shared("sessions.sections") ?? [])
      .filter((section) => section.folder === folderKey)
      .sort((a, b) => byName(a.name, b.name));
  }

  updateSection(id, change) {
    const all = shared("sessions.sections") ?? [];
    setShared(
      "sessions.sections",
      change === null ? all.filter((s) => s.id !== id) : all.map((s) => (s.id === id ? { ...s, ...change } : s)),
    );
    if (change === null)
      setShared(
        "sessions.membership",
        Object.fromEntries(Object.entries(map("sessions.membership")).filter(([, section]) => section !== id)),
      );
  }

  startEditing(editing, value, cx) {
    this.editing = editing;
    this.input = InputState.new({ value });
    if (value) this.input.set_selected_range({ start: 0, end: value.length });
    this.input.on("submit", (_e, cx) => this.finishEditing(true, cx));
    this.input.on("blur", (_e, cx) => this.finishEditing(false, cx));
    this.input.focus();
    cx.timer.after(50, () => this.input?.focus());
    cx.notify();
  }

  finishEditing(save, cx) {
    const editing = this.editing;
    if (!editing) return;
    const name = this.input?.value().trim() ?? "";
    this.editing = null;
    this.input = null;
    if (save && name) {
      if (editing.kind === "new")
        setShared("sessions.sections", [
          ...(shared("sessions.sections") ?? []),
          { id: newId(), name, folder: editing.folder, collapsed: false },
        ]);
      else this.updateSection(editing.id, { name });
    }
    cx.notify();
  }

  editor(t) {
    return div()
      .id("section-editor")
      .ml(14)
      .px(6)
      .py(3)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          this.editing = null;
          this.input = null;
          cx.stop_propagation();
          cx.notify();
        }
      })
      .child(
        Input.new(this.input)
          .h(26)
          .px(8)
          .rounded(6)
          .border_1()
          .border_color(t.accent)
          .bg(t.background)
          .text_size(12)
          .text_color(t.foreground),
      );
  }

  entry(row) {
    return {
      id: row.s.id,
      name: row.name,
      folderKey: row.folderKey,
      cwd: place(row.s, panes()),
      branch: row.g?.branch ?? null,
      pr: row.pr,
      root: row.g?.root ?? null,
      top: row.g?.top ?? null,
      machine: row.s.machine ?? null,
    };
  }

  openMenu(row) {
    openOverlay({
      mod: "sessions",
      kind: "popup",
      width: 240,
      height: 500,
      props: { menu: { id: row.s.id, folderKey: row.folderKey, url: row.pr?.url ?? null, entry: this.entry(row) } },
    });
  }

  dropOn(sectionId, folderKey, cx) {
    const from = this.pressed;
    this.pressed = null;
    this.over = null;
    if (from && from.folderKey === folderKey) moveTo(from.id, sectionId);
    cx.notify();
  }

  dot(status, t) {
    const color =
      status === "working" ? t.working : status === "blocked" ? t.blocked : status === "done" ? t.done : t.idle;

    return div()
      .size(7)
      .flex_none()
      .rounded(4)
      .bg(color)
      .when(status === "working", (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 }))
      .when(!status || status === "idle", (el) => el.opacity(0.6));
  }

  row(row, t, indent = false) {
    const { s, pr, g } = row;
    this.visibleOrder?.push(s.id);
    const starred = Boolean(map("focus.starred")[s.id]);
    const snoozedUntil = snoozed(s.id) ? snoozeLabel(s.id) : null;
    const state = prState(pr);
    const reviewStatus = review(pr, t);
    const meta = pr
      ? h_flex()
          .gap(5)
          .items_center()
          .child(div().flex_none().child(`#${pr.number}`))
          .when(Boolean(reviewStatus), (el) =>
            el.child(div().flex_none().text_color(reviewStatus[1]).child(reviewStatus[0])),
          )
          .when(state === "merged" || state === "closed" || state === "draft", (el) =>
            el.child(div().flex_none().child({ merged: "Merged", closed: "Closed", draft: "Draft" }[state])),
          )
          .child(
            div()
              .flex_none()
              .child(`· ${age(pr.createdAt)}`),
          )
          .map((el) => {
            const markers = this.autoMarkers(s, pr, t);

            return markers
              ? el.child(h_flex().flex_none().gap(4).items_center().child(div().child("·")).child(markers))
              : el;
          })
      : div()
          .truncate()
          .child(
            g?.branch && row.name !== g.branch && !DEFAULT_BRANCHES.has(g.branch)
              ? g.branch
              : g
                ? g.linked
                  ? base(g.top)
                  : (g.branch ?? "")
                : "",
          );
    const dragging = this.pressed?.id === s.id;

    return h_flex()
      .id(`session-${s.id}`)
      .relative()
      .when(indent, (el) => el.ml(14))
      .gap(10)
      .px(8)
      .py(6)
      .flex_none()
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .when(s.active, (el) => el.bg(t.selected))
      .when(!s.active, (el) => el.hover((st) => st.bg(t.hover)))
      .when(dragging, (el) => el.opacity(0.5))
      .on_mouse_down("left", () => {
        this.pressed = { id: s.id, folderKey: row.folderKey };
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.pressed?.id === s.id) {
          if (this.activeView() !== "work") this.showView("work");
          run("space.select", { id: s.id });
          this.openClaude(s, cx);
        }
        this.pressed = null;
        this.over = null;
        cx.notify();
      })
      .on_mouse_down("right", () => this.openMenu(row))
      .on_hover(this.hovering(`row-${s.id}`))
      .child(this.dot(s.status, t))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .child(
            h_flex()
              .gap(5)
              .items_center()
              .min_w(0)
              .when(Boolean(state), (el) =>
                el.child(
                  svg(ICON(`pr-${state}`))
                    .size(13)
                    .flex_none()
                    .text_color(
                      state === "open" ? t.done : state === "merged" ? t.ansi5 : state === "closed" ? t.ansi1 : t.dim,
                    ),
                ),
              )
              .child(
                div()
                  .min_w(0)
                  .truncate()
                  .text_size(13)
                  .text_color(state === "merged" || state === "closed" ? t.muted : t.foreground)
                  .child(row.name),
              )
              .when(Boolean(snoozedUntil), (el) =>
                el.child(div().flex_none().text_size(11).text_color(t.dim).child(`💤 ${snoozedUntil}`)),
              )
              .when(pinned(s.id) && Boolean(shared("focus.on")), (el) =>
                el.child(svg("mods/workspace-chrome/pin.svg").size(10).flex_none().text_color(t.dim)),
              ),
          )
          .when(Boolean(pr || g), (el) =>
            el.child(h_flex().mt(1).min_w(0).text_size(11).text_color(t.dim).child(meta)),
          ),
      )
      .child(
        div()
          .id(`settle-${s.id}`)
          .flex_none()
          .p(3)
          .rounded(4)
          .text_color(t.dim)
          .map(this.reveal(`row-${s.id}`))
          .tooltip(
            "Settle: done for now. It moves to Settled, and Restore brings the agent back on the same conversation",
          )
          .hover((st) => st.bg(t.raised).text_color(t.done))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            cx.spawn(async () => settleSession(this.entry(row)));
          })
          .child(svg(ICON("check")).size(13)),
      )
      .when(!shared("focus.on"), (el) =>
        el.child(
          div()
            .id(`star-${s.id}`)
            .flex_none()
            .p(3)
            .rounded(4)
            .text_color(starred ? t.accent : t.dim)
            .when(!starred, this.reveal(`row-${s.id}`))
            .tooltip(starred ? "Remove from focus mode" : "Add to focus mode: it shows only these sessions")
            .hover((st) => st.bg(t.raised).text_color(starred ? t.accent : t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              star(s.id, !starred);
              cx.notify();
            })
            .child(svg(ICON("focus")).size(13)),
        ),
      );
  }

  sectionHeader(section, rows, folderKey, t) {
    const needsYou = rows.filter((r) => r.s.status === "blocked" || r.s.status === "done").length;
    const target = this.pressed && this.pressed.folderKey === folderKey && this.over === section.id;
    if (this.editing?.kind === "rename" && this.editing.id === section.id) return this.editor(t);

    return h_flex()
      .id(`section-${section.id}`)
      .mt(8)
      .ml(14)
      .px(6)
      .py(3)
      .gap(5)
      .items_center()
      .rounded(6)
      .text_size(11)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .when(target, (el) => el.border_1().border_color(t.accent))
      .on_mouse_move((_e, cx) => {
        if (this.pressed && this.over !== section.id) {
          this.over = section.id;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.pressed) this.dropOn(section.id, folderKey, cx);
      })
      .on_click(() => this.updateSection(section.id, { collapsed: !section.collapsed }))
      .on_hover(this.hovering(`section-${section.id}`))
      .child(
        svg("mods/workspace-chrome/layers.svg")
          .size(11)
          .flex_none()
          .text_color(t.dim)
          .when(section.collapsed, (el) => el.opacity(0.5)),
      )
      .child(div().flex_1().min_w(0).truncate().font_medium().child(section.name.toUpperCase()))
      .when(!shared("focus.on") || Boolean(section.collapsed && needsYou), (el) =>
        el.child(
          div()
            .flex_none()
            .text_color(section.collapsed && needsYou ? t.done : t.dim)
            .child(section.collapsed && needsYou ? `${needsYou} ●` : String(rows.length)),
        ),
      )
      .child(
        div()
          .id(`section-new-${section.id}`)
          .flex_none()
          .p(2)
          .rounded(4)
          .text_color(t.dim)
          .hover((st) => st.bg(t.raised).text_color(t.foreground))
          .tooltip("New session in this section")
          .map(this.reveal(`section-${section.id}`))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.openComposer(folderKey, section.id);
          })
          .child(svg(ICON("plus")).size(11)),
      )
      .when(!shared("focus.on"), (el) =>
        el
          .child(
            div()
              .id(`section-rename-${section.id}`)
              .map(this.reveal(`section-${section.id}`))
              .flex_none()
              .p(2)
              .rounded(4)
              .hover((st) => st.bg(t.raised).text_color(t.foreground))
              .tooltip("Rename section")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.startEditing({ kind: "rename", id: section.id }, section.name, cx);
              })
              .child(svg("mods/workspace-chrome/square-pen.svg").size(11)),
          )
          .child(
            div()
              .id(`section-delete-${section.id}`)
              .map(this.reveal(`section-${section.id}`))
              .flex_none()
              .p(2)
              .rounded(4)
              .hover((st) => st.bg(t.raised).text_color(t.foreground))
              .tooltip("Delete section: its sessions move to the folder")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.updateSection(section.id, null);
                cx.notify();
              })
              .child(svg("mods/workspace-chrome/x.svg").size(11)),
          ),
      );
  }

  folder(folderKey, rows, t) {
    const [on, path] = JSON.parse(folderKey);
    const collapsed = this.collapsed.has(folderKey);
    const focus = Boolean(shared("focus.on"));
    const sections = this.sections(folderKey);
    const sectionIds = new Set(sections.map((s) => s.id));
    const membership = map("sessions.membership");
    const loose = rows.filter((r) => !sectionIds.has(membership[r.s.id]));
    const needsYou = rows.filter((r) => r.s.status === "blocked" || r.s.status === "done").length;
    const target = this.pressed && this.pressed.folderKey === folderKey && this.over === folderKey;
    const head = h_flex()
      .id(`folder-${folderKey}`)
      .mt(10)
      .px(6)
      .py(4)
      .gap(6)
      .items_center()
      .rounded(6)
      .text_size(13)
      .font_semibold()
      .text_color(t.foreground)
      .cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .when(target, (el) => el.border_1().border_color(t.accent))
      .on_mouse_move((_e, cx) => {
        if (this.pressed && this.over !== folderKey) {
          this.over = folderKey;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.pressed) this.dropOn(null, folderKey, cx);
      })
      .on_click((_e, cx) => this.toggleFolder(folderKey, cx))
      .on_hover(this.hovering(`folder-${folderKey}`))
      .child(
        svg(ICON(collapsed ? "chevron-right" : "chevron-down"))
          .size(12)
          .flex_none()
          .text_color(t.dim),
      )
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .child(path === home() ? "~" : base(path))
          .when(Boolean(on), (el) => el.child(div().text_color(t.dim).font_normal().child(` · ${on}`))),
      )
      .when(
        Boolean(
          this.mains?.[folderKey]?.branch &&
          this.mains[folderKey].def &&
          this.mains[folderKey].branch !== this.mains[folderKey].def,
        ),
        (el) => {
          const main = this.mains[folderKey];

          return el.child(
            h_flex()
              .id(`folder-branch-${folderKey}`)
              .flex_none()
              .max_w(150)
              .gap(4)
              .px(6)
              .py(1)
              .rounded(5)
              .bg(t.raised)
              .text_size(11)
              .font_normal()
              .text_color(t.blocked)
              .tooltip(
                main.dirty
                  ? `The main checkout is on ${main.branch}, with uncommitted changes. Commit or stash them, then switch to ${main.def}.`
                  : `The main checkout is on ${main.branch}. Click to switch it to ${main.def} and update it.`,
              )
              .when(!main.dirty, (el) =>
                el
                  .cursor_pointer()
                  .hover((st) => st.text_color(t.foreground))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.switchToDefault(folderKey, cx);
                  }),
              )
              .child(div().min_w(0).truncate().child(`on ${main.branch}`))
              .when(!main.dirty, (el) => el.child(div().flex_none().text_color(t.accent).child(`→ ${main.def}`))),
          );
        },
      )
      .when(collapsed && needsYou > 0, (el) =>
        el.child(div().flex_none().text_size(11).text_color(t.done).child(`${needsYou} ●`)),
      )
      .when(!focus, (el) =>
        el.child(
          div()
            .id(`folder-section-${folderKey}`)
            .map(this.reveal(`folder-${folderKey}`))
            .flex_none()
            .p(3)
            .rounded(4)
            .text_color(t.dim)
            .hover((st) => st.bg(t.raised).text_color(t.foreground))
            .tooltip("New section")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              if (collapsed) this.toggleFolder(folderKey, cx);
              this.startEditing({ kind: "new", folder: folderKey }, "", cx);
            })
            .child(svg("mods/workspace-chrome/layers.svg").size(12)),
        ),
      )
      .child(
        div()
          .id(`folder-new-${folderKey}`)
          .flex_none()
          .p(3)
          .rounded(4)
          .text_color(t.dim)
          .map(this.reveal(`folder-${folderKey}`))
          .hover((st) => st.bg(t.raised).text_color(t.foreground))
          .tooltip(path === home() ? "New space here" : withKey("New session in this folder", "sessions.new-session"))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            if (path === home())
              run("space.new", { folder: path, machine: on ?? "", argv: [AGENTS[newSessionAgent()].bin] });
            else this.openComposer(folderKey);
          })
          .child(svg(ICON("plus")).size(12)),
      );
    const removable = rows.length === 0;
    const withRemove =
      path === home()
        ? head
        : head.child(
            div()
              .id(`folder-remove-${folderKey}`)
              .map(this.reveal(`folder-${folderKey}`))
              .flex_none()
              .p(3)
              .rounded(4)
              .text_color(t.dim)
              .hover((st) => st.bg(t.raised).text_color(t.foreground))
              .tooltip("Remove this folder from the sidebar")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                const count = this.folderSessions(folderKey).length;
                setShared("sessions.removing", { folder: folderKey });
                confirmRemove(
                  `Remove ${base(path)}?`,
                  count
                    ? `Herdr closes its ${count === 1 ? "session" : `${count} sessions`} and their terminals, then takes the folder off the sidebar. Worktrees, branches and files stay on disk.`
                    : "Herdr takes the folder off the sidebar. Its files stay on disk.",
                  "sessions.remove-folder",
                );
              })
              .child(svg("mods/workspace-chrome/x.svg").size(12)),
          );
    if (collapsed || removable) return [withRemove];
    const shownSections = sections.filter((section) => !focus || rows.some((r) => membership[r.s.id] === section.id));

    return [
      withRemove,
      ...loose.map((r) => this.row(r, t)),
      ...shownSections.flatMap((section) => {
        const inside = rows.filter((r) => membership[r.s.id] === section.id);

        return [
          this.sectionHeader(section, inside, folderKey, t),
          ...(section.collapsed
            ? []
            : inside.length
              ? inside.map((r) => this.row(r, t, true))
              : [div().pl(40).py(3).text_size(11).text_color(t.dim).child("Drag sessions here")]),
        ];
      }),
      ...(this.editing?.kind === "new" && this.editing.folder === folderKey ? [this.editor(t)] : []),
    ];
  }

  render(_cx) {
    if (props()?.pr) return this.panel.render();
    if (props()?.brand) return this.renderBrand();
    if (props()?.bar)
      return renderBar(this, isSideSpace(spaces().find((s) => s.active) ?? {}) || sidebarList() !== "sessions");
    if (props()?.header) return this.renderHeader();
    if (props()?.composer) return this.renderComposer();
    if (props()?.welcome) return this.renderWelcome();
    if (props()?.whatsNew) return this.renderWhatsNew();
    if (props()?.cleanUp) return this.renderCleanUp();
    if (props()?.menu) return this.renderMenu();
    const t = theme();
    const sp = spaces().filter((s) => !isSideSpace(s));
    const ps = panes();
    this.prune(sp);
    const focus = Boolean(shared("focus.on"));
    const now = Date.now();
    const all = sp.map((s) => this.info(s, ps));
    const shown = all.filter((r) => !hidden(r.s.id, now));
    const snoozedCount = all.filter((r) => map("focus.starred")[r.s.id] && snoozed(r.s.id, now)).length;
    // The Working group folds sessions where Claude works, in the full list and in focus mode. A setting turns it off.
    const workingRows = conf().focusWorking
      ? shown.filter((r) => r.s.status === "working" && !pinned(r.s.id) && !snoozed(r.s.id, now))
      : [];
    // Snoozed sessions are out of the list, focus mode or not, and wait under Snoozed at the end.
    const listed = (focus ? shown : all.filter((r) => !snoozed(r.s.id, now))).filter((r) => !workingRows.includes(r));
    const folders = [
      ...new Set([...listed.map((r) => r.folderKey), ...(focus ? [] : (shared("sessions.folders") ?? []))]),
    ].sort((a, b) => byName(base(JSON.parse(a)[1]), base(JSON.parse(b)[1])));
    const banner = focus
      ? h_flex()
          .mx(8)
          .mb(2)
          .px(10)
          .py(6)
          .flex_none()
          .items_center()
          .rounded(8)
          .bg(t.raised)
          .text_size(12)
          .text_color(t.muted)
          .child(svg(ICON("focus")).size(12).mr(6).text_color(t.accent))
          .child(div().flex_1().child("Focus mode"))
          .child(
            div()
              .id("focus-off")
              .text_color(t.accent)
              .cursor_pointer()
              .hover((st) => st.text_color(t.foreground))
              .on_click((_e, cx) =>
                cx.spawn(async (cx) => {
                  await setFocus(false);
                  cx.notify();
                }),
              )
              .child("Show all"),
          )
      : null;
    const empty =
      focus && listed.length === 0
        ? v_flex()
            .px(16)
            .py(14)
            .gap(6)
            .text_size(12.5)
            .text_color(t.muted)
            .child(
              div().child(
                workingRows.length
                  ? `The agent is working in all ${workingRows.length === 1 ? "of your focus session" : `${workingRows.length} focus sessions`}. They come back here when the agent finishes.`
                  : snoozedCount
                    ? `All ${snoozedCount} focus ${snoozedCount === 1 ? "session is" : "sessions are"} snoozed.`
                    : "Nothing to focus on.",
              ),
            )
            .child(
              div()
                .text_size(11.5)
                .text_color(t.dim)
                .child(
                  "Pick sessions with the fire on their row, or with Focus in the right-click menu. Snoozed sessions come back on their own.",
                ),
            )
        : null;
    const rows = listed;
    this.visibleOrder = [];
    const button = (id, tip, icon, onClick) =>
      div()
        .id(id)
        .p(4)
        .rounded(6)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((st) => st.bg(t.hover).text_color(t.foreground))
        .tooltip(tip)
        .on_click(onClick)
        .child(svg(ICON(icon)).size(13));
    const heading = h_flex()
      .flex_none()
      .px(14)
      .pt(4)
      .pb(8)
      .gap(2)
      .items_center()
      .child(div().flex_1().text_size(12.5).font_medium().text_color(t.foreground).child("Sessions"))
      // Focus mode is a filter on this list: only the sessions you picked.
      .child(
        div()
          .id("focus-filter")
          .p(4)
          .rounded(6)
          .cursor_pointer()
          .text_color(focus ? t.accent : t.dim)
          .when(focus, (el) => el.bg(t.raised))
          .hover((st) => st.bg(t.hover).text_color(focus ? t.accent : t.foreground))
          .tooltip(
            focus
              ? withKey("Show all sessions", "sessions.focus")
              : `${withKey("Focus mode", "sessions.focus")}: only the sessions you picked`,
          )
          .on_click((_e, cx) =>
            cx.spawn(async (cx) => {
              await setFocus(!focus);
              cx.notify();
            }),
          )
          .child(svg(ICON("focus")).size(13)),
      )
      .child(
        div()
          .id("sessions-refresh")
          .p(4)
          .rounded(6)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((st) => st.bg(t.hover).text_color(t.foreground))
          .tooltip(this.manualRefresh ? "Refreshing…" : "Refresh")
          .on_click((_e, cx) => this.refreshNow(cx))
          .child(this.manualRefresh ? svg(ICON("spinner")).size(13).spin(900) : svg(ICON("refresh")).size(13)),
      )
      .child(
        button("folder-add", "Add a folder", "folder-plus", (_e, cx) =>
          cx.spawn(async (cx) => {
            await this.addPickedFolder();
            cx.notify();
          }),
        ),
      )
      .child(
        button("session-new", withKey("New session", "sessions.new-session"), "plus", () =>
          run("sessions.new-session"),
        ),
      );

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .on_mouse_up("left", (_e, cx) => {
        this.pressed = null;
        this.over = null;
        cx.notify();
      })
      .child(heading)
      .when(Boolean(banner), (el) => el.child(banner))
      .when(Boolean(empty), (el) => el.child(empty))
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(14)
          .overflow_y_scrollbar()
          .children(
            folders.flatMap((key) =>
              this.folder(
                key,
                rows.filter((r) => r.folderKey === key),
                t,
              ),
            ),
          )
          .children(this.workingList(workingRows, t))
          .children(this.snoozedList(all, t))
          .children(this.archiveList(t)),
      );
  }

  renderHeader() {
    const t = theme();
    // Sessions, Chats and Reviews are tabs: one of them is always the highlighted one. Focus mode is a filter on Sessions.
    const onList = !this.chatsMode && !this.reviewsMode && this.activeView() === "work";
    const tab = (id, icon, on, tooltip, onClick) =>
      div()
        .id(id)
        .p(5)
        .rounded(6)
        .text_color(on ? t.accent : t.dim)
        .when(on, (el) => el.bg(t.raised))
        .hover((st) => st.bg(t.hover).text_color(on ? t.accent : t.foreground))
        .tooltip(tooltip)
        .on_click((_e, cx) =>
          cx.spawn(async (cx) => {
            await onClick();
            cx.notify();
          }),
        )
        .child(svg(ICON(icon)).size(14));

    return h_flex()
      .w_full()
      .h(34)
      .pl(10)
      .pr(8)
      .flex_none()
      .items_center()
      .gap(4)
      .text_size(12)
      .text_color(t.dim)
      .child(
        tab("sessions-tab", "list", onList, withKey("Sessions", "sessions.list"), async () => {
          this.showView("work");
          run("layout.select", { stack: "sidebar-lists", child: "sessions" });
        }),
      )
      .child(
        div()
          .id("chats-toggle")
          .p(5)
          .rounded(6)
          .text_color(this.chatsMode ? t.accent : t.dim)
          .when(this.chatsMode, (el) => el.bg(t.raised))
          .hover((st) => st.bg(t.hover).text_color(this.chatsMode ? t.accent : t.foreground))
          .tooltip(
            this.chatsMode ? withKey("Back to the sessions", "sessions.chats") : withKey("Chats", "sessions.chats"),
          )
          .on_click((_e, cx) => {
            this.toggleChats();
            cx.notify();
          })
          .child(svg(ICON("chat")).size(14)),
      )
      .child(
        div()
          .id("reviews-toggle")
          .relative()
          .p(5)
          .rounded(6)
          .text_color(this.reviewsMode ? t.accent : t.dim)
          .when(this.reviewsMode, (el) => el.bg(t.raised))
          .hover((st) => st.bg(t.hover).text_color(this.reviewsMode ? t.accent : t.foreground))
          .tooltip(
            this.reviewsMode
              ? withKey("Back to the sessions", "sessions.reviews")
              : `${withKey("Reviews", "sessions.reviews")}${reviewsWaiting() ? `: ${reviewsWaiting()} waiting` : ""}`,
          )
          .on_click((_e, cx) => {
            this.toggleReviews();
            cx.notify();
          })
          .child(svg(ICON("pr-open")).size(14))
          .when(reviewsWaiting() > 0, (el) =>
            el.child(div().absolute().top(1).right(1).size(7).rounded(4).bg(t.accent)),
          ),
      )
      .children(
        extensions()
          .filter((ext) => ext.icon && ext.view && inLayout(ext.view))
          .map((ext) => {
            const open = this.activeView() === ext.view;
            const count = Number(shared(ext.badge ?? "") ?? 0) || 0;
            const key = ext.key ? ` (${ext.key})` : "";

            return div()
              .id(`ext-${ext.id}`)
              .relative()
              .p(5)
              .rounded(6)
              .text_color(open ? t.accent : t.dim)
              .when(open, (el) => el.bg(t.raised))
              .hover((st) => st.bg(t.hover).text_color(open ? t.accent : t.foreground))
              .tooltip(
                open ? `Back to the sessions${key}` : count ? `${ext.title}${key}: ${count} new` : `${ext.title}${key}`,
              )
              .on_click((_e, cx) => {
                this.toggleExtension(ext.id);
                cx.notify();
              })
              .child(svg(ext.icon).size(14))
              .when(count > 0, (el) => el.child(div().absolute().top(1).right(1).size(7).rounded(4).bg(t.accent)));
          }),
      )
      .child(div().flex_1())
      .child(
        div()
          .id("settings-open")
          .relative()
          .p(5)
          .rounded(6)
          .hover((st) => st.bg(t.hover).text_color(t.foreground))
          .tooltip(
            updateDot()
              ? `${withKey("Firehouse settings", "sessions.settings")}: Firehouse ${updateVersion()} is available`
              : withKey("Firehouse settings", "sessions.settings"),
          )
          .on_click(() => openSettings())
          .child(svg(ICON("settings")).size(14))
          .when(updateDot(), (el) => el.child(div().absolute().top(1).right(1).size(7).rounded(4).bg(t.accent))),
      );
  }

  workingList(rows, t) {
    if (!rows.length) return [];
    const open = localStorage.getItem("working.open") === "1";
    const head = h_flex()
      .id("working-head")
      .mt(16)
      .px(6)
      .py(4)
      .gap(6)
      .items_center()
      .rounded(6)
      .text_size(12)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => {
        localStorage.setItem("working.open", open ? "0" : "1");
        cx.notify();
      })
      .child(
        svg(ICON(open ? "chevron-down" : "chevron-right"))
          .size(12)
          .flex_none(),
      )
      .child(div().size(7).flex_none().rounded(4).bg(t.working).loop("opacity", { from: 0.35, to: 1, period: 1200 }))
      .child(div().flex_1().font_medium().child(`Working · ${rows.length}`));
    if (!open) return [head];

    return [
      head,
      ...rows.map((r) =>
        h_flex()
          .id(`working-${r.s.id}`)
          .on_mouse_down("right", () => this.openMenu(r))
          .px(8)
          .py(5)
          .gap(8)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => {
            run("space.select", { id: r.s.id });
            this.openClaude(r.s, cx);
          })
          .child(
            div().size(7).flex_none().rounded(4).bg(t.working).loop("opacity", { from: 0.35, to: 1, period: 1200 }),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .child(div().truncate().text_size(12.5).text_color(t.muted).child(r.name))
              .child(
                div()
                  .truncate()
                  .text_size(11)
                  .text_color(t.dim)
                  .child(
                    `${r.pr ? `#${r.pr.number} · ` : ""}${base(JSON.parse(r.folderKey)[1])}${workingFor(r.s) ? ` · working ${workingFor(r.s)}` : ""}`,
                  ),
              ),
          )
          .child(
            div()
              .id(`working-pin-${r.s.id}`)
              .flex_none()
              .p(3)
              .rounded(4)
              .text_color(t.dim)
              .tooltip("Pin: keep it in the list while the agent works")
              .hover((st) => st.bg(t.raised).text_color(t.foreground))
              .on_click((_e, cx) => {
                cx.stop_propagation();
                setPinned(r.s.id, true);
                cx.notify();
              })
              .child(svg("mods/workspace-chrome/pin.svg").size(12)),
          ),
      ),
    ];
  }

  autoMarkers(s, pr, t) {
    const fix = this.autoFixMarker(s, t);
    const waiting = mergeWaiting(s.id);
    const merge = pr?.state === "OPEN" && (Boolean(pr.autoMergeRequest) || Boolean(waiting));
    if (!fix && !merge) return null;
    const mergeLook =
      waiting?.state === "queued"
        ? [t.done, "In the merge queue"]
        : waiting?.state === "dropped"
          ? [t.blocked, "It left the merge queue. Turn Merge when ready off and on to queue it again"]
          : [
              t.dim,
              waiting && autoFixBusy(s.id)
                ? "Merge when ready: waiting for auto-fix to finish"
                : waiting?.direct
                  ? `Merge when ready: Herdr merges it once it is approved, green and auto-fix is done, from ${mergeHoursLabel()}`
                  : waiting
                    ? `Merge when ready: Herdr adds it to the merge queue once it is approved, green and auto-fix is done, from ${mergeHoursLabel()}`
                    : "Auto-merge is on: GitHub merges this PR when it is ready",
            ];

    return h_flex()
      .flex_none()
      .gap(4)
      .items_center()
      .when(Boolean(fix), (el) =>
        el.child(
          div()
            .id(`autofix-${s.id}`)
            .flex_none()
            .text_color(fix.color)
            .tooltip(fix.tip)
            .child(svg(ICON("wrench")).size(11)),
        ),
      )
      .when(merge, (el) =>
        el.child(
          div()
            .id(`automerge-${s.id}`)
            .flex_none()
            .text_color(mergeLook[0])
            .tooltip(mergeLook[1])
            .child(svg(ICON("git-merge-queue")).size(11)),
        ),
      );
  }

  snoozedList(rows, t) {
    const now = Date.now();
    const sleeping = rows
      .filter((r) => map("focus.starred")[r.s.id] && snoozed(r.s.id, now))
      .sort((a, b) => (map("focus.snoozed")[a.s.id] ?? Infinity) - (map("focus.snoozed")[b.s.id] ?? Infinity));
    if (!sleeping.length) return [];
    const open = localStorage.getItem("snoozed.open") === "1";
    const head = h_flex()
      .id("snoozed-head")
      .mt(16)
      .px(6)
      .py(4)
      .gap(6)
      .items_center()
      .rounded(6)
      .text_size(12)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => {
        localStorage.setItem("snoozed.open", open ? "0" : "1");
        cx.notify();
      })
      .child(
        svg(ICON(open ? "chevron-down" : "chevron-right"))
          .size(12)
          .flex_none(),
      )
      .child(svg(ICON("clock")).size(12).flex_none())
      .child(div().flex_1().font_medium().child(`Snoozed · ${sleeping.length}`));
    if (!open) return [head];

    return [
      head,
      ...sleeping.map((r) =>
        h_flex()
          .id(`snoozed-${r.s.id}`)
          .on_mouse_down("right", () => this.openMenu(r))
          .px(8)
          .py(5)
          .gap(8)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => {
            run("space.select", { id: r.s.id });
            this.openClaude(r.s, cx);
          })
          .child(svg(ICON("clock")).size(12).flex_none().text_color(t.dim))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .child(div().truncate().text_size(12.5).text_color(t.muted).child(r.name))
              .child(
                div()
                  .truncate()
                  .text_size(11)
                  .text_color(t.dim)
                  .child(
                    `${r.pr ? `#${r.pr.number} · ` : ""}${base(JSON.parse(r.folderKey)[1])} · ${snoozeWord(r.s.id)} ${snoozeLabel(r.s.id)}`,
                  ),
              ),
          )
          .map((el) => {
            const markers = this.autoMarkers(r.s, r.pr, t);

            return markers ? el.child(markers) : el;
          })
          .child(
            div()
              .id(`snoozed-change-${r.s.id}`)
              .flex_none()
              .p(3)
              .rounded(4)
              .text_color(t.dim)
              .tooltip("Change the time or unsnooze")
              .hover((st) => st.bg(t.raised).text_color(t.foreground))
              .on_click((_e, cx) => {
                cx.stop_propagation();
                openOverlay({
                  mod: "sessions",
                  kind: "popup",
                  width: 260,
                  height: 250,
                  props: { menu: { id: r.s.id, snoozeOnly: true } },
                });
              })
              .child(svg(ICON("clock")).size(12)),
          ),
      ),
    ];
  }

  archiveList(t) {
    const entries = archived();
    if (!entries.length) return [];
    const open = localStorage.getItem("archive.open") === "1";
    const when = (at) => {
      const d = new Date(at);
      const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

      return d.toDateString() === new Date().toDateString()
        ? time
        : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
    };
    const head = h_flex()
      .id("archive-head")
      .mt(16)
      .px(6)
      .py(4)
      .gap(6)
      .items_center()
      .rounded(6)
      .text_size(12)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => {
        localStorage.setItem("archive.open", open ? "0" : "1");
        cx.notify();
      })
      .child(
        svg(ICON(open ? "chevron-down" : "chevron-right"))
          .size(12)
          .flex_none(),
      )
      .child(svg(ICON("check")).size(12).flex_none())
      .child(div().flex_1().font_medium().child(`Settled · ${entries.length}`))
      .map((el) => {
        // Clean up shows only while Settled is open, next to the sessions it would clean up.
        const due = entries.length;
        if (!due || !open) return el;
        // Looking for uncommitted changes can take a few seconds, so the button shows a spinner meanwhile.
        const checking = Boolean(this.checkingCleanUp);

        return el.child(
          h_flex()
            .id("archive-clean-up")
            .flex_none()
            .gap(5)
            .items_center()
            .px(6)
            .py(2)
            .rounded(4)
            .text_size(11.5)
            .text_color(t.dim)
            .hover((st) => st.bg(t.raised).text_color(t.foreground))
            .tooltip(
              checking
                ? "Looking for uncommitted changes"
                : "Remove all settled sessions now: their worktrees and conversations, instead of after the keep time",
            )
            .on_click((_e, cx) => {
              cx.stop_propagation();
              if (this.checkingCleanUp) return;
              this.checkingCleanUp = true;
              cx.notify();
              cx.spawn(async (cx) => {
                try {
                  await this.askCleanUp();
                } finally {
                  this.checkingCleanUp = false;
                  cx.notify();
                }
              });
            })
            .when(checking, (el) => el.child(svg(ICON("spinner")).size(11).spin(900)))
            .child(checking ? "Checking…" : "Remove all"),
        );
      });
    if (!open) return [head];

    return [
      head,
      ...entries.map((entry) =>
        h_flex()
          .id(`archived-${entry.key}`)
          .px(8)
          .py(5)
          .gap(8)
          .items_center()
          .rounded(6)
          .hover((st) => st.bg(t.hover))
          .child(svg(ICON("archive")).size(12).flex_none().text_color(t.dim))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .child(div().truncate().text_size(12.5).text_color(t.muted).child(entry.name))
              .child(
                div()
                  .truncate()
                  .text_size(11)
                  .text_color(entry.kept ? t.blocked : t.dim)
                  .child(
                    entry.kept
                      ? `Worktree kept: ${entry.kept}`
                      : `${entry.pr ? `#${entry.pr.number} · ` : ""}${base(JSON.parse(entry.folderKey)[1])} · settled ${when(entry.settledAt)}`,
                  ),
              ),
          )
          .child(
            div()
              .id(`restore-${entry.key}`)
              .flex_none()
              .p(3)
              .rounded(4)
              .text_color(t.dim)
              .tooltip("Restore: reopen it with the agent on the same conversation")
              .hover((st) => st.bg(t.raised).text_color(t.foreground))
              .on_click((_e, cx) =>
                cx.spawn(async () => {
                  const exists = await exec("test", ["-d", entry.cwd])
                    .then((r) => r.code === 0)
                    .catch(() => false);
                  if (!exists)
                    return notify({
                      title: "Could not restore",
                      body: `${entry.cwd} no longer exists.`,
                      level: "error",
                    });
                  restoreSession(entry);
                }),
              )
              .child(svg(ICON("restore")).size(12)),
          )
          .child(
            div()
              .id(`forget-${entry.key}`)
              .flex_none()
              .p(3)
              .rounded(4)
              .text_color(t.dim)
              .tooltip("Remove now: deletes its worktree and conversation")
              .hover((st) => st.bg(t.raised).text_color(t.foreground))
              .on_click((_e, cx) =>
                cx.spawn(async () => {
                  // Like Remove on a live session: check first, say what is lost, then delete everything on Confirm.
                  const r = entry.cwd
                    ? await exec("git", ["-C", entry.cwd, "status", "--porcelain"]).catch(() => null)
                    : null;
                  const lose =
                    r?.code === 0 && r.stdout.trim() ? "\n\nIt has uncommitted changes. They are deleted too." : "";
                  setShared("sessions.removing", { settled: entry.key, force: true });
                  confirmRemove(
                    "Remove settled session?",
                    `Herdr deletes the worktree and conversation of “${entry.name}”.${lose}`,
                    "sessions.forget-settled",
                  );
                }),
              )
              .child(svg("mods/workspace-chrome/x.svg").size(11)),
          ),
      ),
    ];
  }

  initSnooze(_cx) {
    this.customOpen = false;
    this.snoozeInput = InputState.new({ value: "", placeholder: "e.g. 2h or fri 10:00" });
    this.snoozeInput.on("change", (_e, cx) => cx.notify());
    this.snoozeInput.on("submit", () => {
      const until = parseSnooze(this.snoozeInput.value());
      if (!until) return;
      closeOverlay(props().overlay);
      if (props().menu.store) snoozeStore(props().menu, until);
      else snooze(props().menu.id, until);
    });
  }

  initComposer(cx) {
    const p = props().composer;
    this.composer = {
      folder: p.folder,
      section: p.section,
      where: "worktree",
      whereTouched: false,
      folderTouched: false,
      autoFor: null,
      model: localStorage.getItem("composer.model") || null,
      effort: localStorage.getItem("composer.effort") || null,
      mode: localStorage.getItem("composer.mode") || "auto",
      agent: newSessionAgent(),
      ocModel: localStorage.getItem("composer.ocModel") || null,
      ocEffort: localStorage.getItem("composer.ocEffort") || null,
      focus: Boolean(shared("focus.on")) || localStorage.getItem("composer.focus") === "1",
      starting: null,
      error: null,
    };
    this.agentOpen = null;
    this.claudeDefaults = null;
    cx.spawn(async (cx) => {
      this.claudeDefaults = await claudeDefaults();
      cx.notify();
    });
    this.message = TextareaState.new({
      placeholder: conf().composerPlaceholder || "What fire are we putting out first?",
      rows: 7,
      value: p.text ?? "",
    });
    this.message.on("change", (_e, cx) => cx.notify());
    // The textarea takes ⌘↵ before the dialog's key handler sees it: it adds a new line, as for Enter, then reports a
    // secondary submit. That new line is not part of the message, so it goes, now or right after the textarea adds it.
    this.message.on("submit", (e, cx) => {
      if (!e?.secondary) return;
      const dropNewline = () => {
        const v = this.message.value();
        const r = this.message.selected_range?.();
        if (!r || r.start !== r.end || v[r.start - 1] !== "\n") return false;
        this.message.set_selected_range({ start: r.start - 1, end: r.start });
        this.message.replace("");

        return true;
      };
      if (!dropNewline())
        cx.timer.after(0, () => {
          dropNewline();
          cx.notify();
        });
      this.startSession(cx);
    });
    if (!composerKeysBound) {
      composerKeysBound = true;
      cx.bind_keys([
        { keystroke: "cmd-enter", action: "composer_start", context: "SessionComposer" },
        { keystroke: "alt-cmd-enter", action: "composer_background", context: "SessionComposer" },
      ]);
    }
    this.message.focus?.();
    this.handle = cx.focus_handle();
    cx.timer.after(80, () => this.message.focus?.());
  }

  checkoutPr(cx) {
    const url = shared("sessions.checkout")?.url;
    if (!url) return;
    setShared("sessions.checkout", null);
    const [, owner, repo] = url.match(PR_LINK) ?? [];
    const ps = panes();
    const rows = spaces()
      .filter((sp) => !isSideSpace(sp))
      .map((sp) => this.info(sp, ps));
    const open = rows.find((r) => r.pr?.url === url);
    if (open) {
      this.showView("work");
      run("space.select", { id: open.s.id });

      return this.openClaude(open.s, cx);
    }
    const folders = [...new Set([...rows.map((r) => r.folderKey), ...(shared("sessions.folders") ?? [])])].filter(
      (key) => JSON.parse(key)[1] !== home(),
    );
    this.showView("work");
    cx.spawn(async () => {
      try {
        // The folder whose origin is this repo on GitHub, so a clone with another folder name works too. Else, by name.
        let folderKey = null;
        for (const key of folders) {
          const [on, path] = JSON.parse(key);
          const r = await exec("git", ["-C", path, "remote", "get-url", "origin"], { on: on ?? undefined }).catch(
            () => null,
          );
          const m = r?.code === 0 ? r.stdout.trim().match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/) : null;
          if (
            m &&
            m[1].toLowerCase() === (owner ?? "").toLowerCase() &&
            m[2].toLowerCase() === (repo ?? "").toLowerCase()
          ) {
            folderKey = key;
            break;
          }
        }
        folderKey ??= folders.find((key) => base(JSON.parse(key)[1]).toLowerCase() === (repo ?? "").toLowerCase());
        if (!folderKey)
          return notify({
            title: `No ${owner}/${repo} folder in Sessions`,
            body: "Add the repo's folder in Sessions, then press Check out again.",
            level: "warning",
          });
        const [machine, folder] = JSON.parse(folderKey);
        const { dir, scriptPath, sessionScript } = await ensureStartScript();
        const messagePath = `${dir}/${newId()}.txt`;
        await writeTextFile(messagePath, "", null);
        const title = await exec("gh", ["pr", "view", url, "--json", "title", "--jq", ".title"], { cwd: folder }).catch(
          () => null,
        );
        const name = sessionName(
          title?.code === 0 && title.stdout.trim() ? title.stdout.trim() : `#${url.split("/").pop()}`,
        );
        const mode = localStorage.getItem("composer.mode") || "auto";
        const agent = AGENTS[newSessionAgent()];
        const session = agent.newSessionId();
        setShared("sessions.pending", [
          ...(shared("sessions.pending") ?? []),
          {
            name,
            section: null,
            focus: true,
            where: `${messagePath}.dir`,
            agent: agent.id,
            claude: session,
            at: Date.now(),
          },
        ]);
        run("space.new", {
          name,
          folder,
          machine: machine ?? "",
          argv: [
            ...(await startArgs(agent, { dir, sessionScript, session })),
            "sh",
            scriptPath,
            folder,
            url,
            messagePath,
            "2",
            ...agent.start({ mode, session }),
          ],
        });
      } catch (e) {
        notify({ title: "Could not check out the pull request", body: e.message, level: "error" });
      }
    });
  }

  startSession(cx, background = false) {
    const c = this.composer;
    const text = this.message.value().trim();
    if (!text || !c.folder || (!background && c.starting)) return;
    const link = text.match(PR_LINK);
    const where = c.where === "pr" && !link ? "worktree" : c.where;
    const choice = {
      folder: c.folder,
      section: c.section,
      where,
      worktree: where !== "main",
      pr: where === "pr" ? link[0] : null,
      model: c.model,
      effort: c.effort,
      mode: c.mode,
      focus: c.focus,
      agent: c.agent ?? newSessionAgent(),
      ocModel: c.ocModel,
      ocEffort: c.ocEffort,
    };
    localStorage.setItem("composer.focus", c.focus ? "1" : "0");
    const [machine, folder] = JSON.parse(choice.folder);
    let name = sessionName(text);
    const previous = spaces().find((space) => space.active)?.id ?? null;
    localStorage.setItem("composer.model", choice.model ?? "");
    localStorage.setItem("composer.effort", choice.effort ?? "");
    localStorage.setItem("composer.mode", choice.mode);
    localStorage.setItem("composer.ocModel", choice.ocModel ?? "");
    localStorage.setItem("composer.ocEffort", choice.ocEffort ?? "");
    c.error = null;
    if (background) {
      this.message.set_value("");
      c.launched = [
        ...(c.launched ?? []),
        { name, state: choice.pr ? "checking out the PR" : choice.worktree ? "naming the branch" : "starting" },
      ];
      c.where = "worktree";
      c.whereTouched = false;
      c.autoFor = null;
    } else c.starting = choice.pr ? "Checking out the PR…" : choice.worktree ? "Naming the branch…" : "Starting…";
    const launch = c.launched?.[c.launched.length - 1];
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const id = newId();
        const { dir, scriptPath, sessionScript } = await ensureStartScript();
        const messagePath = `${dir}/${id}.txt`;
        await writeTextFile(messagePath, choice.pr && text.replace(choice.pr, "").trim() === "" ? "" : text, null);
        if (choice.pr) {
          const title = await exec("gh", ["pr", "view", choice.pr, "--json", "title", "--jq", ".title"], {
            cwd: folder,
          }).catch(() => null);
          if (title?.code === 0 && title.stdout.trim()) name = sessionName(title.stdout.trim());
          if (launch) launch.name = name;
        }
        const prefix = conf().branchPrefix;
        const branch = choice.pr
          ? choice.pr
          : choice.worktree
            ? `${prefix}${await branchSlug(text, folder)}-${Math.random().toString(16).slice(2, 6)}`
            : "";
        const agent = AGENTS[choice.agent] ?? AGENTS[newSessionAgent()];
        const session = agent.newSessionId();
        const note = choice.where === "main" ? mainCheckoutNote(base(folder)) : null;
        const flags = agent.start({
          model: agent.id === "claude" ? choice.model : null,
          effort: agent.id === "claude" ? choice.effort : null,
          mode: choice.mode,
          note: agent.id === "claude" ? note : null,
          session,
        });
        setShared("sessions.pending", [
          ...(shared("sessions.pending") ?? []),
          {
            name,
            section: choice.section,
            focus: choice.focus || Boolean(shared("focus.on")),
            where: `${messagePath}.dir`,
            agent: agent.id,
            claude: session,
            at: Date.now(),
          },
        ]);
        run("space.new", {
          name,
          folder,
          machine: machine ?? "",
          argv: [
            ...(await startArgs(agent, {
              dir,
              sessionScript,
              session,
              model: choice.ocModel ?? (choice.ocEffort ? installedAgents().opencodeDefault?.ref : null),
              effort: choice.ocEffort,
              note: agent.id === "claude" ? null : note,
            })),
            "sh",
            scriptPath,
            folder,
            branch,
            messagePath,
            choice.pr ? "2" : choice.worktree ? "1" : "0",
            ...flags,
          ],
        });
        if (background) {
          if (previous) run("space.select", { id: previous });
          if (launch) launch.state = choice.pr ? `#${choice.pr.split("/").pop()}` : branch ? branch : "started";
          cx.notify();
        } else closeOverlay(props().overlay);
      } catch (e) {
        if (background && launch) launch.state = `failed: ${e.message}`;
        else {
          c.starting = null;
          c.error = e.message;
        }
        cx.notify();
      }
    });
  }

  // The top of the sidebar, in place of Herdr's workspace-chrome header: the same logo and title,
  // with the command palette and Hide the sidebar instead of search and the fold-to-rail button.
  renderBrand() {
    const t = theme();
    const w = window();
    const button = (id, icon, label, action) =>
      div()
        .id(id)
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.muted)
        .hover((st) => st.bg(t.hover).text_color(t.foreground))
        .tooltip(label)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(action)
        .child(svg(icon).size(15));

    return h_flex()
      .size_full()
      .bg(t.chrome)
      .pl(w?.platform === "macos" && !w?.fullscreen ? 76 : 14)
      .pr(10)
      .gap(4)
      .items_center()
      .text_size(13.5)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(8)
          .items_center()
          .child(image("frame/welcome/herdr.png").size(20).rounded(5))
          .child(div().font_semibold().text_color(t.foreground).child("Herdr")),
      )
      .child(
        button("brand-palette", ICON("command"), withKey("Command palette", "app.palette"), () => run("app.palette")),
      )
      .child(
        button("brand-sidebar", "mods/workspace-chrome/sidebar.svg", withKey("Hide the sidebar", "layout.toggle"), () =>
          run("layout.hide", { id: "sidebar" }),
        ),
      );
  }

  renderComposer() {
    const t = theme();
    const p = props().composer;
    const c = this.composer;
    const sections = (shared("sessions.sections") ?? [])
      .filter((section) => section.folder === c.folder)
      .sort((a, b) => byName(a.name, b.name));
    const choice = (id, label, on, onClick) =>
      div()
        .id(id)
        .px(10)
        .py(5)
        .rounded(7)
        .text_size(12.5)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected).text_color(t.foreground))
        .when(!on, (el) => el.text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => {
          onClick();
          cx.notify();
        })
        .child(label);
    const row = (label, children) =>
      h_flex()
        .gap(10)
        .items_start()
        .child(div().w(70).flex_none().pt(5).text_size(11.5).text_color(t.dim).child(label))
        .child(h_flex().flex_1().min_w(0).gap(4).flex_wrap().children(children));
    const ready = Boolean(this.message.value().trim()) && Boolean(c.folder) && !c.starting;
    const link = this.message.value().match(PR_LINK);
    if (link && c.autoFor !== link[0]) {
      c.autoFor = link[0];
      if (!c.whereTouched) c.where = "pr";
      const repoFolder = p.folders.find((key) => base(JSON.parse(key)[1]).toLowerCase() === link[2].toLowerCase());
      if (repoFolder && !c.folderTouched && c.folder !== repoFolder) {
        c.folder = repoFolder;
        c.section = null;
      }
    }
    if (!link && c.where === "pr") c.where = "worktree";
    // Model, Effort and Mode fold under one Claude row, which names the current choice, with Claude's own
    // defaults for the Default choices. Firehouse settings picks folded or open; a click changes it for this dialog.
    const agentOpen = this.agentOpen ?? Boolean(conf().composerAgentOpen);
    const labelOf = (list, value) => list.find(([v]) => v === value)?.[1] ?? String(value);
    const d = this.claudeDefaults ?? {};
    const modelLabel = c.model ? labelOf(MODELS, c.model) : d.model ? `${d.model} (default)` : "Default model";
    const effortLabel = c.effort
      ? `${labelOf(EFFORTS, c.effort)} effort`
      : d.effort
        ? `${labelOf(EFFORTS, d.effort)} effort (default)`
        : "Default effort";
    // The agent row names the agent. With two agents installed it can switch, for this session only. opencode has no
    // model or effort flag, so it shows only its mode: Auto, or Manual, which asks as opencode's rules say.
    const agent = AGENTS[c.agent] ?? AGENTS.claude;
    const both = AGENT_ORDER.every((id) => installedAgents()[id]);
    const modes = agent.id === "claude" ? MODES : MODES.filter(([v]) => v === "auto" || v === "manual");
    if (!modes.some(([v]) => v === c.mode)) c.mode = "auto";
    // opencode's models and their effort levels come from its API, saved in firehouse.agents. An effort needs a model,
    // so with the default model the effort applies to opencode's default.
    const oc = installedAgents();
    const ocModels = oc.opencodeModels ?? [];
    if (c.ocModel && !ocModels.some((m) => m.ref === c.ocModel)) c.ocModel = null;
    const ocCurrent = ocModels.find((m) => m.ref === (c.ocModel ?? oc.opencodeDefault?.ref));
    const ocEfforts = ocCurrent?.efforts ?? [];
    if (c.ocEffort && !ocEfforts.includes(c.ocEffort)) c.ocEffort = null;
    const ocModelLabel = c.ocModel
      ? (ocCurrent?.name ?? c.ocModel)
      : oc.opencodeDefault
        ? `${oc.opencodeDefault.name} (default)`
        : "Default model";
    const ocEffortLabel = c.ocEffort ? `${labelOf(EFFORTS, c.ocEffort)} effort` : "Default effort";
    const agentSummary =
      agent.id === "claude"
        ? [modelLabel, effortLabel, labelOf(MODES, c.mode)].join(" · ")
        : [ocModelLabel, ocEffortLabel, labelOf(MODES, c.mode)].join(" · ");

    return v_flex()
      .id("composer")
      .size_full()
      .min_h(0)
      .p(22)
      .gap(14)
      .bg(t.popover)
      .text_color(t.foreground)
      .key_context("SessionComposer")
      .on_action("composer_start", (_e, cx) => this.startSession(cx))
      .on_action("composer_background", (_e, cx) => this.startSession(cx, true))
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-enter") {
          this.startSession(cx);
          cx.stop_propagation();
        } else if (["alt-cmd-enter", "cmd-alt-enter"].includes(e.keystroke)) {
          this.startSession(cx, true);
          cx.stop_propagation();
        } else if (e.key === "escape") {
          closeOverlay(props().overlay);
          cx.stop_propagation();
        }
      })
      .child(
        h_flex()
          .items_center()
          .gap(10)
          .child(svg(ICON("focus")).size(22).flex_none().text_color(t.accent))
          .child(div().flex_1().text_size(20).font_semibold().child("Ready when you are!"))
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(
        div()
          .flex_1()
          .min_h(110)
          .rounded(10)
          .border_1()
          .border_color(t.accent)
          .bg(t.background)
          .p(10)
          .child(Textarea.new(this.message).size_full().text_size(13.5).text_color(t.foreground)),
      )
      .child(
        row(
          "Folder",
          p.folders.map((key) =>
            choice(`folder-${key}`, base(JSON.parse(key)[1]), key === c.folder, () => {
              c.folder = key;
              c.section = null;
              c.folderTouched = true;
            }),
          ),
        ),
      )
      .when(sections.length > 0, (el) =>
        el.child(
          row("Section", [
            choice("section-none", "None", !c.section, () => {
              c.section = null;
            }),
            ...sections.map((section) =>
              choice(`section-${section.id}`, section.name, c.section === section.id, () => {
                c.section = section.id;
              }),
            ),
          ]),
        ),
      )
      .child(
        row("Where", [
          ...(link
            ? [
                choice("where-pr", `On PR #${link[3]}'s branch`, c.where === "pr", () => {
                  c.where = "pr";
                  c.whereTouched = true;
                }),
              ]
            : []),
          choice("where-worktree", "New worktree", c.where === "worktree", () => {
            c.where = "worktree";
            c.whereTouched = true;
          }),
          choice("where-main", "Main checkout", c.where === "main", () => {
            c.where = "main";
            c.whereTouched = true;
          }),
          div().w(10),
          h_flex()
            .id("composer-focus")
            .tooltip("Add the new session to focus mode")
            .px(10)
            .py(5)
            .gap(6)
            .items_center()
            .rounded(7)
            .text_size(12.5)
            .cursor_pointer()
            .when(c.focus, (el) => el.bg(t.selected).text_color(t.foreground))
            .when(!c.focus, (el) => el.text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => {
              c.focus = !c.focus;
              cx.notify();
            })
            .child(
              svg(ICON("focus"))
                .size(13)
                .text_color(c.focus ? t.accent : t.dim),
            )
            .child("Focus"),
        ]),
      )
      .child(div().flex_none().my(2).h(1).bg(t.border))
      .child(
        h_flex()
          .id("composer-agent")
          .gap(10)
          .items_center()
          .cursor_pointer()
          .on_click((_e, cx) => {
            this.agentOpen = !agentOpen;
            cx.notify();
          })
          .child(
            h_flex()
              .w(70)
              .flex_none()
              .gap(5)
              .items_center()
              .text_size(11.5)
              .text_color(t.dim)
              .child(agentOpen ? "▾" : "▸")
              .child(agent.id === "claude" ? "Claude" : "opencode"),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12.5)
              .text_color(t.muted)
              .hover((st) => st.text_color(t.foreground))
              .child(agentSummary),
          ),
      )
      .when(agentOpen, (el) =>
        el
          .when(both, (el) =>
            el.child(
              row(
                "Agent",
                AGENT_ORDER.map((id) =>
                  choice(`agent-${id}`, AGENTS[id].name, c.agent === id, () => {
                    c.agent = id;
                  }),
                ),
              ),
            ),
          )
          .when(agent.id === "claude", (el) =>
            el
              .child(
                row(
                  "Model",
                  MODELS.map(([value, label]) =>
                    choice(
                      `model-${value ?? "default"}`,
                      value == null && d.model ? `Default: ${d.model}` : label,
                      c.model === value,
                      () => {
                        c.model = value;
                      },
                    ),
                  ),
                ),
              )
              .child(
                row(
                  "Effort",
                  EFFORTS.map(([value, label]) =>
                    choice(
                      `effort-${value ?? "default"}`,
                      value == null && d.effort ? `Default: ${labelOf(EFFORTS, d.effort)}` : label,
                      c.effort === value,
                      () => {
                        c.effort = value;
                      },
                    ),
                  ),
                ),
              ),
          )
          .when(agent.id === "opencode" && ocModels.length > 0, (el) =>
            el
              .child(
                row(
                  "Model",
                  [
                    [null, oc.opencodeDefault ? `Default: ${oc.opencodeDefault.name}` : "Default model"],
                    ...ocModels.map((m) => [m.ref, m.name]),
                  ].map(([value, label]) =>
                    choice(`oc-model-${value ?? "default"}`, label, c.ocModel === value, () => {
                      c.ocModel = value;
                    }),
                  ),
                ),
              )
              .when(ocEfforts.length > 0, (el) =>
                el.child(
                  row(
                    "Effort",
                    [[null, "Default"], ...ocEfforts.map((v) => [v, labelOf(EFFORTS, v)])].map(([value, label]) =>
                      choice(`oc-effort-${value ?? "default"}`, label, c.ocEffort === value, () => {
                        c.ocEffort = value;
                      }),
                    ),
                  ),
                ),
              ),
          )
          .child(
            row(
              "Mode",
              modes.map(([value, label]) =>
                choice(`mode-${value}`, label, c.mode === value, () => {
                  c.mode = value;
                }),
              ),
            ),
          ),
      )
      .when(Boolean(c.launched?.length), (el) =>
        el.child(
          v_flex()
            .gap(2)
            .flex_none()
            .child(div().text_size(11.5).text_color(t.dim).child(`Started ${c.launched.length} in the background`))
            .children(
              c.launched.slice(-4).map((l) =>
                h_flex()
                  .gap(6)
                  .text_size(11.5)
                  .text_color(t.muted)
                  .child(
                    svg(ICON("check"))
                      .size(11)
                      .flex_none()
                      .text_color(
                        l.state.startsWith("failed") ? t.blocked : l.state.startsWith("naming") ? t.dim : t.done,
                      ),
                  )
                  .child(div().flex_1().min_w(0).truncate().child(l.name))
                  .child(div().flex_none().text_color(t.dim).child(l.state)),
              ),
            ),
        ),
      )
      .child(
        h_flex()
          .flex_none()
          .pt(4)
          .items_center()
          .gap(8)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .text_size(11.5)
              .text_color(c.error ? t.blocked : t.dim)
              .child(
                c.error ??
                  (c.where === "pr"
                    ? `A worktree on PR #${link?.[3]}'s branch${link && this.message.value().replace(link[0], "").trim() ? ", then the agent starts with your message." : ". The agent opens without a message."}`
                    : c.where === "worktree"
                      ? "A new branch and worktree, then the agent starts with your message."
                      : "The agent starts in the main checkout with your message."),
              ),
          )
          .child(
            h_flex()
              .id("composer-background")
              .h(32)
              .px(12)
              .gap(6)
              .flex_none()
              .items_center()
              .rounded(8)
              .text_size(12.5)
              .border_1()
              .border_color(t.input)
              .tooltip("Start it in the background and keep writing the next one")
              .when(Boolean(this.message.value().trim()) && Boolean(c.folder), (el) =>
                el
                  .text_color(t.foreground)
                  .cursor_pointer()
                  .hover((st) => st.bg(t.hover))
                  .on_click((_e, cx) => this.startSession(cx, true)),
              )
              .when(!(this.message.value().trim() && c.folder), (el) => el.text_color(t.dim))
              .child("Start in background  ⌥⌘↵"),
          )
          .child(
            h_flex()
              .id("composer-start")
              .h(32)
              .px(14)
              .gap(6)
              .flex_none()
              .items_center()
              .rounded(8)
              .text_size(13)
              .when(ready, (el) =>
                el
                  .bg(t.solid)
                  .text_color(t.solid_foreground)
                  .cursor_pointer()
                  .hover((st) => st.opacity(0.88))
                  .on_click((_e, cx) => this.startSession(cx)),
              )
              .when(!ready, (el) => el.bg(t.raised).text_color(t.dim))
              .child(c.starting ?? "Start  ⌘↵"),
          ),
      );
  }

  initWelcome(cx) {
    this.prefix = InputState.new({ value: conf().branchPrefix ?? "", placeholder: "e.g. me/" });
    this.prefix.on("change", () => setConf({ branchPrefix: this.prefix.value().trim() }));
    this.checks = {};
    this.appearance = null;
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${appHome()}/settings.json`).catch(() => null);
      this.appearance = (text ? JSON.parse(text).appearance : null) ?? "system";
      cx.notify();
    });
    this.checkWelcome(cx);
  }

  checkWelcome(cx) {
    cx.spawn(async (cx) => {
      this.checks.agents = await checkAgents().catch(() => null);
      cx.notify();
    });
    for (const [name, script] of WELCOME_TOOLS) {
      cx.spawn(async (cx) => {
        const r = await shellRun(`${script} >/dev/null 2>&1`, []).catch(() => null);
        this.checks[name] = r?.code === 0;
        cx.notify();
      });
    }
    cx.spawn(async (cx) => {
      const results = await Promise.all(
        WELCOME_SKILLS.map((name) =>
          exec("test", ["-e", `${SKILLS_DIR()}/${name}/SKILL.md`])
            .then((r) => r.code === 0)
            .catch(() => false),
        ),
      );
      this.checks.skills = results.every(Boolean);
      // A clone links the skills into ~/.agents/skills. The release install copies them there.
      this.skillsLinked =
        (await exec("test", ["-L", `${home()}/.agents/skills/${WELCOME_SKILLS[0]}`]).catch(() => null))?.code === 0;
      cx.notify();
    });
  }

  installSkills(cx) {
    if (this.skillsJob === "working") return;
    this.skillsJob = "working";
    cx.spawn(async (cx) => {
      const { version } = await readFirehouse();
      const r = version
        ? await exec("sh", ["-c", SKILLS_SCRIPT, "sh", version]).catch((e) => ({ code: 1, stderr: String(e) }))
        : { code: 1, stderr: "No VERSION in ~/.config/herdr-app/firehouse." };
      this.skillsJob =
        r.code === 0
          ? "done"
          : `Could not install the skills: ${(r.stderr || r.stdout || "").trim().split("\n").pop() || "unknown error"}`;
      this.checkWelcome(cx);
      cx.notify();
    });
  }

  // With a known newer release, the update dialog. Otherwise ask GitHub, and say so when this is the latest.
  // Update Firehouse in the palette: always asks GitHub, then opens the update dialog or says why not.
  async openUpdate() {
    await syncInstalledVersion();
    const reached = await checkUpdate();
    const latest = updateVersion();
    const installed = shared("firehouse.seenVersion");
    if (latest) return openWhatsNew(installed, latest);
    if (!reached)
      return notify({
        title: "Could not reach GitHub to check for updates",
        body: "Firehouse tries again within the hour.",
        level: "warning",
        timeout: 5000,
      });
    notify({ title: `Firehouse ${installed} is the latest version`, level: "success", timeout: 4000 });
  }

  initWhatsNew(cx) {
    this.whatsNew = null;
    cx.spawn(async (cx) => {
      const { update } = props().whatsNew;
      const local = await readFirehouse();
      const fetched = update
        ? await exec("curl", [
            "-fsSL",
            `https://raw.githubusercontent.com/frodsan/firehouse/v${update}/CHANGELOG.md`,
          ]).catch(() => null)
        : null;
      const version = update ?? local.version;
      const changelog = update ? (fetched?.code === 0 ? fetched.stdout : null) : local.changelog;
      const since = props().whatsNew.since;
      const sections = (changelog ?? "").split(/^(?=## )/m).filter((part) => part.startsWith("## "));
      const shown = sections.filter((part) => !since || newerVersion(part.slice(3).split(" ")[0], since));
      this.whatsNew = { version, text: shown.join("\n").trim() };
      cx.notify();
    });
  }

  renderWhatsNew() {
    const t = theme();
    const close = () => closeOverlay(props().overlay);
    const { since, update } = props().whatsNew;
    const w = this.whatsNew;
    const button = (id, label, primary, onClick) =>
      div()
        .id(id)
        .px(14)
        .py(5)
        .rounded(7)
        .text_size(12.5)
        .cursor_pointer()
        .when(primary, (el) =>
          el
            .bg(t.solid)
            .text_color(t.solid_foreground)
            .hover((st) => st.opacity(0.88)),
        )
        .when(!primary, (el) => el.text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)))
        .on_click(onClick)
        .child(label);
    const title = update
      ? `Firehouse ${update} is available`
      : since
        ? `Firehouse updated to ${w?.version ?? "…"}`
        : "What's new in Firehouse";
    const subtitle = update
      ? `You have ${since}. Update opens the agent to install it.`
      : since
        ? `Changes since ${since}.`
        : `You have ${w?.version ?? "…"}.`;
    const missing = update
      ? "Could not read the changelog of this release from GitHub."
      : "No changelog found. Copy CHANGELOG.md from the Firehouse repo into ~/.config/herdr-app/firehouse.";

    return v_flex()
      .id("sessions-whats-new")
      .size_full()
      .min_h(0)
      .bg(t.popover)
      .text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          close();
          cx.stop_propagation();
        }
      })
      .child(
        v_flex()
          .flex_none()
          .px(22)
          .pt(22)
          .pb(12)
          .gap(4)
          .child(div().text_size(16).font_semibold().child(title))
          .child(div().text_size(12.5).text_color(t.muted).child(subtitle)),
      )
      .child(
        v_flex()
          .id("whats-new-body")
          .flex_1()
          .min_h(0)
          .px(22)
          .pb(16)
          .overflow_y_scrollbar()
          .text_size(12.5)
          .child(
            !w
              ? div().text_color(t.dim).child("Loading…")
              : w.text
                ? TextView.markdown("whats-new-text", w.text).selectable(true)
                : div().text_color(t.dim).child(missing),
          ),
      )
      .child(
        h_flex()
          .flex_none()
          .px(22)
          .py(14)
          .gap(8)
          .border_t_1()
          .border_color(t.border)
          .items_center()
          .when(Boolean(update), (el) =>
            el.child(
              button("whats-new-skip", "Skip this version", false, () => {
                setShared("firehouse.updateSkipped", update);
                close();
              }),
            ),
          )
          .child(div().flex_1())
          .when(Boolean(update), (el) =>
            el.child(button("whats-new-later", "Later", false, close)).child(
              button("whats-new-update", "Update", true, (_e, cx) =>
                cx.spawn(async () => {
                  await startUpdate();
                  close();
                }),
              ),
            ),
          )
          .when(!update, (el) => el.child(button("whats-new-done", "Done", true, close))),
      );
  }

  renderWelcome() {
    const t = theme();
    const close = () => closeOverlay(props().overlay);
    const heading = (text) => div().text_size(11).font_semibold().text_color(t.muted).child(text.toUpperCase());
    const card = (...rows) =>
      v_flex().gap(12).p(14).rounded(10).border_1().border_color(t.border).bg(t.background).children(rows);
    const mark = (ok) =>
      div()
        .flex_none()
        .w(16)
        .text_size(12.5)
        .text_color(ok == null ? t.dim : ok ? t.done : t.blocked)
        .child(ok == null ? "…" : ok ? "✓" : "✗");
    const action = (id, label, onClick) =>
      div()
        .id(id)
        .flex_none()
        .px(10)
        .py(4)
        .rounded(6)
        .text_size(12)
        .bg(t.raised)
        .border_1()
        .border_color(t.border)
        .cursor_pointer()
        .hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => {
          onClick(cx);
          cx.notify();
        })
        .child(label);
    const check = (ok, title, hint, extra) =>
      h_flex()
        .gap(10)
        .items_start()
        .child(mark(ok))
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(2)
            .child(div().text_size(12.5).font_medium().child(title))
            .child(div().text_size(11.5).text_color(t.dim).child(hint)),
        )
        .when(Boolean(extra), (el) => el.child(extra));
    const chip = (text) =>
      div()
        .flex_none()
        .px(7)
        .py(2)
        .rounded(5)
        .bg(t.raised)
        .border_1()
        .border_color(t.border)
        .text_size(11.5)
        .child(text);
    const shortcut = (action, label, fallback) =>
      h_flex()
        .h(26)
        .gap(10)
        .items_center()
        .text_size(12.5)
        .child(div().flex_1().min_w(0).truncate().child(label))
        .child(chip(keyLabel(action) ?? fallback ?? "no key"));

    return v_flex()
      .id("sessions-welcome")
      .size_full()
      .min_h(0)
      .bg(t.popover)
      .text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          close();
          cx.stop_propagation();
        }
      })
      .child(
        v_flex()
          .flex_none()
          .px(22)
          .pt(22)
          .pb(12)
          .gap(6)
          .child(div().text_size(16).font_semibold().child("Welcome 👋"))
          .child(
            div()
              .text_size(12.5)
              .text_color(t.muted)
              .child(
                "The left sidebar groups your coding agent sessions by repo. Focus mode shows only the sessions you pick for today. The PR panel shows CI and reviews, and can fix, mark ready and merge for you.",
              ),
          ),
      )
      .child(
        v_flex()
          .id("welcome-body")
          .flex_1()
          .min_h(0)
          .px(22)
          .pb(16)
          .gap(18)
          .overflow_y_scrollbar()
          .child(
            v_flex()
              .gap(10)
              .child(heading("Set up"))
              .child(
                card(
                  v_flex()
                    .gap(6)
                    .child(
                      check(true, "Branch prefix", "Optional. New branches start with it, e.g. me/fix-login-1a2b."),
                    )
                    .child(
                      div()
                        .pl(26)
                        .child(
                          Input.new(this.prefix)
                            .h(28)
                            .px(8)
                            .rounded(6)
                            .border_1()
                            .border_color(t.input)
                            .bg(t.background)
                            .text_size(12.5),
                        ),
                    ),
                  v_flex()
                    .gap(6)
                    .child(
                      check(true, "Appearance", "Firehouse has a dark and a light theme. Match system follows macOS."),
                    )
                    .child(
                      h_flex()
                        .pl(26)
                        .gap(4)
                        .children(
                          [
                            ["dark", "Dark"],
                            ["light", "Light"],
                            ["system", "Match system"],
                          ].map(([value, label]) => {
                            const on = this.appearance === value;

                            return div()
                              .id(`welcome-appearance-${value}`)
                              .px(10)
                              .py(4)
                              .rounded(6)
                              .text_size(12)
                              .cursor_pointer()
                              .border_1()
                              .border_color(on ? t.accent : t.border)
                              .bg(on ? t.selected : t.raised)
                              .text_color(on ? t.foreground : t.muted)
                              .hover((st) => st.bg(t.hover))
                              .on_click((_e, cx) => {
                                this.appearance = value;
                                cx.notify();
                                setAppearance(value).catch(() => null);
                              })
                              .child(label);
                          }),
                        ),
                    ),
                  // One coding agent is enough. Firehouse starts the first installed one of AGENT_ORDER, unless the settings pick one.
                  (() => {
                    const a = this.checks.agents;
                    const have = a ? AGENT_ORDER.filter((id) => a[id]) : [];
                    const hint = !a
                      ? "Looking for Claude Code and opencode…"
                      : have.length
                        ? `${have.map((id) => AGENTS[id].name).join(" and ")} ${have.length === 1 ? "is" : "are"} installed. New sessions start ${AGENTS[defaultAgent(conf().codingAgent)].name}. Pick another in Firehouse settings.`
                        : `Install one: ${AGENT_ORDER.map((id) => `${AGENTS[id].name} with ${AGENTS[id].install}`).join(", or ")}.`;

                    return check(a ? have.length > 0 : null, "Coding agent", hint);
                  })(),
                  ...WELCOME_TOOLS.map(([name, , what, install]) =>
                    check(this.checks[name], name, this.checks[name] === false ? `${what} Install: ${install}` : what),
                  ),
                  check(
                    this.checks.skills,
                    "Firehouse skills",
                    this.skillsJob && this.skillsJob !== "working" && this.skillsJob !== "done"
                      ? this.skillsJob
                      : "Fix your pull requests automatically and spin off side tasks into new sessions.",
                    this.checks.skills == null || this.skillsLinked
                      ? null
                      : this.skillsJob === "working"
                        ? div()
                            .flex_none()
                            .px(10)
                            .py(4)
                            .text_size(12)
                            .text_color(t.dim)
                            .child(this.checks.skills ? "Refreshing…" : "Installing…")
                        : action("welcome-skills", this.checks.skills ? "Refresh" : "Install", (cx) =>
                            this.installSkills(cx),
                          ),
                  ),
                ),
              ),
          )
          .child(
            v_flex()
              .gap(10)
              .child(heading("Shortcuts"))
              .child(
                card(
                  shortcut("sessions.new-session", "New session"),
                  shortcut("sessions.focus", "Focus mode"),
                  shortcut("sessions.pull-request", "Pull request panel"),
                  shortcut("app.palette", "Command palette"),
                  shortcut("sessions.settings", "Settings"),
                  shortcut("sessions.dev", "Ask the agent to change this setup"),
                  shortcut("sessions.shortcuts", "All shortcuts"),
                ),
              )
              .child(
                div()
                  .text_size(11.5)
                  .text_color(t.dim)
                  .child("Right-click a session for focus, snooze and the automatic actions."),
              ),
          ),
      )
      .child(
        h_flex()
          .flex_none()
          .px(22)
          .py(14)
          .gap(8)
          .border_t_1()
          .border_color(t.border)
          .items_center()
          .child(div().flex_1())
          .child(action("welcome-recheck", "Check again", (cx) => this.checkWelcome(cx)))
          .child(
            div()
              .id("welcome-done")
              .px(14)
              .py(5)
              .rounded(7)
              .text_size(12.5)
              .bg(t.solid)
              .text_color(t.solid_foreground)
              .cursor_pointer()
              .hover((st) => st.opacity(0.88))
              .on_click(close)
              .child("Done"),
          ),
      );
  }

  renderMenu() {
    const t = theme();
    const p = props();
    const { id, folderKey, url } = p.menu;
    const starred = Boolean(map("focus.starred")[id]);
    const isSnoozed = snoozed(id);
    const membership = map("sessions.membership");
    const sections = (shared("sessions.sections") ?? [])
      .filter((s) => s.folder === folderKey)
      .sort((a, b) => byName(a.name, b.name));
    const close = () => closeOverlay(p.overlay);
    const item = (key, label, action, icon) =>
      h_flex()
        .id(`menu-${key}`)
        .h(28)
        .px(10)
        .gap(8)
        .items_center()
        .rounded(6)
        .text_size(12.5)
        .text_color(t.foreground)
        .cursor_pointer()
        .hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => {
          close();
          action(cx);
        })
        .child(icon ? svg(icon).size(13).flex_none().text_color(t.muted) : div().w(13).flex_none())
        .child(div().flex_1().truncate().child(label));
    const label = (text) => div().px(10).pt(6).pb(2).text_size(11).text_color(t.dim).child(text);
    const line = () => div().my(4).h(1).bg(t.border);
    if (p.menu.snoozeOnly) {
      const store = p.menu.store;
      const isSnoozed = store ? (map(store)[id]?.until ?? 0) > Date.now() : snoozed(id);
      const snooze = (_id, until) =>
        store ? snoozeStore(p.menu, until === "review" ? null : until) : snoozeSession(_id, until);
      const option = (key, text, until, onClick) =>
        h_flex()
          .id(`snooze-${key}`)
          .h(32)
          .px(10)
          .gap(12)
          .items_center()
          .rounded(6)
          .text_size(13)
          .text_color(t.foreground)
          .cursor_pointer()
          .hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => onClick(cx))
          .child(div().flex_1().child(text))
          .when(Boolean(until), (el) =>
            el.child(
              div()
                .flex_none()
                .text_size(12)
                .text_color(t.dim)
                .child(until ? snoozeHint(until) : ""),
            ),
          );
      const custom = this.snoozeInput ? parseSnooze(this.snoozeInput.value()) : null;

      return v_flex()
        .id("sessions-snooze")
        .w_full()
        .p(5)
        .bg(t.popover)
        .children(
          SNOOZE.map(([key, text, until]) =>
            option(key, typeof text === "function" ? text() : text, until(), () => {
              close();
              snooze(id, until());
            }),
          ),
        )
        .when(Boolean(p.menu.prOpen) && !store, (el) =>
          el.child(
            option("needed", "Until you need me", null, () => {
              close();
              snooze(id, "needed");
            }),
          ),
        )
        .child(line())
        .when(!this.customOpen, (el) =>
          el.child(
            option("custom", "Custom…", null, (cx) => {
              this.customOpen = true;
              this.snoozeInput.focus();
              cx.timer.after(40, () => this.snoozeInput.focus());
              cx.notify();
            }),
          ),
        )
        .when(Boolean(this.customOpen), (el) =>
          el.child(
            v_flex()
              .px(6)
              .pt(2)
              .pb(4)
              .gap(5)
              .child(
                Input.new(this.snoozeInput)
                  .h(28)
                  .px(8)
                  .rounded(6)
                  .border_1()
                  .border_color(custom ? t.accent : t.input)
                  .bg(t.background)
                  .text_size(12.5)
                  .text_color(t.foreground),
              )
              .child(
                div()
                  .px(2)
                  .text_size(11.5)
                  .text_color(custom ? t.muted : t.dim)
                  .child(custom ? `Until ${snoozeHint(custom)} · Enter` : "45m, 2h, 17:30, fri 10:00"),
              ),
          ),
        )
        .when(isSnoozed, (el) =>
          el.child(line()).child(
            option("unsnooze", "Unsnooze", null, () => {
              close();
              snooze(id, null);
            }),
          ),
        );
    }
    const open = Boolean(url) && p.menu.entry?.pr?.state === "OPEN";
    // A session on its own branch without a pull request can turn on auto-fix ahead of one.
    const noPr = !url && Boolean(p.menu.entry?.branch) && !DEFAULT_BRANCHES.has(p.menu.entry.branch);
    const toggle = (key, text, on, action, icon) =>
      h_flex()
        .id(`menu-${key}`)
        .h(28)
        .px(10)
        .gap(8)
        .items_center()
        .rounded(6)
        .text_size(12.5)
        .text_color(t.foreground)
        .cursor_pointer()
        .hover((st) => st.bg(t.hover))
        .on_click(() => {
          close();
          action();
        })
        .child(
          svg(icon)
            .size(13)
            .flex_none()
            .text_color(on ? t.accent : t.muted),
        )
        .child(div().flex_1().truncate().child(text))
        .child(
          div()
            .flex_none()
            .px(6)
            .py(1)
            .rounded(4)
            .text_size(11)
            .when(on, (el) => el.bg(t.selected).text_color(t.foreground))
            .when(!on, (el) => el.text_color(t.dim))
            .child(on ? "On" : "Off"),
        );
    const autoMerge = Boolean(p.menu.entry?.pr?.autoMergeRequest) || Boolean(mergeWaiting(id));
    const updateFrom =
      p.menu.entry?.branch && !DEFAULT_BRANCHES.has(p.menu.entry.branch)
        ? p.menu.entry.pr?.baseRefName || this.defaultBranch || null
        : null;
    const noAutoSettle = Boolean(map("sessions.noAutoSettle")[id]);

    return v_flex()
      .id("sessions-menu")
      .w_full()
      .p(4)
      .bg(t.popover)
      .child(item("focus", starred ? "Unfocus" : "Focus", () => star(id, !starred), ICON("focus")))
      .child(item("settle", "Settle", () => request({ kind: "settle", entry: p.menu.entry }), ICON("check")))
      .when(starred, (el) => el.child(line()))
      .when(starred, (el) =>
        el.child(
          item(
            "snooze",
            isSnoozed ? `Snoozed ${snoozeWord(id)} ${snoozeLabel(id)}…` : "Snooze…",
            () =>
              openOverlay({
                mod: "sessions",
                kind: "popup",
                width: 280,
                height: 300,
                props: { menu: { id, snoozeOnly: true, prOpen: open } },
              }),
            ICON("clock"),
          ),
        ),
      )
      .when(starred, (el) =>
        el.child(
          item(
            "pin",
            pinned(id) ? "Unpin" : "Pin",
            () => setPinned(id, !pinned(id)),
            `mods/workspace-chrome/${pinned(id) ? "pin-off" : "pin"}.svg`,
          ),
        ),
      )
      .when(Boolean(url) || Boolean(this.repoUrl) || Boolean(updateFrom), (el) => el.child(line()))
      .when(Boolean(url || this.repoUrl), (el) =>
        el
          .child(item("github", "Open on GitHub", () => exec("open", [url || this.repoUrl]), ICON("external-link")))
          .child(
            item(
              "github-copy",
              "Copy GitHub URL",
              (cx) => {
                cx.write_to_clipboard(url || this.repoUrl);
                notify({ title: "Copied the GitHub URL", body: url || this.repoUrl, level: "success", timeout: 2000 });
              },
              "mods/reviews/assets/link.svg",
            ),
          ),
      )
      .when(Boolean(updateFrom), (el) =>
        el.child(
          item(
            "update-base",
            "Update branch",
            () => {
              const space = spaces().find((s) => s.id === id);
              if (space) this.sendToClaude(space, updateBranchCommand(updateFrom));
            },
            "mods/workspace-chrome/branch.svg",
          ),
        ),
      )
      .when(open && Boolean(p.menu.entry?.pr?.isDraft), (el) =>
        el.child(
          item("ready", "Ready for review", () => request({ kind: "ready", entry: p.menu.entry }), ICON("pr-open")),
        ),
      )
      .when(p.menu.entry?.pr?.state === "CLOSED", (el) =>
        el.child(
          item(
            "reopen",
            "Reopen pull request",
            () => request({ kind: "reopen", entry: p.menu.entry }),
            ICON("pr-open"),
          ),
        ),
      )
      .when(Boolean(url) || noPr, (el) => el.child(line()).child(label("Automatically")))
      .when(open || noPr, (el) =>
        el.child(
          toggle(
            "autofix",
            "Fix",
            Boolean(map("pr.autoFix")[id]),
            () => {
              const on = !map("pr.autoFix")[id];
              setAutoFix(id, on);
              // Turning it on for a pull request opens the panel on that session, where auto-fix shows what it does.
              if (on && url) {
                setShared("panel.want", { space: id, child: "pull-request", at: Date.now() });
                run("space.select", { id });
                run("layout.select", { stack: "panel-body", child: "pull-request" });
                run("layout.show", { id: "panel" });
              }
            },
            ICON("wrench"),
          ),
        ),
      )
      .when(open && (!p.menu.entry?.pr?.stacked || autoMerge), (el) =>
        el.child(
          toggle(
            "auto-merge",
            "Merge",
            autoMerge,
            () => request({ kind: "automerge", entry: p.menu.entry, on: !autoMerge }),
            ICON("git-merge-queue"),
          ),
        ),
      )
      .when(Boolean(url), (el) =>
        el.child(
          toggle(
            "auto-settle",
            "Settle",
            !noAutoSettle,
            () => {
              const all = { ...map("sessions.noAutoSettle") };
              if (noAutoSettle) delete all[id];
              else all[id] = true;
              setShared("sessions.noAutoSettle", all);
            },
            ICON("check-check"),
          ),
        ),
      )
      .when(sections.length > 0 || Boolean(membership[id]), (el) => el.child(line()))
      .when(sections.length > 0, (el) =>
        el
          .child(label("Move to section"))
          .children(
            sections
              .filter((s) => membership[id] !== s.id)
              .map((s) => item(`move-${s.id}`, s.name, () => moveTo(id, s.id), "mods/workspace-chrome/layers.svg")),
          ),
      )
      .when(Boolean(membership[id]), (el) =>
        el.child(item("unsection", "Remove from section", () => moveTo(id, null), "mods/workspace-chrome/minus.svg")),
      )
      .child(line())
      .child(item("rename", "Rename", () => run("space.rename", { id }), "mods/workspace-chrome/square-pen.svg"))
      .child(
        item(
          "remove",
          "Remove",
          () => {
            // A session in its own worktree also deletes that worktree and its conversation. The list checks the worktree
            // first and asks, naming what would be lost; the dialog runs sessions.remove-confirmed.
            const e = p.menu.entry;
            const worktree = Boolean(e?.top && e?.root) && e.top.replace(/\/+$/, "") !== e.root.replace(/\/+$/, "");
            if (worktree) {
              request({ kind: "remove-ask", entry: e });

              return;
            }
            confirmRemove(
              "Remove session?",
              `Herdr closes “${spaces().find((sp) => sp.id === id)?.name ?? "this session"}” and its terminals. The branch and the conversation stay.`,
              "space.close",
              { id, confirmed: true },
            );
          },
          "mods/workspace-chrome/x.svg",
        ),
      );
  }
}

function ICON(name) {
  return `mods/sessions/assets/${name}.svg`;
}

function CHATS_DIR() {
  return `${appHome()}/data/chats`;
}

function CHATS_CWD() {
  return `${CHATS_DIR()}/workspace`;
}

function isChatSpace(s) {
  return s.folder === CHATS_CWD() || Object.values(map("chats.space")).includes(s.id);
}

// Chats and older Firehouse spaces run in folders under data/. They are not repos, so session lists skip them.
function isSideSpace(s) {
  return isChatSpace(s) || String(s.folder ?? "").startsWith(`${appHome()}/data/`);
}

// The pull requests the Reviews list counts as waiting: not drafts, unless assigned to you, not reviewed, not snoozed,
// and not one assigned to you that you approved.
// The header dot and tooltip use it.
function reviewsWaiting() {
  const settled = map("reviews.settled");
  const snoozed = map("reviews.snoozed");
  // Pull requests you only commented on count once someone replied, as in the Reviews list.
  const commented = Object.values(settled).filter((e) => e.reason === "commented" && (e.replied || e.again)).length;

  return (
    commented +
    (shared("reviews.list")?.items ?? []).filter(
      (pr) =>
        (!pr.isDraft || pr.assigned) &&
        !(pr.assigned && pr.reviews?.some((v) => v.author === shared("reviews.list")?.me && v.state === "APPROVED")) &&
        !settled[pr.url] &&
        !(
          (snoozed[pr.url]?.until ?? 0) > Date.now() &&
          (!snoozed[pr.url]?.head || snoozed[pr.url].head === pr.headRefOid)
        ),
    ).length
  );
}
function snoozeStore(menu, until) {
  const all = { ...map(menu.store) };
  delete all[menu.id];
  if (until) all[menu.id] = { ...menu.extra, until };
  setShared(menu.store, all);
}

function prInterval() {
  const rate = shared("github.rateLimit");
  if (!rate || Date.parse(rate.resetAt) < Date.now()) return PR_FRESH_MS;

  return rate.remaining < 100 ? 120000 : rate.remaining < 500 ? 30000 : PR_FRESH_MS;
}
// What auto-fix decided for a session on its last pass, so the panel and the sidebar can say why it waits.
// pr.autoFixWhy: { [space id]: { state: "watching" | "waiting" | "fixing", text, at } }.
// pr.autoFixRounds: { [space id]: the last 5 rounds, newest first: { at, what, result?, done? } }.
function setFixWhy(id, state, text) {
  const all = { ...shared("pr.autoFixWhy") };
  if (all[id]?.state === state && all[id]?.text === text) {
    all[id] = { ...all[id], at: Date.now() };
  } else all[id] = { state, text, at: Date.now() };
  setShared("pr.autoFixWhy", all);
}
function addFixRound(id, what) {
  const all = { ...shared("pr.autoFixRounds") };
  all[id] = [{ at: Date.now(), what }, ...(all[id] ?? [])].slice(0, 5);
  setShared("pr.autoFixRounds", all);
}
function endFixRound(id, result, needsYou) {
  const all = { ...shared("pr.autoFixRounds") };
  const [last, ...rest] = all[id] ?? [];
  if (!last || last.done) return;
  all[id] = [{ ...last, result, done: Date.now(), needsYou: Boolean(needsYou) }, ...rest];
  setShared("pr.autoFixRounds", all);
}

function failedCheck(e) {
  if (e.__typename === "StatusContext") return !["SUCCESS", "PENDING", "EXPECTED"].includes(e.state);

  return e.status === "COMPLETED" && !["SUCCESS", "NEUTRAL", "SKIPPED", "CANCELLED", "STALE"].includes(e.conclusion);
}

function isReviewBot(author) {
  return author?.__typename === "Bot";
}

function AUTOFIX_DIR() {
  return `${appHome()}/data/autofix`;
}
async function requiredChecks(repo, base, cwd, on) {
  const key = `${repo}@${base}`;
  const cached = requiredCache[key];
  if (cached && Date.now() - cached.at < 6 * 60 * 60000) return cached.names;
  const r = await exec("gh", ["api", `repos/${repo}/rules/branches/${encodeURIComponent(base)}`], { cwd, on }).catch(
    () => null,
  );
  const names =
    r?.code === 0
      ? JSON.parse(r.stdout)
          .filter((x) => x.type === "required_status_checks")
          .flatMap((x) => (x.parameters?.required_status_checks ?? []).map((c) => c.context))
      : [];
  requiredCache[key] = { names: [...new Set(names)], at: Date.now() };

  return requiredCache[key].names;
}

async function autoFixState(cwd, on) {
  const r = await exec(
    "gh",
    ["pr", "view", "--json", "number,url,state,isDraft,headRefOid,baseRefName,mergeable,statusCheckRollup"],
    { cwd, on },
  );
  // No pull request yet is not an error: auto-fix can be on and wait for one.
  if (r.code !== 0) return /no pull requests found/i.test(r.stderr ?? "") ? { state: "NONE" } : null;
  const view = JSON.parse(r.stdout);
  const latest = new Map();
  for (const e of view.statusCheckRollup ?? []) {
    const key = e.__typename === "StatusContext" ? `status:${e.context}` : `${e.workflowName ?? ""}:${e.name}`;
    const current = latest.get(key);
    if (!current || (e.startedAt ?? "") >= (current.startedAt ?? "")) latest.set(key, e);
  }
  const [, owner, name, number] = view.url.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/) ?? [];
  const required = await requiredChecks(`${owner}/${name}`, view.baseRefName, cwd, on);
  const failedEntries = [...latest.entries()].filter(([, e]) => failedCheck(e));
  const requiredFailing = failedEntries
    .filter(([, e]) => required.includes(e.name ?? e.context))
    .map(([, e]) => e.name ?? e.context);
  const counted = required.length && !requiredFailing.length ? [] : failedEntries;
  const failing = counted.map(([key, e]) => ({
    key: `${view.headRefOid}:${key}`,
    line: `- ${e.workflowName ? `${e.workflowName} / ` : ""}${e.name ?? e.context}${required.includes(e.name ?? e.context) ? " (required)" : ""}${(e.detailsUrl ?? e.targetUrl) ? ` (${e.detailsUrl ?? e.targetUrl})` : ""}`,
  }));
  const requiredPending = required.length
    ? [...latest.values()].some(
        (e) =>
          required.includes(e.name ?? e.context) &&
          (e.__typename === "StatusContext"
            ? e.state === "PENDING" || e.state === "EXPECTED"
            : e.status !== "COMPLETED"),
      )
    : null;
  const pending = [...latest.values()].some((e) =>
    e.__typename === "StatusContext" ? e.state === "PENDING" || e.state === "EXPECTED" : e.status !== "COMPLETED",
  );
  let threads = [];
  let unresolved = null;
  let disliked = [];
  const g = await exec(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      `query=${THREADS}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
    ],
    { cwd, on },
  ).catch(() => null);
  if (g?.code === 0) {
    const data = JSON.parse(g.stdout).data;
    const me = data.viewer.login;
    unresolved = data.repository.pullRequest.reviewThreads.nodes.filter((thread) => !thread.isResolved).length;
    disliked = data.repository.pullRequest.reviewThreads.nodes.flatMap((thread) =>
      thread.comments.nodes
        .filter((c) => c.author?.login === me && AGENT_REPLY.test(c.body ?? ""))
        .flatMap((c) =>
          (c.reactions?.nodes ?? [])
            .filter((x) => x.content === "THUMBS_DOWN" && x.user?.login && x.user.login !== me)
            .map((x) => ({ key: `dislike:${c.id}:${x.user.login}`, by: x.user.login, url: c.url })),
        ),
    );
    threads = data.repository.pullRequest.reviewThreads.nodes.flatMap((thread) => {
      const all = thread.comments.nodes;
      const first = all[0];
      if (thread.isResolved || !first) return [];
      const login = first.author?.login ?? "ghost";
      const origin =
        login === me
          ? "author"
          : isReviewBot(first.author)
            ? "bot"
            : MEMBER.includes(first.authorAssociation)
              ? "human"
              : null;
      if (!origin) return [];
      const reactions = (first.reactions?.nodes ?? []).filter((x) => x.user?.login === me).map((x) => x.content);
      if (reactions.includes("THUMBS_DOWN") || reactions.includes("CONFUSED")) return [];
      const reply =
        all
          .slice(1)
          .reverse()
          .find((c) => c.author?.login === me && !AGENT_REPLY.test(c.body ?? "")) ?? null;
      const last = all[all.length - 1];
      if (origin !== "author" && last.author?.login === me && (!reply || last.id !== reply.id)) return [];
      const signal =
        origin === "author"
          ? "the author's own comment"
          : reply
            ? `the author's reply: ${reply.body.replace(/\s+/g, " ").slice(0, 300)}`
            : reactions.includes("THUMBS_UP")
              ? "the author's 👍"
              : null;

      return [
        {
          key: `${thread.id}:${last.id}`,
          thread: thread.id,
          comment: first.id,
          origin,
          author: login,
          path: thread.path,
          line: thread.line,
          body: first.body,
          url: first.url,
          signal,
        },
      ];
    });
    for (const review of data.repository.pullRequest.reviews?.nodes ?? []) {
      const login = review.author?.login ?? "ghost";
      const body = (review.body ?? "").replace(/\n-{3,}\n_Was this review helpful[\s\S]*$/, "").trim();
      if (!body || login === me || review.state === "APPROVED" || review.state === "DISMISSED") continue;
      const origin = isReviewBot(review.author) ? "bot" : MEMBER.includes(review.authorAssociation) ? "human" : null;
      if (!origin) continue;
      if (origin === "bot" && !/\*\*(🔴|🟡|💬|🟣)/u.test(body)) continue;
      const reactions = (review.reactions?.nodes ?? []).filter((x) => x.user?.login === me).map((x) => x.content);
      if (reactions.length) continue;
      threads.push({
        key: `review:${review.id}`,
        review: review.id,
        origin,
        author: login,
        body,
        url: review.url,
        signal: null,
      });
    }
  }
  const conflict = view.mergeable === "CONFLICTING";
  const readyForReview =
    view.isDraft &&
    !conflict &&
    !failing.length &&
    !(requiredPending ?? pending) &&
    latest.size > 0 &&
    unresolved === 0;

  return { ...view, failing, requiredFailing, threads, disliked, conflict, readyForReview, pending };
}

function autoFixPrompt(state, parts) {
  const out = [`/firehouse-pr-autofix Auto-fix round for PR #${state.number} (${state.url}).`];
  if (parts.conflict) out.push(`Merge conflicts with ${state.baseRefName}.`);
  if (parts.checks.length)
    out.push(
      [
        `Failing checks on ${state.headRefOid.slice(0, 8)}:`,
        ...parts.checks.map((c) => c.line),
        ...(state.requiredFailing?.length
          ? [
              `Required checks that fail: ${state.requiredFailing.join(", ")}. Fix only what makes these fail. Checks that are not required may fail on their own; leave them alone.`,
            ]
          : []),
      ].join("\n"),
    );
  if (parts.threads.length)
    out.push(
      [
        `Review comments (${parts.threads.length}):`,
        ...parts.threads.flatMap((t) => [
          t.review
            ? `- [${t.origin}] review summary by @${t.author} — ${t.url} (review ${t.review})`
            : `- [${t.origin}] @${t.author}${t.path ? ` on ${t.path}${t.line ? `:${t.line}` : ""}` : ""} — ${t.url} (thread ${t.thread}, first comment ${t.comment})${t.signal ? ` — ${t.signal}` : ""}`,
          ...t.body
            .slice(0, 1200)
            .split("\n")
            .map((l) => `  > ${l}`),
        ]),
      ].join("\n"),
    );

  return out.join("\n\n");
}

function setAutoFix(id, on) {
  const all = { ...map("pr.autoFix") };
  // kick: run the first round as soon as Claude is idle, even while you look at the session.
  if (on) all[id] = { handled: [], rounds: 0, kick: true };
  else delete all[id];
  setShared("pr.autoFix", all);
  const status = { ...map("pr.autoFixStatus") };
  delete status[id];
  setShared("pr.autoFixStatus", status);
}
function inLayout(id) {
  const find = (node) => (node?.id === id ? node : (node?.children ?? []).map(find).find(Boolean));

  return Boolean(find(layout()));
}
function sidebarList() {
  const find = (node, id) => (node?.id === id ? node : (node?.children ?? []).map((c) => find(c, id)).find(Boolean));

  return find(layout(), "sidebar-lists")?.active ?? "sessions";
}
function listVisible() {
  const find = (node, id) => (node?.id === id ? node : (node?.children ?? []).map((c) => find(c, id)).find(Boolean));
  const lists = find(layout(), "sidebar-lists");

  return !lists || lists.type !== "stack" || (lists.active ?? "sessions") === "sessions";
}

function extensions() {
  return [...(shared("sidebar.extensions") ?? [])].sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
}
async function loadExtensions() {
  const r = await exec("sh", [
    "-c",
    'for f in "$1"/mods/*/sidebar.json; do [ -f "$f" ] && { printf "%s\\n" "$f"; cat "$f"; printf "\\n\\036\\n"; }; done',
    "sh",
    appHome(),
  ]).catch(() => null);
  const list = [];
  for (const chunk of (r?.stdout ?? "").split("\u001e")) {
    const text = chunk.trim();
    if (!text) continue;
    const newline = text.indexOf("\n");
    try {
      list.push(JSON.parse(text.slice(newline + 1)));
    } catch {}
  }
  if (JSON.stringify(list) !== JSON.stringify(shared("sidebar.extensions") ?? []))
    setShared("sidebar.extensions", list);
}

function autoNotify(n) {
  return conf().autoToasts ? notify(n) : null;
}

// Herdr's confirm dialog has a fixed height, so it grows with its text: 180px holds 3 lines of about 52 characters.
function confirmHeight(detail) {
  return (
    114 +
    22 *
      Math.max(
        3,
        String(detail ?? "")
          .split("\n")
          .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 52)), 0),
      )
  );
}

function confirmRemove(title, detail, name, args = {}) {
  return openOverlay({
    mod: "confirm",
    kind: "dialog",
    width: 420,
    height: confirmHeight(detail),
    props: { title, detail, command: { name, args } },
  });
}

function dayAt(days, hour, minute = 0) {
  const d = new Date();

  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, hour, minute).getTime();
}

function snoozeHint(until) {
  const d = new Date(until);
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  const days = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(new Date().toDateString())) / 86400000,
  );
  if (days === 0) return time;
  if (days === 1) return `tomorrow ${time}`;

  return `${DAY_NAMES[d.getDay()].slice(0, 3)} ${time}`;
}

function base(path) {
  return (path ?? "").replace(/\/+$/, "").split("/").pop() || "~";
}

function byName(a, b) {
  return a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
}

function map(key) {
  return shared(key) ?? {};
}

function newId() {
  return Math.random().toString(36).slice(2, 10);
}

function fallbackSlug(text) {
  const words = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w && !FILLER.has(w));

  return words.slice(0, 4).join("-").slice(0, 40).replace(/-+$/, "") || "session";
}

// Claude Code's own default model and effort: ANTHROPIC_MODEL, then model and effortLevel in ~/.claude/settings.json.
// The model shows as a name like "Opus 5.5". Effort is null when Claude picks it.
async function claudeDefaults() {
  const settings = JSON.parse((await readTextFile(`${home()}/.claude/settings.json`).catch(() => null)) ?? "{}");
  const env = await shellRun('printf %s "$ANTHROPIC_MODEL"', []).catch(() => null);
  const id = env?.stdout?.trim() || settings.model || null;
  const m = id?.match(/(opus|sonnet|haiku|fable)(?:-(\d+)(?:-(\d+))?)?/i);
  const model = m
    ? `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()}${m[2] ? ` ${m[2]}${m[3] && m[3].length < 3 ? `.${m[3]}` : ""}` : ""}`
    : id;

  return { model, effort: settings.effortLevel ?? null };
}

async function shellRun(script, args) {
  const shell = await exec("sh", [
    "-c",
    "dscl . -read \"/Users/$USER\" UserShell 2>/dev/null | awk '{print $2}'",
  ]).catch(() => null);

  return exec(shell?.stdout.trim() || "/bin/zsh", ["-ilc", script, "sh", ...args]);
}
function keyOf(action) {
  return keys().find((k) => k.action === action || k.action.startsWith(`${action}:`))?.keys ?? null;
}
function prettyKey(combo) {
  const parts = combo.split(" ")[0].split("-");
  const key = parts.pop();
  const mods = Object.keys(KEY_MODIFIERS)
    .filter((m) => parts.includes(m))
    .map((m) => KEY_MODIFIERS[m])
    .join("");

  return (
    mods +
    ({ up: "↑", down: "↓", left: "←", right: "→", enter: "↵", escape: "Esc", "/": "/", ",": "," }[key] ??
      key.toUpperCase())
  );
}

function keyLabel(action) {
  return keyOf(action) ? prettyKey(keyOf(action)) : null;
}

// "Label (⇧⌘N)" with the key keys.json binds to action, or the label alone when none.
function withKey(text, action) {
  return keyLabel(action) ? `${text} (${keyLabel(action)})` : text;
}

function SKILLS_DIR() {
  return `${home()}/.claude/skills`;
}

async function branchSlug(text, folder) {
  const repo = base(folder)
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  try {
    const answer = await quickAsk(
      AGENTS[newSessionAgent()],
      `${BRANCH_PROMPT}\n\n<request>\n${text.slice(0, 1600)}\n</request>\n\nBranch:`,
      quickFlagsFor(newSessionAgent()),
      shellRun,
    );
    const slug = answer
      ? answer
          .split("\n")
          .pop()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
      : "";
    const words = slug.split("-").filter((w) => w && !repo.includes(w));
    if (words.length && words.length <= 7 && slug.length <= 48) return words.join("-");
  } catch {}

  return fallbackSlug(text);
}

async function ensureStartScript() {
  const dir = `${appHome()}/data/new-session`;
  await exec("mkdir", ["-p", dir]);
  const scriptPath = `${dir}/start.sh`;
  const current = await readTextFile(scriptPath).catch(() => null);
  if (current !== START_SCRIPT) await writeTextFile(scriptPath, START_SCRIPT, current);
  // The script that creates an opencode session with its model, effort and note, before the start script opens it.
  const sessionScript = `${dir}/opencode-session.sh`;
  const currentSession = await readTextFile(sessionScript).catch(() => null);
  if (currentSession !== OPENCODE_SESSION_SCRIPT)
    await writeTextFile(sessionScript, OPENCODE_SESSION_SCRIPT, currentSession);

  return { dir, scriptPath, sessionScript };
}

function SPINOFF_DIR() {
  return `${appHome()}/data/spinoff`;
}

async function spinOff(req) {
  const cwd = (req.cwd ?? "").replace(/\/+$/, "");
  const brief = (req.brief ?? "").trim();
  if (!cwd || !brief) throw new Error("A spin-off needs the source folder (cwd) and a brief.");
  const common = await exec("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.code !== 0) throw new Error(`${cwd} is not in a git repo.`);
  const root = common.stdout.trim().replace(/\/\.git\/?$/, "");
  const current = (await exec("git", ["-C", cwd, "branch", "--show-current"])).stdout.trim();
  const stack = req.base === "stack" && current ? current : "";
  const ps = panes();
  const source = spaces().find((sp) => place(sp, ps).replace(/\/+$/, "") === cwd) ?? null;
  const sourceName = source?.name ?? base(cwd);
  const name = sessionName(req.title || brief);
  const branch = `${conf().branchPrefix}${await branchSlug(name, root)}-${Math.random().toString(16).slice(2, 6)}`;
  const note = [
    `This session was spun off from the session "${sourceName}" (worktree ${cwd}). You work in a new worktree (your current folder) on branch ${branch}, based on ${stack || "the default branch"}.`,
    `Do not edit files in ${cwd}: it belongs to the other session.`,
    stack ? `If you open a pull request, use ${stack} as its base branch.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const { dir, scriptPath, sessionScript } = await ensureStartScript();
  const messagePath = `${dir}/${newId()}.txt`;
  await writeTextFile(messagePath, brief, null);
  const previous = spaces().find((sp) => sp.active)?.id ?? null;
  const focus = Boolean(shared("focus.on")) || Boolean(source && map("focus.starred")[source.id]);
  setShared("sessions.pending", [
    ...(shared("sessions.pending") ?? []),
    {
      name,
      section: source ? (map("sessions.membership")[source.id] ?? null) : null,
      focus,
      where: `${messagePath}.dir`,
      at: Date.now(),
    },
  ]);
  // The new session uses the agent of the session it comes from.
  const agent = source ? agentOf(source.id) : AGENTS[newSessionAgent()];
  const session = agent.newSessionId();
  setShared(
    "sessions.pending",
    (shared("sessions.pending") ?? []).map((p) =>
      p.where === `${messagePath}.dir` ? { ...p, agent: agent.id, claude: session } : p,
    ),
  );
  const argv = agent.start({ mode: req.mode || "auto", note: agent.id === "claude" ? note : null, session });
  const pre = await startArgs(agent, { dir, sessionScript, session, note: agent.id === "claude" ? null : note });
  run("space.new", {
    name,
    folder: root,
    machine: source?.machine ?? "",
    argv: ["env", `HERDR_BASE=${stack}`, ...pre.slice(1), "sh", scriptPath, root, branch, messagePath, "1", ...argv],
  });
  if (previous) run("space.select", { id: previous });
  autoNotify({
    title: `Spun off “${name}”`,
    body: stack ? `${branch}, stacked on ${stack}` : branch,
    level: "success",
    timeout: 5000,
  });
}

function sessionName(text) {
  const line = text.split("\n")[0].trim();

  return line.length > 48 ? `${line.slice(0, 47).trimEnd()}…` : line;
}

// The agent for new sessions, from the codingAgent setting.
function newSessionAgent() {
  return defaultAgent(conf().codingAgent);
}

// The flags of a quick question: Claude Code's quick model and effort, or opencode's quick model.
function quickFlagsFor(id) {
  if (id !== "opencode") return quickFlags();
  const model = conf().opencodeQuickModel || installedAgents().opencodeQuick;

  return model ? ["--model", `${model}${conf().opencodeQuickEffort ? `#${conf().opencodeQuickEffort}` : ""}`] : [];
}
// What goes before the start script: how it hands the first message to the agent, and the agent's first step, such
// as creating an opencode session with its model, effort and note. The note goes in a file next to the message.
async function startArgs(agent, { dir, sessionScript, session, model, effort, note }) {
  let notePath = "";
  if (note && agent.setup) {
    notePath = `${dir}/${newId()}.note`;
    await writeTextFile(notePath, note, null);
  }
  const setup = agent.setup ? agent.setup({ script: sessionScript, session, model, effort, notePath }) : "";
  const vars = [...(agent.promptFlag ? [`PROMPT_FLAG=${agent.promptFlag}`] : []), ...(setup ? [`SETUP=${setup}`] : [])];

  return vars.length ? ["env", ...vars] : [];
}

// The conversation of a session in cwd: Claude Code's newest in ~/.claude/projects, or opencode's newest session there.
async function conversationFor(agentId, cwd) {
  if (agentId !== "opencode") return latestConversation(cwd);
  const r = await shellRun('cd "$1" && opencode session list --format json -n 1', [cwd]).catch(() => null);
  try {
    return r?.code === 0 ? (JSON.parse(r.stdout)[0]?.id ?? null) : null;
  } catch {
    return null;
  }
}

// Deletes a conversation, once nothing uses it.
async function deleteConversation(agentId, cwd, id) {
  if (!id) return;
  if (agentId === "opencode") {
    await shellRun('opencode session delete "$1" >/dev/null 2>&1', [id]).catch(() => null);

    return;
  }
  const dir = `${home()}/.claude/projects/${cwd.replace(/\/+$/, "").replace(/[^A-Za-z0-9]/g, "-")}`;
  await exec("rm", ["-rf", `${dir}/${id}.jsonl`, `${dir}/${id}`]).catch(() => null);
  await exec("rmdir", [dir]).catch(() => null);
}

// Which agents are installed, checked in a login shell, so the PATH is the one the sessions get. For opencode it also
// picks a small model for quick questions, from the models it lists.
async function checkAgents() {
  const found = {};
  for (const id of AGENT_ORDER)
    found[id] = (await shellRun(`command -v ${AGENTS[id].bin} >/dev/null 2>&1`, []).catch(() => null))?.code === 0;
  if (found.opencode) {
    // The models with their names and effort levels, which opencode calls variants, and its default model.
    // The model list is long, about 12 KB with each effort's settings, so it goes through a file, not the command output.
    const listFile = `${appHome()}/data/opencode-models.json`;
    await shellRun('opencode api GET /api/model > "$1" 2>/dev/null', [listFile]).catch(() => null);
    const list = await readTextFile(listFile).catch(() => null);
    const d = await shellRun("opencode api GET /api/model/default 2>/dev/null", []).catch(() => null);
    let models = [];
    let fallback = null;
    try {
      models = (JSON.parse(list || "{}").data ?? []).map((m) => ({
        ref: `${m.providerID}/${m.id}`,
        name: m.name || m.id,
        efforts: (m.variants ?? []).map((v) => v.id).filter((v) => v && v !== "none"),
      }));
    } catch {}
    try {
      const m = JSON.parse(d?.stdout || "{}").data;
      if (m) fallback = { ref: `${m.providerID}/${m.id}`, name: m.name || m.id };
    } catch {}
    found.opencodeModels = models;
    found.opencodeDefault = fallback;
    found.opencodeQuick = models.find((m) => /haiku|mini|flash|small|lite/i.test(m.name))?.ref ?? null;
  }
  setInstalledAgents(found);

  return found;
}

async function latestConversation(cwd) {
  const dir = `${home()}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, "-")}`;
  const r = await exec("sh", ["-c", 'ls -t "$1"/*.jsonl 2>/dev/null | head -1', "sh", dir]).catch(() => null);
  const file = r?.code === 0 ? r.stdout.trim() : "";

  return file ? base(file).replace(/\.jsonl$/, "") : null;
}

async function firstStartSinceBoot(key) {
  const r = await exec("sysctl", ["-n", "kern.boottime"]).catch(() => null);
  const boot = r?.stdout.match(/sec = (\d+)/)?.[1];
  if (!boot) return false;
  const seen = shared(key);
  if (seen === boot) return false;
  setShared(key, boot);

  return seen != null;
}

function settledDays() {
  return conf().settledDays;
}

function allSettled() {
  return shared("sessions.archive") ?? [];
}

function expired(entry) {
  return Date.now() - entry.settledAt >= settledDays() * 24 * 60 * 60 * 1000;
}

function archived() {
  return allSettled().filter((entry) => !expired(entry) || entry.kept);
}

async function cleanUpSettled(entry, force = false) {
  const cwd = (entry.cwd ?? "").replace(/\/+$/, "");
  const exists = cwd ? (await exec("test", ["-d", cwd]).catch(() => null))?.code === 0 : false;
  if (exists) {
    const dirs = await exec("git", [
      "-C",
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--git-dir",
      "--git-common-dir",
    ]).catch(() => null);
    if (dirs?.code === 0) {
      const [dir, common] = dirs.stdout.trim().split("\n");
      if (dir !== common) {
        if (!force && (await exec("git", ["-C", cwd, "status", "--porcelain"])).stdout.trim())
          return "uncommitted changes";
        if (
          !force &&
          (await exec("git", ["-C", cwd, "log", "--oneline", "-n", "1", "HEAD", "--not", "--remotes"])).stdout.trim()
        )
          return "commits that are not on GitHub";
        // Worktrunk removes it, as it created it: its pre-remove and post-remove hooks run, --reap stops dev servers and
        // watchers left in the worktree, and a merged branch is deleted while an unmerged one stays. Without wt, git does it.
        const repo = common.replace(/\/\.git\/?$/, "");
        const viaWt = await shellRun('command wt "$@"', [
          "-C",
          repo,
          "remove",
          cwd,
          "--foreground",
          "--reap",
          "-y",
          ...(force ? ["--force"] : []),
        ]).catch(() => null);
        if (viaWt?.code !== 0) {
          const removed = await exec("git", [
            "-C",
            repo,
            "worktree",
            "remove",
            ...(force ? ["--force", "--force"] : []),
            cwd,
          ]);
          if (removed.code !== 0)
            return (
              (removed.stderr || removed.stdout || viaWt?.stderr || "").trim().split("\n")[0] ||
              "git worktree remove failed"
            );
        }
      }
    }
  }
  if (entry.claude && cwd) {
    const live = map("sessions.claude");
    const inUse =
      spaces().some((sp) => live[sp.id] === entry.claude) ||
      allSettled().some((other) => other.key !== entry.key && other.claude === entry.claude && !expired(other));
    if (!inUse) await deleteConversation(entry.agent ?? "claude", cwd, entry.claude);
  }

  return null;
}

async function forgetSettled(entry, force = false) {
  const kept = await cleanUpSettled(entry, force);
  if (kept) {
    setShared(
      "sessions.archive",
      allSettled().map((other) => (other.key === entry.key ? { ...other, kept } : other)),
    );

    return kept;
  }
  setShared(
    "sessions.archive",
    allSettled().filter((other) => other.key !== entry.key),
  );

  return null;
}

async function queueState(url, cwd, machine) {
  const [, owner, name, number] = url.match(PR_LINK) ?? [];
  const r = await exec(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      `query=${PR_QUEUE}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
    ],
    { cwd, on: machine ?? undefined },
  );
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
  const pr = JSON.parse(r.stdout).data.repository.pullRequest;
  const base = pr.repository?.defaultBranchRef?.name;

  return {
    ...pr,
    checks: pr.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
    stacked: Boolean(base) && pr.baseRefName !== base,
    defaultBranch: base,
  };
}

function autoFixBusy(id) {
  const config = map("pr.autoFix")[id];
  if (!config) return false;
  if (config.paused) return true;
  const status = map("pr.autoFixStatus")[id];
  if (status?.state === "needs_you") return true;

  return Boolean(config.round) && (!status || status.at < config.round.at);
}

function mergeWaiting(id) {
  return map("pr.mergeWhenReady")[id] ?? null;
}

// The GitHub page of a git remote URL, in https, ssh or git@ form, or null for other hosts.
function githubUrl(remote) {
  const m = remote.match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/);

  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

// Reopens the session's closed pull request, from the right-click menu.
async function reopenNow(entry) {
  const url = entry.pr?.url;
  if (!url) return;
  const r = await exec("gh", ["pr", "reopen", url], { cwd: entry.cwd, on: entry.machine ?? undefined });
  if (r.code !== 0) throw new Error(((r.stderr || r.stdout) ?? "").trim() || "gh pr reopen failed");
  const prs = { ...map("sessions.prs") };
  for (const [key, value] of Object.entries(prs))
    if (value?.pr?.url === url) prs[key] = { ...value, pr: { ...value.pr, state: "OPEN" } };
  setShared("sessions.prs", prs);
}

// Marks the session's draft pull request ready for review, from the right-click menu.
async function markReadyNow(entry) {
  const url = entry.pr?.url;
  if (!url) return;
  const r = await exec("gh", ["pr", "ready", url], { cwd: entry.cwd, on: entry.machine ?? undefined });
  if (r.code !== 0) throw new Error(((r.stderr || r.stdout) ?? "").trim() || "gh pr ready failed");
  const prs = { ...map("sessions.prs") };
  for (const [key, value] of Object.entries(prs))
    if (value?.pr?.url === url) prs[key] = { ...value, pr: { ...value.pr, isDraft: false } };
  setShared("sessions.prs", prs);
}

async function setAutoMerge(entry, on) {
  const url = entry.pr?.url;
  if (!url) return;
  const gh = (args) => exec("gh", args, { cwd: entry.cwd, on: entry.machine ?? undefined });
  const waiting = { ...map("pr.mergeWhenReady") };
  if (!on) {
    if (waiting[entry.id]) {
      delete waiting[entry.id];
      setShared("pr.mergeWhenReady", waiting);
    }
    clearQueueSnooze(entry.id);
    if (entry.pr?.autoMergeRequest) await gh(["pr", "merge", url, "--disable-auto"]);
  } else {
    const pr = await queueState(url, entry.cwd, entry.machine);
    if (pr.stacked)
      throw new Error(
        `This PR is stacked on ${pr.baseRefName}. Merge when ready works only for PRs based on ${pr.defaultBranch}. Merge the PR below it first.`,
      );
    if (pr.isMergeQueueEnabled) {
      waiting[entry.id] = { url, cwd: entry.cwd, machine: entry.machine ?? null, state: "waiting", at: Date.now() };
      setShared("pr.mergeWhenReady", waiting);

      return;
    }
    // No merge queue: Firehouse merges it itself, in your merge hours, instead of GitHub auto-merge at any hour.
    const method = (
      (await gh(["repo", "view", "--json", "viewerDefaultMergeMethod", "--jq", ".viewerDefaultMergeMethod"])).stdout ??
      ""
    ).trim();
    waiting[entry.id] = {
      url,
      cwd: entry.cwd,
      machine: entry.machine ?? null,
      state: "waiting",
      direct: true,
      method,
      at: Date.now(),
    };
    setShared("pr.mergeWhenReady", waiting);

    return;
  }
  const prs = { ...map("sessions.prs") };
  for (const [key, value] of Object.entries(prs))
    if (value?.pr?.url === url)
      prs[key] = {
        ...value,
        pr: { ...value.pr, autoMergeRequest: on ? { enabledAt: new Date().toISOString() } : null },
      };
  setShared("sessions.prs", prs);
}

function request(job) {
  setShared("sessions.requests", [...(shared("sessions.requests") ?? []), { ...job, at: Date.now() }]);
  run("sessions.requests");
}

async function settleSession(entry) {
  const agent = agentOf(entry.id);
  const claude = map("sessions.claude")[entry.id] ?? (await conversationFor(agent.id, entry.cwd));
  const pr = entry.pr
    ? {
        number: entry.pr.number,
        title: entry.pr.title,
        state: entry.pr.state,
        isDraft: entry.pr.isDraft,
        url: entry.pr.url,
      }
    : null;
  setShared("sessions.archive", [
    {
      key: newId(),
      name: entry.name,
      folderKey: entry.folderKey,
      cwd: entry.cwd,
      branch: entry.branch ?? null,
      pr,
      claude,
      agent: agent.id,
      section: map("sessions.membership")[entry.id] ?? null,
      focused: Boolean(map("focus.starred")[entry.id]),
      settledAt: Date.now(),
    },
    ...archived(),
  ]);
  run("space.close", { id: entry.id, confirmed: true });
}

function restoreSession(entry) {
  setShared(
    "sessions.archive",
    allSettled().filter((other) => other.key !== entry.key),
  );
  const agent = AGENTS[entry.agent] ?? AGENTS.claude;
  setShared("sessions.pending", [
    ...(shared("sessions.pending") ?? []),
    {
      name: entry.name,
      section: entry.section,
      focus: entry.focused,
      claude: entry.claude,
      agent: agent.id,
      at: Date.now(),
    },
  ]);
  run("space.new", { name: entry.name, folder: entry.cwd, argv: agent.resume(entry.claude) });
}

function mainCheckoutNote(repo) {
  return `You are working in the main checkout of ${repo}, which must stay on its default branch (main or master). Do not create, switch or check out branches here: no git checkout, git switch, git worktree or gh pr checkout in this folder. If the work needs a branch, stop and ask the developer to start a new worktree session for it instead.`;
}

function claudePane(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((t) => t.id));

  return ps.find((p) => tabs.has(p.tab) && p.terminal && isAgentPane(p));
}

function place(s, ps) {
  const saved = map("sessions.repoOf")[s.id];
  if (saved) return saved;
  const tabs = new Set((s.tabs ?? []).map((t) => t.id));

  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || home();
}

function age(iso) {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;

  return d < 3600
    ? `${Math.max(1, Math.round(d / 60))}m`
    : d < 86400
      ? `${Math.round(d / 3600)}h`
      : d < 86400 * 60
        ? `${Math.round(d / 86400)}d`
        : `${Math.round(d / 86400 / 30)}mo`;
}

// The word before snoozeLabel: "while queued" for the merge queue snooze, "until ..." for the rest.
function snoozeWord(id) {
  return map("focus.untilQueue")[id] ? "while" : "until";
}

function snoozeLabel(id) {
  return map("focus.untilReview")[id]
    ? "reviewed"
    : map("focus.untilQueue")[id]
      ? "queued"
      : map("focus.untilNeeded")[id]
        ? "you need me"
        : snoozeHint(map("focus.snoozed")[id]);
}

function pinned(id) {
  return Boolean(map("focus.pinned")[id]);
}

function setPinned(id, on) {
  const all = { ...map("focus.pinned") };
  if (on) all[id] = true;
  else delete all[id];
  setShared("focus.pinned", all);
}

function workingFor(s) {
  const since = (s.tabs ?? []).map((tab) => tab.working_since).filter(Boolean);
  if (!since.length) return "";
  const minutes = Math.max(1, Math.round((Date.now() - Math.min(...since)) / 60000));

  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function star(id, on) {
  const starred = { ...map("focus.starred") };
  if (on) starred[id] = true;
  else delete starred[id];
  setShared("focus.starred", starred);
  if (!on) snooze(id, null);
}

function snoozeSession(id, until) {
  return snooze(id, until);
}
function snooze(id, until) {
  const all = { ...map("focus.snoozed") };
  const review = { ...map("focus.untilReview") };
  delete all[id];
  delete review[id];
  const needed = { ...map("focus.untilNeeded") };
  delete needed[id];
  if (until === "review") review[id] = { baseline: null, at: Date.now() };
  else if (until === "needed") needed[id] = { baseline: null, at: Date.now() };
  else if (until) all[id] = until;
  setShared("focus.snoozed", all);
  setShared("focus.untilReview", review);
  setShared("focus.untilNeeded", needed);
  if (map("focus.untilQueue")[id])
    setShared(
      "focus.untilQueue",
      Object.fromEntries(Object.entries(map("focus.untilQueue")).filter(([key]) => key !== id)),
    );
}

// Snoozes a session while its PR is in the merge queue. A time snooze you set stays as it is.
function queueSnooze(id) {
  if (snoozed(id)) return;
  setShared("focus.untilQueue", { ...map("focus.untilQueue"), [id]: true });
}

function clearQueueSnooze(id) {
  if (!map("focus.untilQueue")[id]) return;
  setShared(
    "focus.untilQueue",
    Object.fromEntries(Object.entries(map("focus.untilQueue")).filter(([key]) => key !== id)),
  );
}

function wakeForYou(id) {
  if (!snoozed(id)) return;
  snooze(id, null);
  const space = spaces().find((sp) => sp.id === id);
  if (shared("focus.on") && !hidden(id) && !space?.active) playSound("blocked");
}

function moveTo(id, sectionId) {
  const membership = { ...map("sessions.membership") };
  if (sectionId) membership[id] = sectionId;
  else delete membership[id];
  setShared("sessions.membership", membership);
}

async function setSounds(enabled) {
  const path = `${appHome()}/settings.json`;
  const text = await readTextFile(path);
  const settings = text ? JSON.parse(text) : {};
  if ((settings.sounds?.enabled ?? true) === enabled) return;
  settings.sounds = { ...settings.sounds, enabled };
  await writeTextFile(path, `${JSON.stringify(settings, null, 2)}\n`, text);
}

// "dark", "light", or "system", which removes the key so Herdr follows macOS. Herdr reloads settings.json live.
async function setAppearance(value) {
  const path = `${appHome()}/settings.json`;
  const text = await readTextFile(path);
  const settings = text ? JSON.parse(text) : {};
  if (value === "system") delete settings.appearance;
  else settings.appearance = value;
  await writeTextFile(path, `${JSON.stringify(settings, null, 2)}\n`, text);
}

async function syncSounds() {
  const before = shared("focus.soundsBefore");
  if (conf().focusMute && shared("focus.on")) {
    if (before == null) {
      const text = await readTextFile(`${appHome()}/settings.json`);
      setShared("focus.soundsBefore", text ? (JSON.parse(text).sounds?.enabled ?? true) : true);
    }
    await setSounds(false);
  } else if (before != null) {
    await setSounds(before);
    setShared("focus.soundsBefore", undefined);
  }
}

async function setFocus(on) {
  setShared("focus.on", on);
  await syncSounds();
}

function prState(pr) {
  if (!pr) return null;
  if (pr.state === "MERGED") return "merged";
  if (pr.state === "CLOSED") return "closed";

  return pr.isDraft ? "draft" : "open";
}

function review(pr, t) {
  if (!pr || pr.state !== "OPEN" || pr.isDraft) return null;
  if (pr.reviewDecision === "APPROVED") return ["Approved", t.done];
  if (pr.reviewDecision === "CHANGES_REQUESTED") return ["Changes requested", t.ansi1];

  return ["Review", t.dim];
}

function sidebarHidden() {
  const find = (node, id) => (node?.id === id ? node : (node?.children ?? []).map((c) => find(c, id)).find(Boolean));

  return Boolean(find(layout(), "sidebar")?.hidden);
}

function openWelcome() {
  return openOverlay({ mod: "sessions", kind: "dialog", width: 620, height: 700, props: { welcome: true } });
}

// Firehouse version and changelog: the repo's VERSION and CHANGELOG.md, installed into ~/.config/herdr-app/firehouse.
function FIREHOUSE_DIR() {
  return `${appHome()}/firehouse`;
}
function newerVersion(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);

  return false;
}
async function readFirehouse() {
  const version = (await readTextFile(`${FIREHOUSE_DIR()}/VERSION`).catch(() => null))?.trim() || null;
  const changelog = await readTextFile(`${FIREHOUSE_DIR()}/CHANGELOG.md`).catch(() => null);

  return { version, changelog };
}

// since: show the entries newer than this version, or all of them when null.
// update: a newer release; the dialog then reads that release's changelog and offers to update.
function openWhatsNew(since = null, update = null) {
  return openOverlay({
    mod: "sessions",
    kind: "dialog",
    width: 560,
    height: 520,
    props: { whatsNew: { since, update } },
  });
}
function updateVersion() {
  const latest = shared("firehouse.latest")?.version;
  const installed = shared("firehouse.seenVersion");

  return latest && installed && newerVersion(latest, installed) ? latest : null;
}

// The gear shows a dot until the person updates or skips this version.
function updateDot() {
  return Boolean(updateVersion()) && shared("firehouse.updateSkipped") !== updateVersion();
}
// The latest release's version, or null when GitHub can't be reached. gh, when logged in, has a far higher
// rate limit than curl without a login, which allows 60 requests an hour for each IP address.
async function checkUpdate() {
  const viaGh = await exec("gh", ["api", "repos/frodsan/firehouse/releases/latest", "-q", ".tag_name"]).catch(
    () => null,
  );
  let tag = viaGh?.code === 0 ? viaGh.stdout.trim() : "";
  if (!tag) {
    const r = await exec("curl", [
      "-fsSL",
      "-H",
      "Accept: application/vnd.github+json",
      "https://api.github.com/repos/frodsan/firehouse/releases/latest",
    ]).catch(() => null);
    if (r?.code !== 0) return null;
    try {
      tag = String(JSON.parse(r.stdout).tag_name ?? "");
    } catch {
      return null;
    }
  }
  const version = tag.replace(/^v/, "") || null;
  if (version) setShared("firehouse.latest", { version, at: Date.now() });

  return version;
}

// Saves the installed VERSION in firehouse.seenVersion. When it went up, show(since) runs: at start it opens What's new,
// later checks pass nothing, so the dialog never opens at a random moment. Settings still link to What's new.
// It runs at start and before each update check, because an update that changes no mod file does not reload the mod.
async function syncInstalledVersion(show = () => {}) {
  const { version } = await readFirehouse();
  if (!version) return;
  const seen = shared("firehouse.seenVersion");
  if (seen === version) return;
  setShared("firehouse.seenVersion", version);
  if (seen && newerVersion(version, seen)) show(seen);
}
// The git repo that holds the Firehouse layout, through its link, or the Herdr folder itself.
async function configFolder() {
  const r = await exec("sh", [
    "-c",
    'cd "$(dirname "$(readlink -f "$1")")" 2>/dev/null && git rev-parse --show-toplevel',
    "sh",
    `${appHome()}/layouts/Firehouse.json`,
  ]).catch(() => null);

  return r?.code === 0 && r.stdout.trim() ? r.stdout.trim() : appHome();
}
// Starts Claude with the install prompt, which updates an existing install.
async function startUpdate() {
  run("space.new", {
    name: "Update Firehouse",
    folder: await configFolder(),
    argv: [AGENTS[newSessionAgent()].bin],
    task: UPDATE_PROMPT,
  });
}
