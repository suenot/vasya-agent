import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { createServer } from "../src/server.ts";
import type { Launch } from "../src/sessions.ts";

const ORIGIN = "http://127.0.0.1:8791";
const OWNER = "owner-token";
const cfg = loadConfig({ VASYA_AGENT_HOME: mkdtempSync(join(tmpdir(), "va-")), VASYA_AGENT_ORIGINS: ORIGIN });
const tokens: string[] = [];
let cleaned = 0;
const app = createServer({
  cfg,
  verifyOwner: async (t) => t === OWNER,
  presets: async () => ({ claude: "/bin/sh", codex: null }),
  launcher: () => async (): Promise<Launch> => {
    const sessionToken = "st-" + tokens.length;
    tokens.push(sessionToken);
    return {
      argv: ["/bin/sh", "-c", "printf 'ready\\n'; exec cat"],
      cwd: tmpdir(),
      env: { PATH: "/usr/bin:/bin", TERM: "xterm-256color" },
      sessionToken,
      cleanup: async () => void cleaned++,
    };
  },
});
let server: ReturnType<typeof Bun.serve>;
let base = "";

beforeAll(() => {
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch as any, websocket: app.websocket as any });
  cfg.port = server.port!;
  base = "http://127.0.0.1:" + server.port;
});
afterAll(async () => {
  await app.sessions.shutdown();
  server.stop(true);
});

const browser = (path: string, init: RequestInit = {}, token = OWNER) =>
  fetch(base + path, {
    ...init,
    headers: { origin: ORIGIN, authorization: "Bearer " + token, "content-type": "application/json", ...(init.headers ?? {}) },
  });

describe("guards", () => {
  test("healthz", async () => {
    const r = await fetch(base + "/healthz");
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).status).toBe("ok");
  });
  test("wrong origin, wrong token, agent key, cross-site", async () => {
    expect((await browser("/api/v1/status", { headers: { origin: "http://evil.test" } })).status).toBe(403);
    expect((await browser("/api/v1/status", {}, "nope")).status).toBe(401);
    expect((await browser("/api/v1/status", {}, "vk_x")).status).toBe(401);
    expect((await browser("/api/v1/status", { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await fetch(base + "/api/v1/status", { headers: { authorization: "Bearer " + OWNER } })).status).toBe(403);
  });
  test("preflight only for the allowed origin", async () => {
    const ok = await fetch(base + "/api/v1/status", { method: "OPTIONS", headers: { origin: ORIGIN } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect((await fetch(base + "/api/v1/status", { method: "OPTIONS", headers: { origin: "http://evil.test" } })).status).toBe(403);
  });
  test("status lists presets", async () => {
    const r = await browser("/api/v1/status");
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const s = (await r.json()) as any;
    expect(s.presets.find((p: any) => p.id === "claude").available).toBe(true);
    expect(s.presets.find((p: any) => p.id === "codex").available).toBe(false);
  });
});

describe("terminal", () => {
  let sessionId = "";
  test("ensure creates once, then reuses", async () => {
    const a = (await (await browser("/api/v1/terminal/ensure", { method: "POST", body: "{}" })).json()) as any;
    expect(a.created).toBe(true);
    const b = (await (await browser("/api/v1/terminal/ensure", { method: "POST", body: "{}" })).json()) as any;
    expect(b.created).toBe(false);
    expect(b.session.id).toBe(a.session.id);
    sessionId = a.session.id;
    expect((await browser("/api/v1/terminal/ensure", { method: "POST", body: '{"preset":"bash"}' })).status).toBe(400);
  });

  test("websocket: ticket auth, replay, input, single use", async () => {
    const { ticket } = (await (await browser("/api/v1/terminal/tickets", { method: "POST", body: JSON.stringify({ sessionId }) })).json()) as any;
    const ws = new WebSocket(base.replace("http", "ws") + "/terminal", { headers: { origin: ORIGIN } } as any);
    ws.binaryType = "arraybuffer";
    let out = "";
    let ready = false;
    ws.onmessage = (e) => {
      if (typeof e.data === "string") {
        if (JSON.parse(e.data).op === "ready") ready = true;
      } else out += new TextDecoder().decode(e.data);
    };
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ op: "auth", ticket }));
    for (let i = 0; i < 50 && !(ready && out.includes("ready")); i++) await Bun.sleep(20);
    expect(ready).toBe(true);
    expect(out).toContain("ready");
    ws.send(JSON.stringify({ op: "resize", cols: 90, rows: 20 }));
    ws.send(new TextEncoder().encode("hello-pty\n"));
    for (let i = 0; i < 50 && !out.includes("hello-pty"); i++) await Bun.sleep(20);
    expect(out).toContain("hello-pty");
    ws.close();

    const again = new WebSocket(base.replace("http", "ws") + "/terminal", { headers: { origin: ORIGIN } } as any);
    const closed = new Promise<number>((r) => (again.onclose = (e) => r(e.code)));
    await new Promise((r) => (again.onopen = r));
    again.send(JSON.stringify({ op: "auth", ticket }));
    expect(await closed).toBe(4401);
  });

  test("websocket from another origin is refused", async () => {
    const ws = new WebSocket(base.replace("http", "ws") + "/terminal", { headers: { origin: "http://evil.test" } } as any);
    const res = await new Promise<string>((r) => {
      ws.onopen = () => r("open");
      ws.onerror = () => r("error");
    });
    expect(res).toBe("error");
  });

  test("delete kills and cleans up", async () => {
    expect((await browser("/api/v1/terminal/sessions/" + sessionId, { method: "DELETE" })).status).toBe(204);
    expect(cleaned).toBe(1);
    expect((await browser("/api/v1/terminal/sessions/" + sessionId, { method: "DELETE" })).status).toBe(404);
  });
});

describe("policy", () => {
  test("defaults, update, status mirrors it", async () => {
    const d = (await (await browser("/api/v1/policy")).json()) as any;
    expect(d.level).toBe("send");
    expect(d.presets).toEqual({ claude: true, codex: true });
    const next = { presets: { claude: true, codex: false }, level: "send", accountIds: null, ttlHours: 12 };
    const r = await browser("/api/v1/policy", { method: "PUT", body: JSON.stringify(next) });
    expect(r.status).toBe(200);
    const s = (await (await browser("/api/v1/status")).json()) as any;
    expect(s.policy.presets.codex).toBe(false);
    expect(s.presets.find((p: any) => p.id === "codex").enabled).toBe(false);
    expect(s.presets.find((p: any) => p.id === "claude").enabled).toBe(true);
  });
  test("bad body is refused, agent keys and other origins too", async () => {
    expect((await browser("/api/v1/policy", { method: "PUT", body: JSON.stringify({ level: "root" }) })).status).toBe(400);
    expect((await browser("/api/v1/policy", {}, "vk_x")).status).toBe(401);
    expect((await browser("/api/v1/policy", { headers: { origin: "http://evil.test" } })).status).toBe(403);
  });
  test("a narrower level closes live sessions; switching an agent off closes its sessions", async () => {
    const wide = { presets: { claude: true, codex: true }, level: "send", accountIds: null, ttlHours: 12 };
    await browser("/api/v1/policy", { method: "PUT", body: JSON.stringify(wide) });
    await browser("/api/v1/terminal/ensure", { method: "POST", body: "{}" });
    const live = async () => ((await (await browser("/api/v1/status")).json()) as any).sessions.filter((x: any) => x.alive).length;
    expect(await live()).toBeGreaterThan(0);
    await browser("/api/v1/policy", { method: "PUT", body: JSON.stringify({ ...wide, level: "read" }) });
    expect(await live()).toBe(0);
    await browser("/api/v1/terminal/ensure", { method: "POST", body: "{}" });
    expect(await live()).toBeGreaterThan(0);
    await browser("/api/v1/policy", { method: "PUT", body: JSON.stringify({ ...wide, level: "read", presets: { claude: false, codex: true } }) });
    expect(await live()).toBe(0);
    await browser("/api/v1/policy", { method: "PUT", body: JSON.stringify(wide) });
  });
});

describe("focus and ui commands", () => {
  test("agent routes need a live session token and no Origin", async () => {
    await browser("/api/v1/terminal/ensure", { method: "POST", body: "{}" });
    const st = tokens.at(-1)!;
    expect((await fetch(base + "/api/v1/focus", { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect((await fetch(base + "/api/v1/focus", { headers: { authorization: "Bearer " + st, origin: ORIGIN } })).status).toBe(403);
    const none = (await (await fetch(base + "/api/v1/focus", { headers: { authorization: "Bearer " + st } })).json()) as any;
    expect(none.state).toBe("none");
    const focus = { accountId: "a1", provider: "telegram", chatId: 1, visible: true };
    expect((await browser("/api/v1/focus", { method: "PUT", body: JSON.stringify(focus) })).status).toBe(204);
    const got = (await (await fetch(base + "/api/v1/focus", { headers: { authorization: "Bearer " + st } })).json()) as any;
    expect(got.state).toBe("fresh");
    expect(got.focus.chatId).toBe(1);
  });

  test("open: no UI, then a UI that follows the command", async () => {
    const st = tokens.at(-1)!;
    const post = (body: unknown) =>
      fetch(base + "/api/v1/ui/commands", { method: "POST", headers: { authorization: "Bearer " + st }, body: JSON.stringify(body) });
    expect(await (await post({ op: "open", chatId: 2 })).json()).toEqual({ shown: false, reason: "ui_not_open" });
    expect((await post({ op: "nope" })).status).toBe(400);

    const ctrl = new AbortController();
    const res = await browser("/api/v1/ui/stream", { signal: ctrl.signal });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    // The fake app: apply every command by reporting the new focus.
    (async () => {
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) return;
        buf += new TextDecoder().decode(value);
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const ev = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (!ev.startsWith("event: command")) continue;
          const cmd = JSON.parse(ev.split("\ndata: ")[1]!);
          await browser("/api/v1/focus", { method: "PUT", body: JSON.stringify({ accountId: "a1", chatId: cmd.chatId, visible: true }) });
        }
      }
    })();
    await Bun.sleep(30);
    expect(await (await post({ op: "open", accountId: "a1", chatId: 3 })).json()).toEqual({ shown: true });
    ctrl.abort();
  });
});
