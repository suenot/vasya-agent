#!/usr/bin/env bun
/**
 * Starts vasya-mcp (the data tools) with the session's agent key in its environment,
 * so the key never sits on a command line or in mcp.json. Usage: bun src/mcp-env.ts <session dir>
 */
import { readSecrets } from "./secrets.ts";

const s = readSecrets(process.argv[2]);
if (!s.mcpEntry || !s.agentKey) {
  console.error("vasya-mcp is not configured (VASYA_MCP_ENTRY) or the session has no agent key");
  process.exit(1);
}
const child = Bun.spawn([process.execPath, s.mcpEntry], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
  env: { ...process.env, VASYA_API_URL: s.apiUrl, VASYA_AGENT_KEY: s.agentKey },
});
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => child.kill(sig));
process.exit(await child.exited);
