import { shared, setShared, openOverlay } from "herdr";

const DEFAULT_SETTINGS = {
  settledDays: 7,
  branchPrefix: "",
  autoSettle: true,
  focusMute: false,
  focusWorking: true,
  tomorrowHour: 9,
  mergeFromHour: 8,
  mergeToHour: 17,
  mergeWeekdays: true,
  autoToasts: false,
  quickModel: "haiku",
  quickEffort: "low",
  composerAgentOpen: false,
};

export const quickFlags = () => [
  "--model",
  conf().quickModel,
  ...(conf().quickEffort ? ["--effort", conf().quickEffort] : []),
];
export const conf = () => ({ ...DEFAULT_SETTINGS, ...shared("firehouse.settings") });
// Merge when ready queues or merges pull requests only from mergeFromHour to mergeToHour, local time, and with
// mergeWeekdays on, only Monday to Friday.
export const inMergeHours = (now = new Date()) =>
  (!conf().mergeWeekdays || (now.getDay() >= 1 && now.getDay() <= 5)) &&
  now.getHours() >= conf().mergeFromHour &&
  now.getHours() < conf().mergeToHour;
export const mergeHoursLabel = () =>
  `${conf().mergeFromHour}:00 to ${conf().mergeToHour}:00${conf().mergeWeekdays ? " on weekdays" : ""}`;
export const setConf = (change) => setShared("firehouse.settings", { ...shared("firehouse.settings"), ...change });
export const openSettings = () => openOverlay({ mod: "firehouse-settings", kind: "dialog", width: 620, height: 660 });
