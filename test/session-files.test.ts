import { expect, test } from "bun:test";
import { mkdtempSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { ALLOWED_TOOLS, claudeArgs, codexArgs, loginShellArgv, prepareHome, writeSessionFiles } from "../src/session-files.ts";

test("session files are private and carry no secret on the command line", async () => {
  const home = mkdtempSync(join(tmpdir(), "va-"));
  const cfg = loadConfig({ VASYA_AGENT_HOME: home, VASYA_MCP_ENTRY: "/x/vasya-mcp/dist/index.js" });
  await prepareHome(cfg);
  const files = await writeSessionFiles(cfg, "s1", {
    agentUrl: "http://127.0.0.1:8792", sessionToken: "SESSIONTOKEN", apiUrl: "http://127.0.0.1:8790",
    agentKey: "vk_SECRET", mcpEntry: cfg.mcpEntry!,
  });
  expect(statSync(files.dir).mode & 0o777).toBe(0o700);
  for (const f of ["session.json", "mcp.json", "settings.json"]) expect(statSync(join(files.dir, f)).mode & 0o777).toBe(0o600);
  const mcp = JSON.parse(readFileSync(files.mcpConfig, "utf8"));
  expect(Object.keys(mcp.mcpServers).sort()).toEqual(["vasya", "vasya-ui"]);
  const settings = readFileSync(files.settings, "utf8");
  expect(settings).toContain("UserPromptSubmit");
  const argv = [...claudeArgs(files, false), ...codexArgs(cfg, files, true), readFileSync(files.mcpConfig, "utf8"), settings];
  for (const a of argv) {
    expect(a).not.toContain("vk_SECRET");
    expect(a).not.toContain("SESSIONTOKEN");
  }
  const c = claudeArgs(files, true);
  expect(c).not.toContain("--strict-mcp-config");
  expect(c).toContain("--mcp-config");
  expect(c).toContain("--continue");
  expect(c[c.indexOf("--allowedTools") + 1]).toBe(ALLOWED_TOOLS.join(","));
  expect(ALLOWED_TOOLS.some((t) => t.includes("send"))).toBe(false);
  expect(loginShellArgv("/bin/zsh", "/bin/claude", ["--x"])).toEqual(["/bin/zsh", "-l", "-i", "-c", 'exec "$0" "$@"', "/bin/claude", "--x"]);
});
