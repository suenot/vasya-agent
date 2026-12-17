/** Reads a session's secrets file (written by session-files.ts, mode 600). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionSecrets } from "./session-files.ts";

export function readSecrets(dir: string | undefined): SessionSecrets {
  if (!dir) throw new Error("usage: <script> <session dir>");
  const s = JSON.parse(readFileSync(join(dir, "session.json"), "utf8")) as SessionSecrets;
  if (typeof s.agentUrl !== "string" || typeof s.sessionToken !== "string") throw new Error("bad session.json");
  return s;
}
