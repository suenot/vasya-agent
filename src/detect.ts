/** Finds the owner's agent CLIs: common install paths first, then the login shell's PATH. */
import { access, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type PresetId = "claude" | "codex";
export const PRESETS: { id: PresetId; label: string }[] = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
];

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function viaLoginShell(shell: string, bin: string): Promise<string | null> {
  try {
    const proc = Bun.spawn([shell, "-l", "-c", 'command -v "$0"', bin], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    });
    const timer = setTimeout(() => proc.kill(), 5000);
    const out = (await new Response(proc.stdout).text()).trim().split("\n").pop() ?? "";
    clearTimeout(timer);
    return out.startsWith("/") && (await executable(out)) ? out : null;
  } catch {
    return null;
  }
}

export async function findBinary(bin: string, shell: string, home = homedir()): Promise<string | null> {
  for (const dir of [join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", join(home, ".bun/bin"), join(home, ".npm-global/bin")]) {
    const p = join(dir, bin);
    if (await executable(p)) return p;
  }
  return viaLoginShell(shell, bin);
}

export class Detector {
  private cache: { at: number; found: Record<PresetId, string | null> } | null = null;

  constructor(private shell: string) {}

  async presets(): Promise<Record<PresetId, string | null>> {
    if (this.cache && Date.now() - this.cache.at < 5 * 60_000) return this.cache.found;
    const [claude, codex] = await Promise.all([findBinary("claude", this.shell), findBinary("codex", this.shell)]);
    const found = { claude, codex };
    this.cache = { at: Date.now(), found };
    return found;
  }
}
