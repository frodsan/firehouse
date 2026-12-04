import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DAY,
  chatTitle,
  newUuid,
  durationLabel,
  ago,
  cut,
  userMessageText,
  plainText,
  titleFromAnswer,
  confirmHeight,
} from "../../mods/chats/utils.js";

test("DAY is one day in milliseconds", () => {
  assert.equal(DAY, 24 * 60 * 60 * 1000);
});

test("chatTitle drops the agent's own part of a pane title", () => {
  assert.equal(chatTitle("OC | Portugal capital question"), "Portugal capital question");
  assert.equal(chatTitle("✳ Fix the login"), "Fix the login");
});

test("chatTitle is null when only the agent's name is left", () => {
  assert.equal(chatTitle("✳ Claude Code"), null);
  assert.equal(chatTitle("Claude"), null);
  assert.equal(chatTitle("OpenCode"), null);
  assert.equal(chatTitle(""), null);
  assert.equal(chatTitle(null), null);
});

test("newUuid makes version 4 UUIDs", () => {
  const id = newUuid();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(newUuid(), id);
});

test("durationLabel writes days, hours and minutes", () => {
  assert.equal(durationLabel(7), "7 days");
  assert.equal(durationLabel(1), "1 day");
  assert.equal(durationLabel(1.5), "1 day 12 hours");
  assert.equal(durationLabel(30 / 1440), "30 minutes");
  assert.equal(durationLabel(0), "1 minute");
});

test("ago is short: minutes, hours, then days from 48 hours", () => {
  const now = 1_000_000_000_000;
  assert.equal(ago(now, now), "0m");
  assert.equal(ago(now - 5 * 60000, now), "5m");
  assert.equal(ago(now - 3 * 3600000, now), "3h");
  assert.equal(ago(now - 47 * 3600000, now), "47h");
  assert.equal(ago(now - 3 * DAY, now), "3d");
  assert.equal(ago(now + 60000, now), "0m");
});

test("cut keeps short text and shortens long text to max characters", () => {
  assert.equal(cut("short"), "short");
  assert.equal(cut("x".repeat(60)), "x".repeat(60));
  const long = cut("x".repeat(80));
  assert.equal(long.length, 60);
  assert.ok(long.endsWith("…"));
  assert.equal(cut("abcdef", 5), "abcd…");
});

test("userMessageText reads string and list contents", () => {
  assert.equal(userMessageText(JSON.stringify({ message: { content: "hello" } })), "hello");
  assert.equal(
    userMessageText(JSON.stringify({ message: { content: [{ text: "a" }, { type: "image" }, { text: "b" }] } })),
    "a  b",
  );
});

test("userMessageText is empty for lines that do not parse", () => {
  assert.equal(userMessageText("not json"), "");
  assert.equal(userMessageText(""), "");
  assert.equal(userMessageText(null), "");
  assert.equal(userMessageText(JSON.stringify({ type: "user" })), "");
});

test("plainText drops tagged blocks and joins spaces", () => {
  assert.equal(plainText("<command-name>/clear</command-name>  What   is\nthis?"), "What is this?");
  assert.equal(plainText("  plain  "), "plain");
});

test("titleFromAnswer takes the first line without quotes or a final period", () => {
  assert.equal(titleFromAnswer('\n  "Capital of Portugal."  \nmore'), "Capital of Portugal");
  assert.equal(titleFromAnswer("“Fix the login”"), "Fix the login");
  assert.equal(titleFromAnswer("x".repeat(80)).length, 60);
  assert.equal(titleFromAnswer(""), undefined);
});

test("confirmHeight holds at least 3 lines and grows with the text", () => {
  assert.equal(confirmHeight("short"), 180);
  assert.equal(confirmHeight("x".repeat(52 * 3)), 180);
  assert.equal(confirmHeight("x".repeat(52 * 3 + 1)), 202);
});
