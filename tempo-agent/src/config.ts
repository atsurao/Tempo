import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { OpenAICompatibleClient, type ModelClient } from "../../Tempo/src/lib/manager/model";

const run = promisify(execFile);

/**
 * The agent's configuration, assembled from four places in this order:
 * explicit flags, process environment, ~/.config/tempo/agent.env, and the
 * JSON settings the app writes. Secrets never go in the JSON: the model key
 * lives in the environment file or the macOS Keychain, and the IMAP password
 * the same way.
 */

export interface AgentSettings {
  folder?: string | null;
  baseUrl?: string;
  model?: string;
  watchLabels?: string[];
  allowlistedSenders?: string[];
  dailyTokenBudget?: number;
  askDailyBudget?: number;
  maxWritesPerRun?: number;
  quietHours?: string;
  learningMode?: boolean;
  paused?: boolean;
  emailEnabled?: boolean;
  emailHost?: string;
  emailPort?: number;
  emailUser?: string;
}

export interface ImapConfig {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface AgentConfig {
  folder: string | null;
  device: string;
  statePath: string;
  configPath: string;
  envPath: string;
  lockPath: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  imap: ImapConfig;
  watchLabels: string[];
  allowlistedSenders: string[];
  dailyTokenBudget: number;
  askDailyBudget: number;
  maxWritesPerRun: number;
  quietHours: string;
  learningMode: boolean;
  paused: boolean;
  emailEnabled: boolean;
}

export const DEFAULTS = {
  baseUrl: "",
  model: "",
  watchLabels: [] as string[],
  allowlistedSenders: [] as string[],
  dailyTokenBudget: 150_000,
  askDailyBudget: 30_000,
  maxWritesPerRun: 10,
  quietHours: "22:00-08:00",
  learningMode: true,
  paused: false,
  emailEnabled: false,
  emailHost: "imap.gmail.com",
  emailPort: 993,
  emailUser: "",
};

export function configPaths(device: string): {
  configPath: string;
  envPath: string;
  statePath: string;
  lockPath: string;
} {
  const home = homedir();
  return {
    configPath: join(home, ".config", "tempo", "agent.json"),
    envPath: join(home, ".config", "tempo", "agent.env"),
    statePath: join(home, ".tempo-agent", `${device}.json`),
    lockPath: join(
      process.platform === "darwin" ? join(home, "Library", "Application Support", "Tempo") : join(home, ".tempo-agent"),
      "agent.lock",
    ),
  };
}

/** A tiny KEY=value reader; comments and blank lines are ignored. */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readSettings(path: string): Promise<AgentSettings> {
  const text = await readText(path);
  if (!text) return {};
  try {
    return JSON.parse(text) as AgentSettings;
  } catch {
    throw new Error(`The manager settings at ${path} are not valid JSON.`);
  }
}

/**
 * Re-read the kill switch from disk so a pause made in the app stops the next
 * write even when the run already loaded its settings. An unreadable file
 * keeps the pause state the run started with.
 */
export async function isPaused(config: AgentConfig): Promise<boolean> {
  try {
    const settings = await readSettings(config.configPath);
    return settings.paused ?? config.paused;
  } catch {
    return config.paused;
  }
}

/** Merge a patch into the JSON settings, atomically and owner-readable. */
export async function saveSettings(path: string, patch: Partial<AgentSettings>): Promise<AgentSettings> {
  const current = await readSettings(path);
  const next: AgentSettings = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    (next as Record<string, unknown>)[key] = value;
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
  return next;
}

function envValue(env: Record<string, string>, key: string, fallback: string): string {
  const value = process.env[key] ?? env[key];
  // An empty line in agent.env means "not set", matching envNumber/envBool.
  return value == null || value.trim() === "" ? fallback : value;
}

function envNumber(env: Record<string, string>, key: string, fallback: number): number {
  const raw = process.env[key] ?? env[key];
  if (raw == null || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function envList(env: Record<string, string>, key: string, fallback: string[]): string[] {
  const raw = process.env[key] ?? env[key];
  if (raw == null) return fallback;
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function envBool(env: Record<string, string>, key: string, fallback: boolean): boolean {
  const raw = process.env[key] ?? env[key];
  if (raw == null || raw === "") return fallback;
  return !["0", "false", "no", "off"].includes(raw.toLowerCase());
}

/** Read a secret from the login Keychain, if it is there. Missing is fine. */
async function keychainSecret(account: string): Promise<string> {
  if (process.platform !== "darwin") return "";
  try {
    const { stdout } = await run("security", [
      "find-generic-password",
      "-s",
      "tempo-agent",
      "-a",
      account,
      "-w",
    ]);
    return stdout.trim();
  } catch {
    return "";
  }
}

export interface LoadConfigOptions {
  folder?: string | null;
  device?: string;
  state?: string;
  configPath?: string;
  envPath?: string;
}

export async function loadConfig(options: LoadConfigOptions = {}): Promise<AgentConfig> {
  const device = options.device ?? "tempo-agent";
  const paths = configPaths(device);
  const configPath = options.configPath ?? paths.configPath;
  const envPath = options.envPath ?? paths.envPath;
  const settings = await readSettings(configPath);
  const env = parseEnvFile((await readText(envPath)) ?? "");

  const folder = options.folder ?? settings.folder ?? envValue(env, "TEMPO_FOLDER", "") ?? null;
  const baseUrl = envValue(env, "TEMPO_AI_BASE_URL", settings.baseUrl ?? DEFAULTS.baseUrl);
  const model = envValue(env, "TEMPO_AI_MODEL", settings.model ?? DEFAULTS.model);
  // Empty placeholders are absent, not secrets: a blank line in agent.env must
  // not stop the Keychain (or a later source) from supplying the key.
  const apiKey =
    process.env.TEMPO_AI_API_KEY?.trim() ||
    env.TEMPO_AI_API_KEY?.trim() ||
    (await keychainSecret("ai"));

  const emailUser = envValue(env, "TEMPO_IMAP_USER", settings.emailUser ?? DEFAULTS.emailUser);
  const imapPassword =
    process.env.TEMPO_IMAP_PASSWORD?.trim() ||
    env.TEMPO_IMAP_PASSWORD?.trim() ||
    (await keychainSecret("imap"));

  return {
    device,
    folder: folder ? folder : null,
    statePath: options.state ?? paths.statePath,
    configPath,
    envPath,
    lockPath: paths.lockPath,
    baseUrl,
    model,
    apiKey,
    imap: {
      host: envValue(env, "TEMPO_IMAP_HOST", settings.emailHost ?? DEFAULTS.emailHost),
      port: envNumber(env, "TEMPO_IMAP_PORT", settings.emailPort ?? DEFAULTS.emailPort),
      user: emailUser,
      password: imapPassword,
    },
    watchLabels: envList(env, "TEMPO_WATCH_LABELS", settings.watchLabels ?? DEFAULTS.watchLabels),
    allowlistedSenders: envList(
      env,
      "TEMPO_ALLOWLISTED_SENDERS",
      settings.allowlistedSenders ?? DEFAULTS.allowlistedSenders,
    ),
    dailyTokenBudget: envNumber(
      env,
      "TEMPO_DAILY_TOKEN_BUDGET",
      settings.dailyTokenBudget ?? DEFAULTS.dailyTokenBudget,
    ),
    askDailyBudget: envNumber(
      env,
      "TEMPO_ASK_DAILY_BUDGET",
      settings.askDailyBudget ?? DEFAULTS.askDailyBudget,
    ),
    maxWritesPerRun: envNumber(
      env,
      "TEMPO_MAX_WRITES_PER_RUN",
      settings.maxWritesPerRun ?? DEFAULTS.maxWritesPerRun,
    ),
    quietHours: envValue(env, "TEMPO_QUIET_HOURS", settings.quietHours ?? DEFAULTS.quietHours),
    learningMode: envBool(env, "TEMPO_LEARNING_MODE", settings.learningMode ?? DEFAULTS.learningMode),
    paused: envBool(env, "TEMPO_PAUSED", settings.paused ?? DEFAULTS.paused),
    emailEnabled: envBool(env, "TEMPO_EMAIL_ENABLED", settings.emailEnabled ?? DEFAULTS.emailEnabled),
  };
}

export function isConfigured(config: AgentConfig): boolean {
  return Boolean(config.baseUrl && config.model && config.apiKey);
}

export function createClient(config: AgentConfig): ModelClient {
  if (!isConfigured(config)) {
    throw new Error(
      "The manager has no model configured. Set TEMPO_AI_BASE_URL, TEMPO_AI_MODEL and TEMPO_AI_API_KEY in " +
        `${config.envPath} (or the tempo-agent Keychain entry).`,
    );
  }
  return new OpenAICompatibleClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
  });
}

/** "22:00-08:00" in local time; a single hour is a one-hour window at night. */
export function isQuietHours(now: number, window: string): boolean {
  const match = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(window.trim());
  if (!match) return false;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  if (start === end) return false;
  const date = new Date(now);
  const minute = date.getHours() * 60 + date.getMinutes();
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function localDay(now: number): string {
  const date = new Date(now);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
