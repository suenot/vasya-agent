/** Builds a real dock session: agent key, session files, CLI argv. */
import type { Config } from "./config.ts";
import type { Detector, PresetId } from "./detect.ts";
import { randomToken } from "./guards.ts";
import type { Launch } from "./sessions.ts";
import {
  claudeArgs,
  codexArgs,
  hasClaudeHistory,
  loginShellArgv,
  removeSessionFiles,
  workDir,
  writeSessionFiles,
} from "./session-files.ts";
import { type PolicyStore, scopesFor } from "./policy.ts";
import { createAgentKey, revokeAgentKey } from "./vasya.ts";

export class PresetUnavailableError extends Error {}
/** The owner switched this agent off in the policy. */
export class PresetDisabledError extends Error {}
export class AgentKeyError extends Error {}

/** The spawned CLI gets a plain environment; its login shell rebuilds the owner's own. */
export function baseEnv(src: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = { TERM: "xterm-256color", COLORTERM: "truecolor" };
  for (const k of ["HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG", "LC_ALL", "TMPDIR"]) {
    const v = src[k];
    if (v) env[k] = v;
  }
  env.LANG ??= "en_US.UTF-8";
  return env;
}

export function realLauncher(cfg: Config, detector: Detector, policy: PolicyStore) {
  return (preset: PresetId, ownerToken: string) =>
    async (id: string): Promise<Launch> => {
      const rules = policy.get();
      if (!rules.presets[preset]) throw new PresetDisabledError(preset + " is switched off in the policy");
      const bin = (await detector.presets())[preset];
      if (!bin) throw new PresetUnavailableError(preset + " is not installed");
      const sessionToken = randomToken();
      let key;
      try {
        key = await createAgentKey(cfg.apiUrl, ownerToken, "vasya-agent " + preset + " " + id, {
          scopes: scopesFor(rules.level),
          accountIds: rules.accountIds,
          ttlSecs: rules.ttlHours === null ? null : rules.ttlHours * 3600,
        });
      } catch (e) {
        throw new AgentKeyError(String((e as Error)?.message ?? e));
      }
      const cleanup = async () => {
        await revokeAgentKey(cfg.apiUrl, ownerToken, key.id);
        await removeSessionFiles(cfg, id);
      };
      try {
        const files = await writeSessionFiles(cfg, id, {
          agentUrl: "http://127.0.0.1:" + cfg.port,
          sessionToken,
          apiUrl: cfg.apiUrl,
          agentKey: key.secret,
          mcpEntry: cfg.mcpEntry ?? null,
        });
        const args =
          preset === "claude"
            ? claudeArgs(files, await hasClaudeHistory(workDir(cfg)))
            : codexArgs(cfg, files, !!cfg.mcpEntry);
        return { argv: loginShellArgv(cfg.shell, bin, args), cwd: workDir(cfg), env: baseEnv(), cleanup, sessionToken };
      } catch (e) {
        await cleanup();
        throw e;
      }
    };
}
