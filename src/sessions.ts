/** Terminal sessions: one PTY process each, a replay buffer, one viewer at a time. */
import type { Subprocess } from "bun";
import { randomToken } from "./guards.ts";
import type { PresetId } from "./detect.ts";

export const RING_BYTES = 512 * 1024;
const BATCH_MS = 16;
const MAX_VIEWER_BUFFER = 4 * 1024 * 1024;

export interface Viewer {
  send(data: string | Uint8Array): number;
  close(code?: number, reason?: string): void;
  getBufferedAmount(): number;
}

export interface Launch {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  /** Runs once after the process exits (revoke the key, remove files). */
  cleanup?: () => Promise<void>;
  /** Secret the session's MCP servers and hook use to call vasya-agent back. */
  sessionToken: string;
}

export interface SessionInfo {
  id: string;
  preset: PresetId;
  createdAt: number;
  alive: boolean;
  exitCode: number | null;
  viewers: number;
}

interface Terminal {
  write(data: string | Uint8Array): number;
  resize(cols: number, rows: number): void;
  close(): void;
}

export class Session {
  readonly createdAt = Date.now();
  alive = true;
  exitCode: number | null = null;
  readonly exited: Promise<void>;
  private chunks: Uint8Array[] = [];
  private size = 0;
  private pending: Uint8Array[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private viewer: Viewer | null = null;
  private proc: Subprocess;
  private term: Terminal;
  private cols = 100;
  private rows = 30;
  private redraw = false;
  private killTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly id: string,
    readonly preset: PresetId,
    readonly sessionToken: string,
    launch: Launch,
  ) {
    this.proc = Bun.spawn(launch.argv, {
      cwd: launch.cwd,
      env: launch.env,
      terminal: {
        cols: this.cols,
        rows: this.rows,
        data: (_t: unknown, bytes: Uint8Array) => this.output(bytes),
      },
    } as Parameters<typeof Bun.spawn>[1]);
    this.term = (this.proc as unknown as { terminal: Terminal }).terminal;
    this.exited = this.proc.exited.then(async (code) => {
      this.alive = false;
      this.exitCode = code;
      if (this.killTimer) clearTimeout(this.killTimer);
      this.output(new TextEncoder().encode("\r\n[process exited with code " + code + "]\r\n"));
      this.flush();
      this.viewer?.send(JSON.stringify({ op: "exit", code }));
      try {
        this.term.close();
      } catch {}
      await launch.cleanup?.().catch(() => undefined);
    });
  }

  info(): SessionInfo {
    return { id: this.id, preset: this.preset, createdAt: this.createdAt, alive: this.alive, exitCode: this.exitCode, viewers: this.viewer ? 1 : 0 };
  }

  private output(bytes: Uint8Array): void {
    const copy = bytes.slice();
    this.chunks.push(copy);
    this.size += copy.length;
    while (this.size > RING_BYTES && this.chunks.length > 1) this.size -= this.chunks.shift()!.length;
    if (!this.viewer) return;
    this.pending.push(copy);
    this.timer ??= setTimeout(() => this.flush(), BATCH_MS);
  }

  private flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const v = this.viewer;
    if (!v || this.pending.length === 0) {
      this.pending = [];
      return;
    }
    const out = concat(this.pending);
    this.pending = [];
    if (v.getBufferedAmount() > MAX_VIEWER_BUFFER) {
      // A viewer that cannot keep up reconnects and gets the replay.
      this.detach(v);
      v.close(4408, "viewer too slow");
      return;
    }
    v.send(out);
  }

  snapshot(): Uint8Array {
    return concat(this.chunks);
  }

  /** The newest viewer wins; the previous one is told why it was closed. */
  attach(v: Viewer): void {
    if (this.viewer && this.viewer !== v) this.viewer.close(4409, "opened in another window");
    this.viewer = v;
    this.pending = [];
    this.redraw = true;
    v.send(this.snapshot());
    v.send(JSON.stringify({ op: "ready", sessionId: this.id, preset: this.preset, alive: this.alive, exitCode: this.exitCode }));
  }

  detach(v: Viewer): void {
    if (this.viewer === v) {
      this.viewer = null;
      this.pending = [];
    }
  }

  write(data: string | Uint8Array): void {
    if (this.alive) this.term.write(data);
  }

  resize(cols: number, rows: number): void {
    if (!this.alive) return;
    const c = Math.max(2, Math.min(500, Math.floor(cols)));
    const r = Math.max(2, Math.min(500, Math.floor(rows)));
    if (c === this.cols && r === this.rows) {
      if (!this.redraw) return;
      // Same size after a reattach: nudge the size so the TUI repaints.
      this.term.resize(c, Math.max(2, r - 1));
    }
    this.redraw = false;
    this.cols = c;
    this.rows = r;
    this.term.resize(c, r);
  }

  /** SIGHUP like a closed terminal window, SIGKILL after 3 s. */
  kill(): Promise<void> {
    if (this.alive) {
      try {
        this.proc.kill("SIGHUP");
      } catch {}
      this.killTimer ??= setTimeout(() => {
        try {
          this.proc.kill("SIGKILL");
        } catch {}
      }, 3000);
    }
    return this.exited;
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export class SessionLimitError extends Error {}

export class SessionManager {
  private sessions = new Map<string, Session>();
  private tickets = new Map<string, { sessionId: string; until: number }>();

  constructor(private max = 4) {}

  list(): Session[] {
    return [...this.sessions.values()];
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  live(): Session[] {
    return this.list().filter((s) => s.alive);
  }

  async create(preset: PresetId, launch: (id: string) => Promise<Launch>): Promise<Session> {
    // Dead sessions stay listed (their replay) until the limit needs the room.
    if (this.sessions.size >= this.max) {
      for (const s of this.list()) if (!s.alive) this.sessions.delete(s.id);
    }
    if (this.sessions.size >= this.max) throw new SessionLimitError("at most " + this.max + " sessions");
    const id = randomToken(9);
    const l = await launch(id);
    let s: Session;
    try {
      s = new Session(id, preset, l.sessionToken, l);
    } catch (e) {
      await l.cleanup?.().catch(() => undefined);
      throw e;
    }
    this.sessions.set(id, s);
    return s;
  }

  async remove(id: string): Promise<boolean> {
    const s = this.sessions.get(id);
    if (!s) return false;
    this.sessions.delete(id);
    await s.kill();
    return true;
  }

  ticket(sessionId: string, now = Date.now()): string {
    for (const [t, v] of this.tickets) if (v.until < now) this.tickets.delete(t);
    const t = randomToken();
    this.tickets.set(t, { sessionId, until: now + 30_000 });
    return t;
  }

  /** Single use, 30 s. */
  redeem(ticket: unknown, now = Date.now()): Session | null {
    if (typeof ticket !== "string") return null;
    const v = this.tickets.get(ticket);
    if (!v) return null;
    this.tickets.delete(ticket);
    if (v.until < now) return null;
    return this.sessions.get(v.sessionId) ?? null;
  }

  bySessionToken(token: string | null, same: (a: string, b: string) => boolean): Session | null {
    if (!token) return null;
    for (const s of this.sessions.values()) if (s.alive && same(s.sessionToken, token)) return s;
    return null;
  }

  async shutdown(): Promise<void> {
    await Promise.all(this.list().map((s) => this.remove(s.id)));
  }
}
