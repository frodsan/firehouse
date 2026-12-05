import { div, svg } from "gpui-kit";
import { agentOf, isAgentPane, forAgent } from "./agents.js";
import { v_flex, h_flex, TextView, TextareaState, Textarea } from "gpui-base";
import { spaces, panes, exec, hc, run, theme, shared, setShared, notify, home, window, settings } from "herdr";

const REFRESH_MS = 60000;
const MEMBER = ["OWNER", "MEMBER", "COLLABORATOR"];
const COMMENT_PREVIEW = 400;
const SUGGESTION_PREVIEW = 4;
const EMOJI = {
  THUMBS_UP: "👍",
  THUMBS_DOWN: "👎",
  LAUGH: "😄",
  HOORAY: "🎉",
  CONFUSED: "😕",
  HEART: "❤️",
  ROCKET: "🚀",
  EYES: "👀",
};

const THREADS = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { nodes {
    id isResolved path line
    comments(first: 30) { totalCount nodes { id body url authorAssociation createdAt author { __typename login } reactionGroups { content viewerHasReacted reactors { totalCount } } } }
  } } } }
}`;
const PROMPTS = {
  investigate: (s, checks) => [`/firehouse-pr-fix why ${pr(s)} Failed checks:`, ...checks.map(checkLine)].join("\n"),
  fix: (s, checks) => [`/firehouse-pr-fix fix ${pr(s)} Failed checks:`, ...checks.map(checkLine)].join("\n"),
  address: (s, comments) => [`/firehouse-pr-fix address ${pr(s)} Comments:`, ...commentLines(comments)].join("\n"),
  updateBase: (s) => updateBranchCommand(s.baseRefName),
};

export const updateBranchCommand = (base) => `/firehouse-update-branch ${base}`;

export class PullRequestPanel {
  init(_props, cx) {
    this.cache = shared("pr.cache") ?? {};
    this.loading = new Set();
    this.error = {};
    this.expanded = new Set();
    this.reactions = new Map();
    this.openThreads = new Set();
    this.reply = null;
    this.picker = null;
    this.busy = null;
    this.lastSpace = null;
    cx.timer.every(1000, (cx) => this.tick(cx));
    cx.timer.every(REFRESH_MS, (cx) => {
      if (window().active) this.refresh(cx, true);
    });
  }

  current() {
    const s = spaces().find((space) => space.active);
    if (!s) return null;
    const ps = panes();
    const path = shared("sessions.repoOf")?.[s.id] ?? place(s, ps);

    return { s, path, cwd: place(s, ps) };
  }

  tick(cx) {
    const c = this.current();
    if (!c) return;
    if (c.s.id !== this.lastSpace) {
      this.lastSpace = c.s.id;
      this.refresh(cx, !this.cache[c.path] || Date.now() - this.cache[c.path].fetchedAt > 15000);
      this.publish();
    }
  }

  publish() {
    const c = this.current();
    const status = c ? this.cache[c.path]?.status : null;
    const failing = status?.checks.some((k) => k.state === "failed");
    const running = status?.checks.some((k) => k.state === "running");
    const badge = status
      ? {
          space: c.s.id,
          number: status.number,
          ci: status.checks.length ? (failing ? "failed" : running ? "running" : "passed") : null,
        }
      : null;
    if (JSON.stringify(badge) !== JSON.stringify(shared("pr.badge") ?? null)) setShared("pr.badge", badge);
  }

  refresh(cx, force = false) {
    const c = this.current();
    if (!c || this.loading.has(c.path) || (!force && this.cache[c.path])) return;
    const { path } = c;
    this.loading.add(path);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const status = await fetchStatus(path);
        this.cache[path] = { status, fetchedAt: Date.now() };
        delete this.error[path];
        const kept = Object.fromEntries(
          Object.entries(this.cache)
            .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
            .slice(0, 40),
        );
        setShared("pr.cache", kept);
      } catch (e) {
        this.error[path] = e.message;
      }
      this.loading.delete(path);
      this.publish();
      cx.notify();
    });
  }

  send(text) {
    const c = this.current();
    if (!c) return;
    const tabs = new Set(c.s.tabs.map((t) => t.id));
    const agent = agentOf(c.s.id);
    const message = forAgent(agent, text);
    const claude = panes().find((p) => tabs.has(p.tab) && p.terminal && isAgentPane(p));
    if (claude) {
      hc(["send", claude.terminal, message]).then((r) => {
        if (r.code !== 0)
          notify({ title: `Could not send to ${agent.name}`, body: (r.stderr || r.stdout).trim(), level: "error" });
      });
      run("tab.select", { id: claude.tab });
      notify({ title: `Sent to ${agent.name}`, body: message.split("\n")[0], level: "success", timeout: 3000 });

      return;
    }
    const id = shared("sessions.claude")?.[c.s.id];
    run("tab.new", { space: c.s.id, folder: c.cwd, argv: agent.resume(id), task: message });
  }

  act(label, work, cx) {
    const c = this.current();
    this.busy = label;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work(c.path);
      } catch (e) {
        notify({ title: `${label} failed`, body: e.message, level: "error" });
      }
      this.busy = null;
      this.refresh(cx, true);
      cx.notify();
    });
  }

  button(id, label, onClick, t, primary = false, disabled = false) {
    return h_flex()
      .id(id)
      .h(26)
      .px(10)
      .gap(5)
      .flex_none()
      .items_center()
      .rounded(6)
      .text_size(12)
      .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, (el) => el.border_1().border_color(t.input).text_color(t.foreground))
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) =>
        el
          .cursor_pointer()
          .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover)))
          .on_click(onClick),
      )
      .child(label);
  }

  // A comment as Markdown, with each suggestion block as a small "Suggested change" box.
  // Folded, the text stops at COMMENT_PREVIEW characters and a suggestion at SUGGESTION_PREVIEW lines.
  commentBody(k, t) {
    const open = this.expanded.has(k.id);
    const mono = settings().font_family;
    let left = COMMENT_PREVIEW;
    const out = [];
    commentParts(k.body).parts.forEach((part, n) => {
      if (!open && left <= 0) return;
      if (part.kind === "text") {
        const text = !open && part.text.length > left ? `${part.text.slice(0, left).trimEnd()}…` : part.text;
        left -= part.text.length;
        out.push(
          div()
            .text_size(12)
            .text_color(t.muted)
            .child(TextView.markdown(`comment-text-${k.id}-${n}-${open ? "all" : "short"}`, text).selectable(true)),
        );

        return;
      }
      const lines = part.code.replace(/\n$/, "").split("\n");
      const shown = open ? lines : lines.slice(0, SUGGESTION_PREVIEW);
      out.push(
        v_flex()
          .rounded(6)
          .border_1()
          .border_color(t.border)
          .overflow_hidden()
          .child(div().px(8).py(3).text_size(11).text_color(t.dim).bg(t.raised).child("Suggested change"))
          .child(
            v_flex()
              .px(8)
              .py(4)
              .text_size(11)
              .font_family(mono)
              .text_color(t.foreground)
              .children(
                shown.map((line) =>
                  div()
                    .truncate()
                    .child(line || " "),
                ),
              )
              .when(shown.length < lines.length, (el) =>
                el.child(
                  div()
                    .text_color(t.dim)
                    .child(`… ${lines.length - shown.length} more`),
                ),
              ),
          ),
      );
    });

    return out.length ? out : [div().text_size(12).text_color(t.dim).child("(empty)")];
  }

  // The reactions on a comment as pills that toggle yours, and ☺ with the 8 GitHub reactions.
  reactionsRow(t, k, fetchedAt = 0) {
    const local = this.reactions.get(k.id);
    const list = local && local.at > fetchedAt ? local.list : (k.reactions ?? []);
    const picking = this.picker === k.id;
    const pill = (g) =>
      h_flex()
        .id(`react-${k.id}-${g.content}`)
        .h(20)
        .items_center()
        .px(7)
        .rounded(10)
        .text_size(12)
        .cursor_pointer()
        .border_1()
        .border_color(g.mine ? t.accent : t.border)
        .bg(g.mine ? t.raised : t.background)
        .text_color(t.muted)
        .hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.react(k, list, g.content, cx);
        })
        .child(`${EMOJI[g.content] ?? g.content} ${g.count}`);

    return v_flex()
      .gap(4)
      .pt(2)
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .flex_wrap()
          .children(list.filter((g) => g.count > 0).map(pill))
          .child(
            h_flex()
              .id(`react-${k.id}-open`)
              .h(20)
              .items_center()
              .px(7)
              .rounded(10)
              .text_size(12)
              .cursor_pointer()
              .text_color(t.dim)
              .border_1()
              .border_color(picking ? t.accent : t.border)
              .hover((st) => st.bg(t.hover))
              .tooltip("Add a reaction")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.picker = picking ? null : k.id;
                cx.notify();
              })
              .child("☺"),
          ),
      )
      .when(picking, (el) =>
        el.child(
          h_flex()
            .gap(2)
            .p(4)
            .flex_wrap()
            .rounded(10)
            .border_1()
            .border_color(t.border)
            .bg(t.popover)
            .children(
              Object.entries(EMOJI).map(([content, emoji]) => {
                const mine = list.some((g) => g.content === content && g.mine);

                return div()
                  .id(`pick-${k.id}-${content}`)
                  .px(6)
                  .py(2)
                  .rounded(6)
                  .text_size(15)
                  .cursor_pointer()
                  .when(mine, (el) => el.bg(t.raised))
                  .hover((st) => st.bg(t.hover))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.picker = null;
                    this.react(k, list, content, cx);
                  })
                  .child(emoji);
              }),
            ),
        ),
      );
  }

  // Adds or removes your reaction. The pills change at once, and GitHub gets the change in the background.
  react(k, list, content, cx) {
    const had = list.find((g) => g.content === content);
    const mine = Boolean(had?.mine);
    const next = had
      ? list.map((g) => (g.content === content ? { ...g, mine: !mine, count: g.count + (mine ? -1 : 1) } : g))
      : [...list, { content, count: 1, mine: true }];
    this.reactions.set(k.id, { list: next, at: Date.now() });
    cx.notify();
    const field = mine ? "removeReaction" : "addReaction";
    cx.spawn(async (cx) => {
      const r = await exec("gh", [
        "api",
        "graphql",
        "-f",
        `query=mutation($s: ID!, $c: ReactionContent!) { ${field}(input: { subjectId: $s, content: $c }) { reaction { content } } }`,
        "-f",
        `s=${k.id}`,
        "-f",
        `c=${content}`,
      ]).catch(() => null);
      if (r?.code !== 0) {
        this.reactions.delete(k.id);
        notify({
          title: "Could not change the reaction",
          body: ((r?.stderr || r?.stdout) ?? "").trim(),
          level: "error",
        });
      }
      cx.notify();
    });
  }

  // The replies after a thread's first comment, as small blocks under the card.
  threadReplies(k, t) {
    return v_flex()
      .gap(8)
      .mt(2)
      .pl(8)
      .border_l_2()
      .border_color(t.border)
      .children(
        k.thread.map((c) =>
          v_flex()
            .gap(2)
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .text_size(11.5)
                .child(div().font_semibold().text_color(t.foreground).child(`@${c.author}`))
                .when(c.bot, (el) =>
                  el.child(div().px(4).rounded(4).bg(t.raised).text_size(10.5).text_color(t.dim).child("bot")),
                )
                .child(div().flex_1())
                .child(div().flex_none().text_color(t.dim).child(ago(c.createdAt))),
            )
            .child(
              div()
                .text_size(12)
                .text_color(t.muted)
                .child(TextView.markdown(`reply-text-${c.id}`, plainBody(c.body) || "_(empty)_").selectable(true)),
            ),
        ),
      );
  }

  // One reply box at a time: Reply on another card moves it there, and Reply again closes it.
  startReply(k, cx) {
    if (this.reply?.id === k.id) {
      this.reply = null;
      cx.notify();

      return;
    }
    const state = TextareaState.new({ placeholder: "Reply", rows: 3 });
    state.on("change", (_e, cx) => cx.notify());
    this.reply = { id: k.id, state, posting: false, error: null };
    cx.timer.after(40, () => state.focus?.());
    cx.notify();
  }

  replyBox(k, t) {
    const r = this.reply;

    return v_flex()
      .gap(6)
      .pt(4)
      .child(
        div()
          .w_full()
          .min_h(64)
          .rounded(6)
          .border_1()
          .border_color(t.input)
          .bg(t.background)
          .p(6)
          .child(Textarea.new(r.state).size_full().text_size(12).text_color(t.foreground)),
      )
      .when(Boolean(r.error), (el) =>
        el.child(
          div()
            .text_size(11.5)
            .text_color(t.blocked)
            .child(r.error ?? ""),
        ),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().flex_1())
          .child(
            this.button(
              "reply-cancel",
              "Cancel",
              (_e, cx) => {
                this.reply = null;
                cx.notify();
              },
              t,
            ),
          )
          .child(
            this.button(
              "reply-send",
              r.posting ? "Sending…" : "Reply",
              (_e, cx) => this.sendReply(k, cx),
              t,
              true,
              r.posting,
            ),
          ),
      );
  }

  sendReply(k, cx) {
    const r = this.reply;
    const body = r?.state.value().trim();
    if (!body || r.posting) return;
    r.posting = true;
    r.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const res = await exec("gh", [
        "api",
        "graphql",
        "-f",
        "query=mutation($t: ID!, $b: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $t, body: $b }) { comment { id } } }",
        "-f",
        `t=${k.threadId}`,
        "-f",
        `b=${body}`,
      ]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (res.code === 0) {
        this.reply = null;
        this.openThreads.add(k.id);
        this.refresh(cx, true);
      } else {
        r.posting = false;
        r.error = (res.stderr ?? "").trim().split("\n")[0] || "Could not post the reply.";
      }
      cx.notify();
    });
  }

  // What auto-fix is doing for a session, from the decision of its last pass in pr.autoFixWhy and the round state.
  // short goes in the folded heading ("Fix waiting"); text and the dot color go under the Fix switch.
  fixInfo(id, t) {
    const config = shared("pr.autoFix")?.[id] ?? {};
    const status = shared("pr.autoFixStatus")?.[id];
    const why = shared("pr.autoFixWhy")?.[id];
    // attentionAt: when something worth a look began, so the Automatically group opens for it.
    if (config.paused)
      return {
        short: "paused",
        color: t.blocked,
        attentionAt: status?.at ?? config.round?.at ?? 1,
        text: `Paused: ${config.paused}. Run now starts it again.`,
      };
    if (status?.state === "needs_you")
      return {
        short: "needs you",
        color: t.blocked,
        attentionAt: status.at,
        text: `Needs you: ${status.reason || "the agent asked a question"}.`,
      };
    const fresh = config.round && Date.now() - config.round.at < 3 * 60 * 60000 && !status;
    if (fresh)
      return {
        short: "running",
        color: t.working,
        attentionAt: config.round.at,
        text:
          why?.state === "fixing"
            ? `${why.text.replace(/\.$/, "")}, started ${since(config.round.at)}.`
            : `Fixing ${config.round.kinds.join(", ")}.`,
      };
    const passAt = shared("pr.autoFixPassAt") ?? 0;
    const minutes = Math.max(1, Math.ceil((passAt + 2 * 60000 - Date.now()) / 60000));
    const next = passAt ? ` Next check in ${minutes} min.` : "";
    if (why?.state === "waiting") return { short: "waiting", color: t.muted, text: `${why.text}${next}` };
    const recent = status?.state === "done" && Date.now() - status.at < 10 * 60000;

    return {
      short: "on",
      color: t.done,
      attentionAt: recent ? status.at : null,
      text: `${why?.text ?? "Watching for failing checks, conflicts and review comments."}${next}`,
      last: status?.state === "done" ? status : null,
    };
  }

  fixPanel(id, fix, t) {
    const rounds = shared("pr.autoFixRounds")?.[id] ?? [];
    const open = localStorage.getItem("autofix.rounds.open") === "1";
    const when = since;

    return v_flex()
      .pl(29)
      .pr(8)
      .pb(6)
      .gap(4)
      .text_size(11.5)
      .child(
        h_flex()
          .gap(6)
          .items_start()
          .child(div().flex_none().mt(4).size(6).rounded(3).bg(fix.color))
          .child(div().flex_1().min_w(0).text_color(t.muted).child(fix.text)),
      )
      .when(Boolean(fix.last), (el) =>
        el.child(
          div()
            .pl(12)
            .text_color(t.dim)
            .child(`Last round ${when(fix.last.at)}: ${fix.last.reason || "done"}.`),
        ),
      )
      .child(
        h_flex()
          .pl(6)
          .gap(2)
          .child(
            this.small(
              `autofix-run-${id}`,
              "Run now",
              () => setShared("sessions.forward", { command: "autofix-now", at: Date.now() }),
              t,
            ),
          )
          .when(rounds.length > 0, (el) =>
            el.child(
              this.small(
                `autofix-rounds-${id}`,
                `${open ? "▾" : "▸"} Recent rounds · ${rounds.length}`,
                (cx) => {
                  localStorage.setItem("autofix.rounds.open", open ? "0" : "1");
                  cx.notify();
                },
                t,
              ),
            ),
          ),
      )
      .when(open && rounds.length > 0, (el) =>
        el.child(
          v_flex()
            .pl(12)
            .gap(3)
            .children(
              rounds.map((r) =>
                h_flex()
                  .gap(6)
                  .items_start()
                  .child(div().flex_none().w(52).text_color(t.dim).child(when(r.at)))
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .text_color(t.muted)
                      .child(`${r.what} → ${r.done ? r.result : "running"}`),
                  ),
              ),
            ),
        ),
      );
  }

  small(id, label, onClick, t) {
    return div()
      .id(id)
      .px(6)
      .py(2)
      .rounded(5)
      .text_size(11.5)
      .text_color(t.accent)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(label);
  }

  heading(text, t, right, toggle) {
    const label = div().flex_1().text_size(11).font_medium().text_color(t.dim).child(text.toUpperCase());

    return h_flex()
      .pt(16)
      .pb(6)
      .items_center()
      .child(
        toggle
          ? h_flex()
              .id(toggle.id)
              .flex_1()
              .gap(6)
              .items_center()
              .cursor_pointer()
              .hover((st) => st.text_color(t.foreground))
              .on_click((_e, cx) => {
                toggle.onClick();
                cx.notify();
              })
              .child(
                div()
                  .text_size(11)
                  .text_color(t.dim)
                  .child(toggle.open ? "▾" : "▸"),
              )
              .child(label)
          : label,
      )
      .when(Boolean(right), (el) => el.child(right));
  }

  render() {
    const t = theme();
    const c = this.current();
    const frame = (child) =>
      v_flex()
        .size_full()
        .min_h(0)
        .bg(t.chrome)
        .child(
          h_flex()
            .h(38)
            .px(14)
            .flex_none()
            .items_center()
            .border_b_1()
            .border_color(t.border)
            .gap(8)
            .child(svg(ICON("pr-open")).size(14).text_color(t.dim))
            .child(div().flex_1().text_size(12.5).font_medium().text_color(t.foreground).child("Pull request"))
            .when(Boolean(c && this.loading.has(c.path)), (el) =>
              el.child(svg("mods/sessions/assets/spinner.svg").size(12).spin(900).text_color(t.dim)),
            )
            .child(
              div()
                .id("pr-refresh")
                .p(4)
                .rounded(5)
                .text_size(11.5)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Refresh")
                .on_click((_e, cx) => this.refresh(cx, true))
                .child(svg(ICON("refresh")).size(13)),
            )
            .child(
              div()
                .id("pr-close")
                .p(4)
                .rounded(5)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Close the panel")
                .on_click(() => run("layout.hide", { id: "panel" }))
                .child(svg("mods/workspace-chrome/x.svg").size(12)),
            ),
        )
        .child(v_flex().id("pr-body").flex_1().min_h(0).px(14).pb(18).overflow_y_scrollbar().child(child));
    // A calm, centered note when there is nothing to show, like All caught up in Reviews.
    const empty = (icon, title, hint) =>
      v_flex()
        .pt(72)
        .pb(16)
        .items_center()
        .gap(8)
        .text_color(t.dim)
        .child(svg(ICON(icon)).size(26).text_color(t.dim))
        .child(div().text_size(14).font_medium().text_color(t.foreground).child(title))
        .child(div().max_w(260).text_size(12).text_center().text_color(t.muted).child(hint));
    if (!c) return frame(empty("pr-open", "No session", "Select a session to see its pull request."));
    const entry = this.cache[c.path];
    // Plain words for the usual reasons there is no pull request to load, in the same centered note.
    const error = this.error[c.path];
    if (error && !entry) {
      if (/not a git repository/i.test(error))
        return frame(
          empty(
            "folder-plus",
            "Not a git repository",
            "This session's folder isn't a git repo, so it has no pull request. Start the session in a repo, or run git init in its folder.",
          ),
        );
      if (/no git remotes found|none of the git remotes/i.test(error))
        return frame(
          empty(
            "pr-open",
            "No GitHub remote",
            "This repo isn't on GitHub yet. Push it to a GitHub repo to open a pull request.",
          ),
        );

      return frame(empty("pr-open", "Couldn't load the pull request", error));
    }
    if (!entry) return frame(div().pt(14).text_size(12.5).text_color(t.dim).child("Loading…"));
    const s = entry.status;
    if (!s) {
      // Auto-fix can be on before the pull request exists: it waits for one, then starts.
      const autoFix = Boolean(shared("pr.autoFix")?.[c.s.id]);
      const fix = autoFix ? this.fixInfo(c.s.id, t) : null;

      return frame(
        v_flex()
          .child(
            empty(
              "pr-draft",
              "No pull request yet",
              "The agent opens one when the work is ready. Turn on Fix now, and it starts on the pull request once it opens.",
            ),
          )
          .child(
            h_flex()
              .id("pr-autofix-early")
              .mt(16)
              .h(28)
              .px(8)
              .gap(8)
              .items_center()
              .rounded(6)
              .text_size(12)
              .cursor_pointer()
              .hover((st) => st.bg(t.hover))
              .tooltip(
                "Turn it on now: when the agent opens the pull request, it fixes failed checks, conflicts and review comments.",
              )
              .on_click((_e, cx) => {
                const all = { ...shared("pr.autoFix") };
                if (all[c.s.id]) delete all[c.s.id];
                else all[c.s.id] = { handled: [], rounds: 0, kick: true };
                setShared("pr.autoFix", all);
                cx.notify();
              })
              .child(
                svg(ICON("wrench"))
                  .size(13)
                  .flex_none()
                  .text_color(autoFix ? t.accent : t.muted),
              )
              .child(div().flex_1().truncate().text_color(t.foreground).child("Fix"))
              .child(
                div()
                  .flex_none()
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .text_size(11)
                  .when(autoFix, (el) => el.bg(t.selected).text_color(t.foreground))
                  .when(!autoFix, (el) => el.text_color(t.dim))
                  .child(autoFix ? "On" : "Off"),
              ),
          )
          .when(Boolean(fix), (el) => el.child(this.fixPanel(c.s.id, fix, t))),
      );
    }
    const open = s.state === "OPEN";
    const state = s.isDraft ? "draft" : { OPEN: "open", MERGED: "merged", CLOSED: "closed" }[s.state];
    const stateColor = { open: t.done, draft: t.dim, merged: t.ansi5, closed: t.ansi1 }[state];
    const review =
      !open || s.isDraft
        ? null
        : s.reviewDecision === "APPROVED"
          ? ["Approved", t.done]
          : s.reviewDecision === "CHANGES_REQUESTED"
            ? ["Changes requested", t.ansi1]
            : ["Review required", t.dim];
    const failing = s.checks.filter((k) => k.state === "failed");
    // Each GitHub Actions run with a failed check, once, so Re-run all reruns every failed job.
    const failedRuns = [...new Set(failing.map((k) => runIds(k)?.[1]).filter(Boolean))];
    const running = s.checks.filter((k) => k.state === "running");
    // Only failing checks are listed, and running ones are a count. With neither, the section is hidden.
    const checksOpen = localStorage.getItem("checks.open") !== "0";
    const checkRow = (k, i) =>
      h_flex()
        .id(`check-${i}`)
        .py(4)
        .gap(8)
        .items_center()
        .text_size(12)
        .child(
          div()
            .size(7)
            .rounded(4)
            .flex_none()
            .bg(k.state === "failed" ? t.ansi1 : k.state === "running" ? t.working : t.done)
            .when(k.state === "running", (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 })),
        )
        .child(
          div()
            .id(`check-name-${i}`)
            .flex_1()
            .min_w(0)
            .truncate()
            .text_color(t.foreground)
            .when(Boolean(k.url), (el) =>
              el
                .cursor_pointer()
                .hover((st) => st.underline().text_color(t.accent))
                .tooltip("Open the log on GitHub")
                .on_click(() => exec("open", [k.url])),
            )
            .child(`${k.workflow ? `${k.workflow} / ` : ""}${k.name}`),
        )
        .when(k.state === "failed", (el) =>
          el
            .child(this.small(`check-why-${i}`, "Why?", () => this.send(PROMPTS.investigate(s, [k])), t))
            .child(this.small(`check-fix-${i}`, "Fix", () => this.send(PROMPTS.fix(s, [k])), t))
            .when(Boolean(runIds(k)), (el) =>
              el.child(
                this.small(
                  `check-rerun-${i}`,
                  "Re-run",
                  (cx) => this.act("Re-run", (path) => gh(["run", "rerun", runIds(k)[1], "--failed"], path), cx),
                  t,
                ),
              ),
            ),
        );
    const comment = (k, i) =>
      v_flex()
        .id(`comment-${i}`)
        .mb(8)
        .p(10)
        .gap(4)
        .rounded(8)
        .bg(t.surface)
        .border_1()
        .border_color(t.border)
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .text_size(11.5)
            .child(div().font_semibold().text_color(t.foreground).child(`@${k.author}`))
            .when(Boolean(k.path), (el) =>
              el.child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_color(t.dim)
                  .child(`${k.path.split("/").pop()}${k.line ? `:${k.line}` : ""}`),
              ),
            )
            .when(!k.path, (el) => el.child(div().flex_1()))
            .when(k.bot, (el) =>
              el.child(div().flex_none().px(4).rounded(4).bg(t.raised).text_size(10.5).text_color(t.dim).child("bot")),
            )
            .child(div().flex_none().text_color(t.dim).child(ago(k.createdAt)))
            .when(k.replies > 0, (el) =>
              el.child(
                div()
                  .id(`replies-${i}`)
                  .flex_none()
                  .text_color(t.accent)
                  .cursor_pointer()
                  .hover((st) => st.text_color(t.foreground))
                  .on_click((_e, cx) => {
                    if (this.openThreads.has(k.id)) this.openThreads.delete(k.id);
                    else this.openThreads.add(k.id);
                    cx.notify();
                  })
                  .child(
                    `${this.openThreads.has(k.id) ? "▾" : "▸"} ${k.replies} ${k.replies === 1 ? "reply" : "replies"}`,
                  ),
              ),
            ),
        )
        .children(this.commentBody(k, t))
        .when(commentParts(k.body).long, (el) =>
          el.child(
            div()
              .id(`more-${i}`)
              .text_size(11.5)
              .text_color(t.accent)
              .cursor_pointer()
              .hover((st) => st.text_color(t.foreground))
              .on_click((_e, cx) => {
                if (this.expanded.has(k.id)) this.expanded.delete(k.id);
                else this.expanded.add(k.id);
                cx.notify();
              })
              .child(this.expanded.has(k.id) ? "Show less" : "Show more"),
          ),
        )
        .child(this.reactionsRow(t, k, s.fetchedAt))
        .when(this.openThreads.has(k.id) && (k.thread ?? []).length > 0, (el) => el.child(this.threadReplies(k, t)))
        .child(
          h_flex()
            .gap(2)
            .pt(2)
            .child(this.small(`address-${i}`, "Send to the agent", () => this.send(PROMPTS.address(s, [k])), t))
            .child(this.small(`reply-${i}`, "Reply", (cx) => this.startReply(k, cx), t))
            .child(
              this.small(
                `resolve-${i}`,
                "Resolve",
                (cx) =>
                  this.act(
                    "Resolve",
                    () =>
                      gh(
                        [
                          "api",
                          "graphql",
                          "-f",
                          "query=mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { clientMutationId } }",
                          "-f",
                          `id=${k.threadId}`,
                        ],
                        home(),
                      ),
                    cx,
                  ),
                t,
              ),
            )
            .child(div().flex_1())
            .child(
              h_flex()
                .id(`open-${i}`)
                .px(6)
                .py(2)
                .gap(4)
                .items_center()
                .rounded(5)
                .text_size(11.5)
                .text_color(t.accent)
                .cursor_pointer()
                .hover((st) => st.bg(t.hover).text_color(t.foreground))
                .tooltip("Open the thread on GitHub")
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  exec("open", [k.url]);
                })
                .child("GitHub")
                .child(svg("mods/sessions/assets/external-link.svg").size(11)),
            ),
        )
        .when(this.reply?.id === k.id, (el) => el.child(this.replyBox(k, t)));
    // All, Humans and Bots: with bot threads, chips pick which ones show. All is the default.
    const bots = s.comments.filter((k) => k.bot);
    const who = bots.length ? (this.commentWho ?? "all") : "all";
    const shownComments = who === "bots" ? bots : who === "humans" ? s.comments.filter((k) => !k.bot) : s.comments;
    const whoChip = (id, label, count) => {
      const on = who === id;

      return h_flex()
        .id(`who-${id}`)
        .px(8)
        .py(2)
        .gap(5)
        .items_center()
        .rounded(6)
        .text_size(11.5)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected).text_color(t.foreground))
        .when(!on, (el) => el.text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => {
          this.commentWho = id;
          cx.notify();
        })
        .child(label)
        .child(div().px(5).rounded(7).bg(t.raised).text_size(10.5).text_color(t.muted).child(String(count)));
    };
    const busy = Boolean(this.busy);

    return frame(
      v_flex()
        .child(
          h_flex()
            .pt(14)
            .gap(6)
            .items_center()
            .child(
              svg(ICON(`pr-${state}`))
                .size(14)
                .flex_none()
                .text_color(stateColor),
            )
            .child(
              div()
                .id("pr-number")
                .text_size(12.5)
                .text_color(t.accent)
                .cursor_pointer()
                .hover((st) => st.text_color(t.foreground))
                .on_click(() => exec("open", [s.url]))
                .child(`#${s.number}`),
            )
            .child(
              div()
                .text_size(12)
                .text_color(stateColor)
                .child({ open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" }[state]),
            )
            .when(Boolean(review), (el) => el.child(div().text_size(12).text_color(review[1]).child(`· ${review[0]}`)))
            .when(s.mergeable === "CONFLICTING", (el) =>
              el.child(div().text_size(12).text_color(t.ansi1).child("· Conflicts")),
            ),
        )
        .child(div().pt(6).text_size(14).font_semibold().text_color(t.foreground).child(s.title))
        .child(div().pt(4).text_size(11.5).text_color(t.dim).child(`${s.headRefName} → ${s.baseRefName}`))
        .child(
          h_flex()
            .pt(12)
            .gap(6)
            .flex_wrap()
            .when(open && s.isDraft, (el) =>
              el.child(
                this.button(
                  "pr-ready",
                  this.busy === "Ready for review" ? "Marking ready…" : "Ready for review",
                  (_e, cx) => this.act("Ready for review", (path) => gh(["pr", "ready", s.url], path), cx),
                  t,
                  true,
                  busy,
                ),
              ),
            )
            .when(state === "closed", (el) =>
              el.child(
                this.button(
                  "pr-reopen",
                  this.busy === "Reopen" ? "Reopening…" : "Reopen",
                  (_e, cx) => this.act("Reopen", (path) => gh(["pr", "reopen", s.url], path), cx),
                  t,
                  true,
                  busy,
                ),
              ),
            )
            .when(open, (el) =>
              el.child(
                this.button(
                  "pr-update",
                  "Update branch",
                  () => this.send(PROMPTS.updateBase(s)),
                  t,
                  s.mergeable === "CONFLICTING",
                ),
              ),
            )
            .child(
              this.button(
                "pr-github",
                h_flex()
                  .gap(5)
                  .items_center()
                  .child("GitHub")
                  .child(svg(ICON("external-link")).size(11)),
                () => exec("open", [s.url]),
                t,
              ).tooltip("Open on GitHub"),
            ),
        )
        .when(open, (el) => {
          const autoFix = Boolean(shared("pr.autoFix")?.[c.s.id]);
          const autoMerge = s.autoMerge || Boolean(shared("pr.mergeWhenReady")?.[c.s.id]);
          const autoSettle = !shared("sessions.noAutoSettle")?.[c.s.id];
          const toggle = (id, label, hint, on, icon, onClick) =>
            h_flex()
              .id(id)
              .h(28)
              .px(8)
              .gap(8)
              .items_center()
              .rounded(6)
              .text_size(12)
              .cursor_pointer()
              .hover((st) => st.bg(t.hover))
              .tooltip(hint)
              .on_click((_e, cx) => {
                onClick();
                cx.notify();
              })
              .child(
                svg(ICON(icon))
                  .size(13)
                  .flex_none()
                  .text_color(on ? t.accent : t.muted),
              )
              .child(div().flex_1().truncate().text_color(t.foreground).child(label))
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
          const divider = () => div().h(1).bg(t.border);
          const fix = autoFix ? this.fixInfo(c.s.id, t) : null;
          // Folded by default, and open while auto-fix runs, needs you or just finished a round. Folding it then
          // keeps it folded until the next of those. The heading names the switches that are on, and what auto-fix does.
          const foldedAt = Number(localStorage.getItem("auto.foldedAt") ?? 0);
          const autoOpen =
            localStorage.getItem("auto.open") === "1" || Boolean(fix?.attentionAt && fix.attentionAt > foldedAt);
          const on = [autoFix && `Fix ${fix.short}`, autoMerge && "Merge", autoSettle && "Settle"].filter(Boolean);

          return el
            .child(divider().mt(14))
            .child(
              this.heading(`Automatically${on.length ? ` · ${on.join(", ")} on` : ""}`, t, null, {
                id: "auto-toggle",
                open: autoOpen,
                onClick: () => {
                  if (autoOpen) localStorage.setItem("auto.foldedAt", String(Date.now()));
                  localStorage.setItem("auto.open", autoOpen ? "0" : "1");
                },
              }),
            )
            .when(autoOpen, (el) =>
              el.child(
                v_flex()
                  .gap(1)
                  .child(
                    toggle(
                      "pr-autofix",
                      "Fix",
                      "The agent fixes failed checks, conflicts and review comments.",
                      autoFix,
                      "wrench",
                      () => {
                        const all = { ...shared("pr.autoFix") };
                        if (all[c.s.id]) delete all[c.s.id];
                        else all[c.s.id] = { handled: [], rounds: 0, kick: true };
                        setShared("pr.autoFix", all);
                        const status = { ...shared("pr.autoFixStatus") };
                        delete status[c.s.id];
                        setShared("pr.autoFixStatus", status);
                      },
                    ),
                  )
                  .when(Boolean(fix), (el) => el.child(this.fixPanel(c.s.id, fix, t)))
                  .when(autoMerge || ["main", "master"].includes(s.baseRefName), (el) =>
                    el.child(
                      toggle(
                        "pr-auto",
                        "Merge",
                        "Merge once it is approved and green, through the merge queue or GitHub auto-merge.",
                        autoMerge,
                        "git-merge-queue",
                        () => {
                          setShared("sessions.requests", [
                            ...(shared("sessions.requests") ?? []),
                            {
                              kind: "automerge",
                              entry: {
                                id: c.s.id,
                                cwd: c.path,
                                machine: c.s.machine ?? null,
                                pr: { url: s.url, autoMergeRequest: s.autoMerge ? {} : null },
                              },
                              on: !autoMerge,
                              at: Date.now(),
                            },
                          ]);
                          run("sessions.requests");
                        },
                      ),
                    ),
                  )
                  .child(
                    toggle(
                      "pr-autosettle",
                      "Settle",
                      "Settle the session when the pull request merges or closes.",
                      autoSettle,
                      "check-check",
                      () => {
                        const all = { ...shared("sessions.noAutoSettle") };
                        if (autoSettle) all[c.s.id] = true;
                        else delete all[c.s.id];
                        setShared("sessions.noAutoSettle", all);
                      },
                    ),
                  ),
              ),
            )
            .child(divider().mt(10));
        })
        .when(failing.length > 0 || running.length > 0, (el) =>
          el.child(
            this.heading(
              `Checks · ${[failing.length && `${failing.length} failing`, running.length && `${running.length} running`].filter(Boolean).join(" · ")}`,
              t,
              failing.length > 1
                ? h_flex()
                    .gap(2)
                    .child(this.small("checks-why", "Why?", () => this.send(PROMPTS.investigate(s, failing)), t))
                    .child(this.small("checks-fix", "Fix all", () => this.send(PROMPTS.fix(s, failing)), t))
                    .when(failedRuns.length > 0, (el) =>
                      el.child(
                        this.small(
                          "checks-rerun",
                          "Re-run all",
                          (cx) =>
                            this.act(
                              "Re-run",
                              async (path) => {
                                for (const id of failedRuns) await gh(["run", "rerun", id, "--failed"], path);
                              },
                              cx,
                            ),
                          t,
                        ),
                      ),
                    )
                : null,
              failing.length
                ? {
                    id: "checks-toggle",
                    open: checksOpen,
                    onClick: () => localStorage.setItem("checks.open", checksOpen ? "0" : "1"),
                  }
                : null,
            ),
          ),
        )
        .children(checksOpen ? failing.map(checkRow) : [])
        .child(
          this.heading(
            `Comments · ${s.comments.length} unresolved`,
            t,
            shownComments.length > 1
              ? h_flex()
                  .gap(2)
                  .child(
                    this.small(
                      "comments-address",
                      "Send all to the agent",
                      () => this.send(PROMPTS.address(s, shownComments)),
                      t,
                    ),
                  )
              : null,
          ),
        )
        .when(!s.comments.length, (el) =>
          el.child(div().text_size(12).text_color(t.dim).child("No unresolved comments.")),
        )
        .when(bots.length > 0, (el) =>
          el.child(
            h_flex()
              .gap(4)
              .pb(8)
              .child(whoChip("all", "All", s.comments.length))
              .child(whoChip("humans", "Humans", s.comments.length - bots.length))
              .child(whoChip("bots", "Bots", bots.length)),
          ),
        )
        .when(s.comments.length > 0 && !shownComments.length, (el) =>
          el.child(
            div()
              .text_size(12)
              .text_color(t.dim)
              .child(who === "bots" ? "No comments from bots." : "No comments from humans."),
          ),
        )
        .children(shownComments.map(comment))
        .child(
          div()
            .pt(14)
            .text_size(11)
            .text_color(t.dim)
            .child(`Updated ${ago(new Date(entry.fetchedAt).toISOString())} ago`),
        ),
    );
  }
}

function ICON(name) {
  return `mods/sessions/assets/${name}.svg`;
}

// The parts of a comment: Markdown text and GitHub suggestion blocks. long: it has more than the folded card shows.
function commentParts(body) {
  const text = plainBody(body);
  const parts = [];
  let at = 0;
  for (const m of text.matchAll(/```suggestion[^\n]*\n([\s\S]*?)```/g)) {
    const before = text.slice(at, m.index).trim();
    if (before) parts.push({ kind: "text", text: before });
    parts.push({ kind: "suggestion", code: m[1] });
    at = m.index + m[0].length;
  }
  const rest = text.slice(at).trim();
  if (rest) parts.push({ kind: "text", text: rest });
  const chars = parts.filter((p) => p.kind === "text").reduce((n, p) => n + p.text.length, 0);
  const long =
    chars > COMMENT_PREVIEW ||
    parts.some((p) => p.kind === "suggestion" && p.code.replace(/\n$/, "").split("\n").length > SUGGESTION_PREVIEW);

  return { parts, long };
}

// A comment body as plain Markdown: no HTML comments, images or tags. The same as plainBody in the reviews mod.
function plainBody(body) {
  return (body ?? "")
    .replace(/<!-{2,3} start of ([\w-]+) -->[\s\S]*?<!-{2,3} end of \1 -->/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/<img[^>]*>/gi, "")
    .replace(
      /<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      (_m, href, text) => `[${text.replace(/<[^>]+>/g, "").trim() || href}](${href})`,
    )
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((t) => t.id));

  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || home();
}

// "just now" under a minute, else "3m ago".
function since(ms) {
  return Date.now() - ms < 60000 ? "just now" : `${ago(new Date(ms).toISOString())} ago`;
}

function ago(iso) {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;

  return d < 3600
    ? `${Math.max(1, Math.round(d / 60))}m`
    : d < 86400
      ? `${Math.round(d / 3600)}h`
      : `${Math.round(d / 86400)}d`;
}

async function gh(args, cwd) {
  const r = await exec("gh", args, { cwd });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "gh failed");

  return r.stdout;
}

function checkState(e) {
  if (e.__typename === "StatusContext")
    return e.state === "SUCCESS" ? "passed" : e.state === "PENDING" || e.state === "EXPECTED" ? "running" : "failed";
  if (e.status !== "COMPLETED") return "running";
  if (e.conclusion === "SUCCESS" || e.conclusion === "NEUTRAL") return "passed";
  if (["SKIPPED", "CANCELLED", "STALE"].includes(e.conclusion)) return "skipped";

  return "failed";
}

function toChecks(rollup) {
  const latest = new Map();
  for (const e of rollup ?? []) {
    const key = e.__typename === "StatusContext" ? `status:${e.context}` : `${e.workflowName ?? ""}:${e.name}`;
    const current = latest.get(key);
    if (!current || (e.startedAt ?? "") >= (current.startedAt ?? "")) latest.set(key, e);
  }

  return [...latest.values()].map((e) => ({
    name: e.name ?? e.context ?? "Check",
    workflow: e.workflowName || null,
    state: checkState(e),
    url: e.detailsUrl ?? e.targetUrl ?? null,
  }));
}

async function fetchStatus(cwd) {
  let view;
  try {
    view = JSON.parse(
      await gh(
        [
          "pr",
          "view",
          "--json",
          "number,url,title,state,isDraft,reviewDecision,mergeable,baseRefName,headRefName,autoMergeRequest,statusCheckRollup",
        ],
        cwd,
      ),
    );
  } catch (e) {
    if (/no pull requests found/i.test(e.message)) return null;
    throw e;
  }
  const [, owner, name, number] = view.url.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/) ?? [];
  let comments = [];
  try {
    const data = JSON.parse(
      await gh(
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
        cwd,
      ),
    ).data;
    comments = data.repository.pullRequest.reviewThreads.nodes
      .flatMap((thread) => {
        const first = thread.comments.nodes[0];
        // Threads you started are your own notes: nobody asks you to act on them.
        if (thread.isResolved || !first || first.author?.login === data.viewer.login) return [];

        return [
          {
            id: first.id,
            threadId: thread.id,
            author: first.author?.login ?? "ghost",
            member: MEMBER.includes(first.authorAssociation) && first.author?.login !== data.viewer.login,
            path: thread.path,
            line: thread.line,
            body: first.body,
            url: first.url,
            createdAt: first.createdAt,
            replies: Math.max(thread.comments.totalCount - 1, 0),
            reactions: (first.reactionGroups ?? []).map((g) => ({
              content: g.content,
              count: g.reactors?.totalCount ?? 0,
              mine: Boolean(g.viewerHasReacted),
            })),
            bot: first.author?.__typename === "Bot",
            thread: thread.comments.nodes.slice(1).map((c) => ({
              id: c.id,
              author: c.author?.login ?? "ghost",
              bot: c.author?.__typename === "Bot",
              body: c.body ?? "",
              createdAt: c.createdAt,
            })),
          },
        ];
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  } catch {}

  return {
    ...view,
    autoMerge: Boolean(view.autoMergeRequest),
    checks: toChecks(view.statusCheckRollup),
    comments,
    fetchedAt: Date.now(),
  };
}

function checkLine(c) {
  return `- ${c.workflow ? `${c.workflow} / ` : ""}${c.name}${c.url ? ` (${c.url})` : ""}`;
}

function runIds(c) {
  return c.url?.match(/\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/);
}

function commentLines(comments) {
  return comments.flatMap((c) => [
    `- @${c.author}${c.path ? ` on ${c.path}${c.line ? `:${c.line}` : ""}` : ""} (${c.url}, thread ${c.threadId}, first comment ${c.id}):`,
    ...c.body.split("\n").map((l) => `  > ${l}`),
  ]);
}

function pr(s) {
  return `Pull request #${s.number} (${s.url}).`;
}
