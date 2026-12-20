/** The owner's rules for what the dock's agents may do. Stored in <home>/policy.json (mode 600). */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PresetId } from "./detect.ts";

/** read: look at accounts, chats and messages. send: read, and send messages. Edit, delete and forward are never granted. */
export type Level = "read" | "send";

export interface Policy {
  /** Which agents may start a session. */
  presets: Record<PresetId, boolean>;
  level: Level;
  /** Account ids a session key may reach; null means every account. */
  accountIds: string[] | null;
  /** How long a session's agent key lives, in hours; null means it never expires. */
  ttlHours: number | null;
}

export const DEFAULT_POLICY: Policy = {
  presets: { claude: true, codex: true },
  level: "send",
  accountIds: null,
  ttlHours: null,
};

export const TTL_CHOICES = [1, 4, 12, 24, 72, 168, null] as const;

const READ_SCOPES = ["accounts:read", "chats:read", "messages:read", "folders:read"] as const;

export const scopesFor = (level: Level): string[] => (level === "send" ? [...READ_SCOPES, "messages:send"] : [...READ_SCOPES]);

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Strict parse of a whole policy (PUT body); null when anything is off. */
export function parsePolicy(v: unknown): Policy | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const p = o.presets as Record<string, unknown> | undefined;
  if (!p || typeof p !== "object" || typeof p.claude !== "boolean" || typeof p.codex !== "boolean") return null;
  if (o.level !== "read" && o.level !== "send") return null;
  let accountIds: string[] | null = null;
  if (o.accountIds !== null && o.accountIds !== undefined) {
    if (!Array.isArray(o.accountIds) || o.accountIds.length === 0 || o.accountIds.length > 64) return null;
    if (!o.accountIds.every((a) => typeof a === "string" && ACCOUNT_ID.test(a))) return null;
    accountIds = [...new Set(o.accountIds as string[])];
  }
  if (!(TTL_CHOICES as readonly (number | null)[]).includes(o.ttlHours as number | null)) return null;
  return { presets: { claude: p.claude, codex: p.codex }, level: o.level, accountIds, ttlHours: o.ttlHours as number | null };
}

export class PolicyStore {
  private current: Policy = structuredClone(DEFAULT_POLICY);
  readonly file: string;

  constructor(home: string) {
    this.file = join(home, "policy.json");
  }

  /** Reads the file once at start; a missing or broken file leaves the defaults. */
  async load(): Promise<void> {
    try {
      const p = parsePolicy(JSON.parse(await readFile(this.file, "utf8")));
      if (p) this.current = p;
    } catch {}
  }

  get(): Policy {
    return structuredClone(this.current);
  }

  async set(p: Policy): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = this.file + ".tmp";
    await writeFile(tmp, JSON.stringify(p, null, 2) + "\n", { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, this.file);
    this.current = structuredClone(p);
  }
}
