import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface Config {
  /** Always loopback: the terminal is a shell for whoever reaches it. */
  host: "127.0.0.1";
  port: number;
  /** Exact origins of the VasyaApp web UI allowed to use the browser routes. */
  origins: string[];
  /** vasya-server base URL, without /api/v1. */
  apiUrl: string;
  /** State folder: sessions/ (configs, 700) and work/ (the agent's working dir). */
  home: string;
  /** Pages the agent draws for the rail: <pagesDir>/<id>.html. */
  pagesDir: string;
  /** vasya-mcp entry (dist/index.js). Without it the session gets only vasya-ui. */
  mcpEntry?: string;
  /** The Bun binary running this process, reused for the MCP servers and the hook. */
  runtime: string;
  /** This repository's src folder (mcp.ts, hook.ts, mcp-env.ts live here). */
  srcDir: string;
  shell: string;
  maxSessions: number;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const port = Number(env.VASYA_AGENT_PORT ?? 8792);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("VASYA_AGENT_PORT must be a port number, got " + JSON.stringify(env.VASYA_AGENT_PORT));
  }
  const origins = (env.VASYA_AGENT_ORIGINS ?? "http://127.0.0.1:8791,http://localhost:8791")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const home = env.VASYA_AGENT_HOME ?? join(homedir(), ".vasya-agent");
  return {
    host: "127.0.0.1",
    port,
    origins,
    apiUrl: (env.VASYA_API_URL ?? "http://127.0.0.1:8790").replace(/\/+$/, ""),
    home,
    pagesDir: env.VASYA_AGENT_PAGES ? resolve(env.VASYA_AGENT_PAGES) : join(home, "pages"),
    mcpEntry: env.VASYA_MCP_ENTRY ? resolve(env.VASYA_MCP_ENTRY) : undefined,
    runtime: process.execPath,
    srcDir: import.meta.dir,
    shell: env.SHELL && env.SHELL.startsWith("/") ? env.SHELL : "/bin/zsh",
    maxSessions: 4,
  };
}
