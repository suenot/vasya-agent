/** Per-session files under <home>/sessions/<id>: dir 700, files 600. */
import { chmod, mkdir, open, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { dockRules } from "./rules.ts";

/** Everything secret for one session, read by mcp.ts, mcp-env.ts and hook.ts. */
export interface SessionSecrets {
  agentUrl: string;
  sessionToken: string;
  apiUrl: string;
  agentKey: string | null;
  mcpEntry: string | null;
}

export interface SessionFiles {
  dir: string;
  mcpConfig: string;
  settings: string;
  /** The dock rules with the owner's private rules, as read when the session started. */
  rules: string;
}

/** Tools the dock may use without a prompt: reading and the UI. Sends still ask. */
export const ALLOWED_TOOLS = [
  "mcp__vasya-ui__screen",
  "mcp__vasya-ui__open_chat",
  "mcp__vasya-ui__switch_account",
  "mcp__vasya-ui__page_list",
  "mcp__vasya-ui__page_write",
  "mcp__vasya-ui__page_delete",
  "mcp__vasya-ui__page_show",
  ...[
    "list_accounts", "list_chats", "get_contacts", "get_messages", "search_messages", "search_all_messages",
    "global_search", "get_forum_topics", "list_folders", "get_tabs", "list_providers", "list_provider_accounts",
    "list_provider_chats", "get_provider_messages", "get_account_avatar", "get_chat_photo", "get_user_photos",
    "download_media",
  ].map((t) => "mcp__vasya__" + t),
];

/** Tools the session key cannot use anyway; hidden so the agent does not try them. */
export const DISALLOWED_TOOLS = [
  "edit_message", "delete_messages", "forward_messages", "pin_message", "unpin_message", "delete_chat",
  "delete_account", "request_login_code", "verify_login_code", "submit_2fa_password", "create_group",
  "create_channel", "save_folder", "delete_folder", "save_tabs",
].map((t) => "mcp__vasya__" + t);

export const sessionsDir = (cfg: Config) => join(cfg.home, "sessions");
export const workDir = (cfg: Config) => join(cfg.home, "work");

const q = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";

async function writePrivate(path: string, content: string): Promise<void> {
  await writeFile(path, content, { mode: 0o600 });
  await chmod(path, 0o600);
}

/** Codex reads its rules from AGENTS.md in the working dir. */
async function writeAgentsFile(cfg: Config): Promise<string> {
  const rules = await dockRules(cfg);
  await writePrivate(join(workDir(cfg), "AGENTS.md"), "# VasyaApp agent dock\n\n" + rules + "\n");
  return rules;
}

export async function prepareHome(cfg: Config): Promise<void> {
  await mkdir(cfg.home, { recursive: true, mode: 0o700 });
  await chmod(cfg.home, 0o700);
  // Sessions never outlive the process: drop what a crash left behind.
  await rm(sessionsDir(cfg), { recursive: true, force: true });
  await mkdir(sessionsDir(cfg), { recursive: true, mode: 0o700 });
  await mkdir(workDir(cfg), { recursive: true, mode: 0o700 });
  const clientLanguages = join(workDir(cfg), "client-languages.txt");
  await (await open(clientLanguages, "a", 0o600)).close();
  await chmod(clientLanguages, 0o600);
  await writeAgentsFile(cfg);
}

export async function writeSessionFiles(cfg: Config, id: string, secrets: SessionSecrets): Promise<SessionFiles> {
  const dir = join(sessionsDir(cfg), id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  await writePrivate(join(dir, "session.json"), JSON.stringify(secrets));
  const servers: Record<string, unknown> = {
    "vasya-ui": { command: cfg.runtime, args: [join(cfg.srcDir, "mcp.ts"), dir] },
  };
  if (secrets.mcpEntry && secrets.agentKey) {
    servers.vasya = { command: cfg.runtime, args: [join(cfg.srcDir, "mcp-env.ts"), dir] };
  }
  const mcpConfig = join(dir, "mcp.json");
  await writePrivate(mcpConfig, JSON.stringify({ mcpServers: servers }, null, 2));
  const hook = [cfg.runtime, join(cfg.srcDir, "hook.ts"), dir].map(q).join(" ");
  const settings = join(dir, "settings.json");
  await writePrivate(
    settings,
    JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: hook, timeout: 5 }] }] } }, null, 2),
  );
  return { dir, mcpConfig, settings, rules: await writeAgentsFile(cfg) };
}

export async function removeSessionFiles(cfg: Config, id: string): Promise<void> {
  await rm(join(sessionsDir(cfg), id), { recursive: true, force: true });
}

/** Claude Code keeps conversations per working dir; continue the last one when there is one. */
export async function hasClaudeHistory(dir: string, home = homedir()): Promise<boolean> {
  const p = join(home, ".claude", "projects", dir.replace(/[^a-zA-Z0-9]/g, "-"));
  if (!existsSync(p)) return false;
  try {
    return (await readdir(p)).some((f) => f.endsWith(".jsonl"));
  } catch {
    return false;
  }
}

export function claudeArgs(files: SessionFiles, resume: boolean): string[] {
  return [
    // No --strict-mcp-config: the owner's own MCP servers (user and project scope) load beside the dock's two.
    "--mcp-config", files.mcpConfig,
    "--settings", files.settings,
    "--append-system-prompt", files.rules,
    "--allowedTools", ALLOWED_TOOLS.join(","),
    "--disallowedTools", DISALLOWED_TOOLS.join(","),
    ...(resume ? ["--continue"] : []),
  ];
}

/** Codex: the same two MCP servers through -c overrides (no secrets on the command line). */
export function codexArgs(cfg: Config, files: SessionFiles, withVasya: boolean): string[] {
  const server = (name: string, script: string) => [
    "-c", "mcp_servers." + name + ".command=" + JSON.stringify(cfg.runtime),
    "-c", "mcp_servers." + name + ".args=" + JSON.stringify([join(cfg.srcDir, script), files.dir]),
  ];
  return [...server("vasya_ui", "mcp.ts"), ...(withVasya ? server("vasya", "mcp-env.ts") : [])];
}

/** Runs the CLI through the owner's login shell, so PATH and the CLI's own setup match a normal terminal. */
export function loginShellArgv(shell: string, bin: string, args: string[]): string[] {
  return [shell, "-l", "-i", "-c", 'exec "$0" "$@"', bin, ...args];
}
