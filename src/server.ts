/** HTTP + WebSocket API of vasya-agent. */
import type { Server, ServerWebSocket } from "bun";
import type { Config } from "./config.ts";
import { PRESETS, type PresetId } from "./detect.ts";
import { FocusStore, parseFocus } from "./focus.ts";
import { bearer, corsHeaders, hostIsLoopback, originAllowed, sameToken } from "./guards.ts";
import { AgentKeyError, PresetDisabledError, PresetUnavailableError } from "./launcher.ts";
import { UpstreamError } from "./owner.ts";
import { MAX_PAGE_BYTES, PAGE_ID, PagesStore } from "./pages.ts";
import { parsePolicy, PolicyStore } from "./policy.ts";
import { type Launch, type Session, SessionLimitError, SessionManager, type Viewer } from "./sessions.ts";
import { parseCommand, UiBus } from "./ui-bus.ts";
import { VERSION } from "./version.ts";

export interface Deps {
  cfg: Config;
  verifyOwner(token: string | null): Promise<boolean>;
  launcher(preset: PresetId, ownerToken: string): (id: string) => Promise<Launch>;
  presets(): Promise<Record<PresetId, string | null>>;
  policy?: PolicyStore;
  sessions?: SessionManager;
  focus?: FocusStore;
  bus?: UiBus;
  pages?: PagesStore;
}

interface WsData {
  session: Session | null;
  viewer: Viewer | null;
  authTimer: ReturnType<typeof setTimeout> | null;
}

const MAX_BODY = 64 * 1024;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? headers : { "content-type": "application/json", ...headers },
  });
}

async function readJson(req: Request, max = MAX_BODY): Promise<unknown> {
  const text = await req.text();
  if (text.length > max) throw new RangeError("body too large");
  return text ? JSON.parse(text) : {};
}

const isPreset = (v: unknown): v is PresetId => v === "claude" || v === "codex";

export function createServer(deps: Deps) {
  const { cfg } = deps;
  const policy = deps.policy ?? new PolicyStore(cfg.home);
  const sessions = deps.sessions ?? new SessionManager(cfg.maxSessions);
  const focus = deps.focus ?? new FocusStore();
  const bus = deps.bus ?? new UiBus();
  const pages = deps.pages ?? new PagesStore(cfg.pagesDir);

  /** Browser routes: loopback Host, exact Origin, not cross-site, the owner's vasya session token. */
  async function browser(req: Request): Promise<{ origin: string; token: string } | Response> {
    if (!hostIsLoopback(req.headers.get("host"), cfg.port)) return json(403, { error: "bad_host" });
    const origin = req.headers.get("origin");
    if (!originAllowed(origin, cfg.origins)) return json(403, { error: "bad_origin" });
    const cors = corsHeaders(origin);
    if (req.headers.get("sec-fetch-site") === "cross-site") return json(403, { error: "cross_site" }, cors);
    const token = bearer(req);
    try {
      if (!token || !(await deps.verifyOwner(token))) return json(401, { error: "unauthorized" }, cors);
    } catch (e) {
      if (e instanceof UpstreamError) return json(502, { error: "vasya_server_unreachable" }, cors);
      throw e;
    }
    return { origin, token };
  }

  /** Routes for the session's MCP server and hook: loopback, no Origin, the session token. */
  function agent(req: Request): Session | Response {
    if (!hostIsLoopback(req.headers.get("host"), cfg.port)) return json(403, { error: "bad_host" });
    if (req.headers.get("origin") !== null) return json(403, { error: "browser_not_allowed" });
    const s = sessions.bySessionToken(bearer(req), sameToken);
    return s ?? json(401, { error: "unauthorized" });
  }

  async function status() {
    const found = await deps.presets();
    return {
      version: VERSION,
      presets: PRESETS.map((p) => ({ ...p, available: !!found[p.id], enabled: policy.get().presets[p.id] })),
      policy: policy.get(),
      sessions: sessions.list().map((s) => s.info()),
      uiViewers: bus.viewers,
      focus: focus.read().state,
      vasyaTools: !!cfg.mcpEntry,
    };
  }

  async function createSession(preset: PresetId, token: string, cors: Record<string, string>): Promise<Response | Session> {
    try {
      return await sessions.create(preset, deps.launcher(preset, token));
    } catch (e) {
      if (e instanceof SessionLimitError) return json(429, { error: "too_many_sessions" }, cors);
      if (e instanceof PresetUnavailableError) return json(409, { error: "preset_unavailable" }, cors);
      if (e instanceof PresetDisabledError) return json(403, { error: "preset_disabled" }, cors);
      if (e instanceof AgentKeyError) return json(502, { error: "agent_key_failed" }, cors);
      throw e;
    }
  }

  function stream(req: Request, server: Server<WsData>, cors: Record<string, string>): Response {
    server.timeout(req, 0);
    const enc = new TextEncoder();
    let off = () => {};
    let ping: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        const send = (event: string, data: unknown) => {
          try {
            ctrl.enqueue(enc.encode("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"));
          } catch {
            off();
          }
        };
        off = bus.subscribe(send);
        send("hello", { version: VERSION });
        void pages.list().then((list) => send("pages", { pages: list }));
        ping = setInterval(() => {
          try {
            ctrl.enqueue(enc.encode(": ping\n\n"));
          } catch {
            off();
            clearInterval(ping);
          }
        }, 15_000);
      },
      cancel() {
        off();
        clearInterval(ping);
      },
    });
    req.signal.addEventListener("abort", () => {
      off();
      clearInterval(ping);
    });
    return new Response(body, {
      headers: { ...cors, "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" },
    });
  }

  async function fetch(req: Request, server: Server<WsData>): Promise<Response | undefined> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    if (path === "/healthz" && method === "GET") {
      if (!hostIsLoopback(req.headers.get("host"), cfg.port)) return json(403, { error: "bad_host" });
      return json(200, { status: "ok", version: VERSION, sessions: sessions.live().length });
    }

    if (path === "/terminal") {
      if (!hostIsLoopback(req.headers.get("host"), cfg.port)) return json(403, { error: "bad_host" });
      if (!originAllowed(req.headers.get("origin"), cfg.origins)) return json(403, { error: "bad_origin" });
      const ok = server.upgrade(req, { data: { session: null, viewer: null, authTimer: null } });
      return ok ? undefined : json(400, { error: "websocket_expected" });
    }

    // Agent-side routes (MCP server and hook of a live session).
    if (path === "/api/v1/focus" && method === "GET") {
      const s = agent(req);
      return s instanceof Response ? s : json(200, focus.read());
    }
    if (path === "/api/v1/ui/commands" && method === "POST") {
      const s = agent(req);
      if (s instanceof Response) return s;
      let cmd;
      try {
        cmd = parseCommand(await readJson(req));
      } catch {
        cmd = null;
      }
      if (!cmd) return json(400, { error: "bad_command" });
      return json(200, await bus.dispatch(cmd, focus));
    }

    // The agent's pages: list, write, delete (the session's MCP server).
    if (path === "/api/v1/agent/pages" && method === "GET") {
      const s = agent(req);
      return s instanceof Response ? s : json(200, { dir: pages.dir, pages: await pages.list() });
    }
    const agentPage = /^\/api\/v1\/agent\/pages\/([^/]+)$/.exec(path);
    if (agentPage && (method === "PUT" || method === "DELETE")) {
      const s = agent(req);
      if (s instanceof Response) return s;
      const id = agentPage[1]!;
      if (!PAGE_ID.test(id)) return json(400, { error: "bad_page_id" });
      if (method === "DELETE") return (await pages.remove(id)) ? json(204, null) : json(404, { error: "no_page" });
      let body: { html?: unknown };
      try {
        body = (await readJson(req, MAX_PAGE_BYTES + 1024)) as { html?: unknown };
      } catch {
        return json(400, { error: "bad_body" });
      }
      if (typeof body?.html !== "string" || !body.html.trim()) return json(400, { error: "bad_html" });
      try {
        return json(200, { page: await pages.write(id, body.html), path: pages.path(id) });
      } catch (e) {
        if (e instanceof RangeError) return json(413, { error: e.message.replace(/ /g, "_") });
        throw e;
      }
    }

    if (method === "OPTIONS") {
      const origin = req.headers.get("origin");
      if (!hostIsLoopback(req.headers.get("host"), cfg.port) || !originAllowed(origin, cfg.origins)) {
        return json(403, { error: "forbidden" });
      }
      return json(204, null, corsHeaders(origin));
    }

    if (!path.startsWith("/api/v1/")) return json(404, { error: "not_found" });

    const auth = await browser(req);
    if (auth instanceof Response) return auth;
    const cors = corsHeaders(auth.origin);
    try {
      if (path === "/api/v1/status" && method === "GET") return json(200, await status(), cors);

      if (path === "/api/v1/policy" && method === "GET") return json(200, policy.get(), cors);

      if (path === "/api/v1/policy" && method === "PUT") {
        const p = parsePolicy(await readJson(req));
        if (!p) return json(400, { error: "bad_policy" }, cors);
        const before = policy.get();
        await policy.set(p);
        // A session keeps the key it started with: close the live ones that now break the rules (the key is revoked
        // on close, and the dock starts a fresh session under the new rules).
        const widened = before.level !== p.level || JSON.stringify(before.accountIds) !== JSON.stringify(p.accountIds);
        for (const s of sessions.live()) if (widened || !p.presets[s.preset]) await sessions.remove(s.id);
        return json(200, policy.get(), cors);
      }

      if (path === "/api/v1/focus" && method === "PUT") {
        const f = parseFocus(await readJson(req));
        if (!f) return json(400, { error: "bad_focus" }, cors);
        focus.set(f);
        return json(204, null, cors);
      }

      if (path === "/api/v1/ui/stream" && method === "GET") return stream(req, server, cors);

      if (path === "/api/v1/pages" && method === "GET") return json(200, { pages: await pages.list() }, cors);
      const page = /^\/api\/v1\/pages\/([^/]+)$/.exec(path);
      if (page && method === "GET") {
        const found = await pages.read(page[1]!);
        return found ? json(200, { page: found.meta, html: found.html }, { ...cors, "cache-control": "no-store" }) : json(404, { error: "no_page" }, cors);
      }

      if (path === "/api/v1/terminal/ensure" && method === "POST") {
        const body = (await readJson(req)) as { preset?: unknown };
        const preset = body.preset === undefined ? "claude" : body.preset;
        if (!isPreset(preset)) return json(400, { error: "bad_preset" }, cors);
        const live = sessions.live().filter((s) => s.preset === preset).sort((a, b) => b.createdAt - a.createdAt)[0];
        if (live) return json(200, { session: live.info(), created: false }, cors);
        const s = await createSession(preset, auth.token, cors);
        return s instanceof Response ? s : json(201, { session: s.info(), created: true }, cors);
      }

      if (path === "/api/v1/terminal/sessions" && method === "POST") {
        const body = (await readJson(req)) as { preset?: unknown };
        if (!isPreset(body.preset)) return json(400, { error: "bad_preset" }, cors);
        const s = await createSession(body.preset, auth.token, cors);
        return s instanceof Response ? s : json(201, { session: s.info(), created: true }, cors);
      }

      const del = /^\/api\/v1\/terminal\/sessions\/([A-Za-z0-9_-]{1,64})$/.exec(path);
      if (del && method === "DELETE") {
        return (await sessions.remove(del[1]!)) ? json(204, null, cors) : json(404, { error: "no_session" }, cors);
      }

      if (path === "/api/v1/terminal/tickets" && method === "POST") {
        const body = (await readJson(req)) as { sessionId?: unknown };
        if (typeof body.sessionId !== "string" || !sessions.get(body.sessionId)) {
          return json(404, { error: "no_session" }, cors);
        }
        return json(200, { ticket: sessions.ticket(body.sessionId), expiresInSec: 30 }, cors);
      }
    } catch (e) {
      if (e instanceof SyntaxError || e instanceof RangeError) return json(400, { error: "bad_body" }, cors);
      console.error("[vasya-agent] " + method + " " + path + " failed:", (e as Error)?.message ?? e);
      return json(500, { error: "internal" }, cors);
    }
    return json(404, { error: "not_found" }, cors);
  }

  const websocket = {
    open(ws: ServerWebSocket<WsData>) {
      ws.data.authTimer = setTimeout(() => ws.close(4401, "auth timeout"), 2000);
    },
    message(ws: ServerWebSocket<WsData>, msg: string | Buffer) {
      const d = ws.data;
      if (!d.session) {
        let ticket: unknown;
        try {
          const m = typeof msg === "string" ? JSON.parse(msg) : null;
          ticket = m?.op === "auth" ? m.ticket : undefined;
        } catch {}
        const s = sessions.redeem(ticket);
        if (!s) return ws.close(4401, "bad ticket");
        if (d.authTimer) clearTimeout(d.authTimer);
        d.session = s;
        d.viewer = {
          send: (data) => ws.send(data),
          close: (code, reason) => ws.close(code, reason),
          getBufferedAmount: () => ws.getBufferedAmount(),
        };
        s.attach(d.viewer);
        return;
      }
      if (typeof msg === "string") {
        let m: { op?: unknown; cols?: unknown; rows?: unknown; data?: unknown };
        try {
          m = JSON.parse(msg);
        } catch {
          return;
        }
        if (m.op === "resize" && typeof m.cols === "number" && typeof m.rows === "number") d.session.resize(m.cols, m.rows);
        else if (m.op === "input" && typeof m.data === "string") d.session.write(m.data);
        return;
      }
      d.session.write(new Uint8Array(msg));
    },
    close(ws: ServerWebSocket<WsData>) {
      const d = ws.data;
      if (d.authTimer) clearTimeout(d.authTimer);
      if (d.session && d.viewer) d.session.detach(d.viewer);
    },
  };

  return { fetch, websocket, sessions, focus, bus, pages };
}
