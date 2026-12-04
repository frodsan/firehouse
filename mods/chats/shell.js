import { exec } from "herdr";

// Agents are installed for the login shell, which has a fuller PATH than Herdr's own.
export async function shellRun(script, args) {
  const shell = await exec("sh", [
    "-c",
    "dscl . -read \"/Users/$USER\" UserShell 2>/dev/null | awk '{print $2}'",
  ]).catch(() => null);
  return exec(shell?.stdout.trim() || "/bin/zsh", ["-ilc", script, "sh", ...args]);
}
