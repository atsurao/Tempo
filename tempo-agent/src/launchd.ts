import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const AGENT_LABEL = "com.atsurao.tempo.manager";

export function launchAgentPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${AGENT_LABEL}.plist`);
}

function logDir(): string {
  return join(homedir(), "Library", "Logs");
}

function cliPath(): string {
  return resolve(process.argv[1] ?? join("tempo-agent", "dist", "cli.js"));
}

/**
 * The LaunchAgent. StartCalendarInterval names the two sweeps; StartInterval
 * wakes the same job every half hour for mail. The agent itself decides which
 * of the three this invocation is, so one job covers all of them.
 */
export function buildPlist(): string {
  const node = process.execPath;
  const cli = cliPath();
  const logs = logDir();
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${node}</string>
    <string>${cli}</string>
    <string>run</string>
    <string>--trigger</string>
    <string>scheduled</string>
  </array>
  <key>RunAtLoad</key><false/>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>7</integer><key>Minute</key><integer>30</integer></dict>
    <dict><key>Hour</key><integer>21</integer><key>Minute</key><integer>30</integer></dict>
  </array>
  <key>StartInterval</key><integer>1800</integer>
  <key>StandardOutPath</key><string>${logs}/tempo-manager.out.log</string>
  <key>StandardErrorPath</key><string>${logs}/tempo-manager.err.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
</dict>
</plist>
`;
}

export async function installed(): Promise<boolean> {
  try {
    await readFile(launchAgentPath(), "utf8");
    return true;
  } catch {
    return false;
  }
}

export async function loaded(): Promise<boolean> {
  try {
    await run("launchctl", ["print", `gui/${process.getuid?.() ?? 501}/${AGENT_LABEL}`]);
    return true;
  } catch {
    return false;
  }
}

export async function install(): Promise<{ plist: string; loaded: boolean }> {
  if (process.platform !== "darwin") {
    throw new Error("The LaunchAgent installer only runs on macOS.");
  }
  const plist = launchAgentPath();
  await mkdir(dirname(plist), { recursive: true });
  await writeFile(plist, buildPlist(), { mode: 0o600 });
  const domain = `gui/${process.getuid?.() ?? 501}`;
  try {
    await run("launchctl", ["bootout", `${domain}/${AGENT_LABEL}`]);
  } catch {
    // Not loaded yet; that is the normal first install.
  }
  await run("launchctl", ["bootstrap", domain, plist]);
  return { plist, loaded: await loaded() };
}

export async function uninstall(): Promise<void> {
  const domain = `gui/${process.getuid?.() ?? 501}`;
  try {
    await run("launchctl", ["bootout", `${domain}/${AGENT_LABEL}`]);
  } catch {
    // Not loaded; removing the file is still useful.
  }
  await rm(launchAgentPath(), { force: true });
}

/** "Run now" from the app: kickstart never kills a run already in flight. */
export async function kickstart(): Promise<{ ok: boolean; message: string }> {
  if (process.platform !== "darwin") {
    return { ok: false, message: "The manager runs on macOS only." };
  }
  if (!(await loaded())) {
    return {
      ok: false,
      message:
        "The manager is not installed in launchd. Run `tempo-agent install` once from the repo, then try again.",
    };
  }
  try {
    await run("launchctl", ["kickstart", `gui/${process.getuid?.() ?? 501}/${AGENT_LABEL}`]);
    return { ok: true, message: "Started the manager in the background." };
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
}
