import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { parseFocus } from "../src/focus.ts";
import { PagesStore, parseMeta } from "../src/pages.ts";
import { createServer } from "../src/server.ts";
import type { Launch } from "../src/sessions.ts";
import { matches, parseCommand } from "../src/ui-bus.ts";

describe("page meta", () => {
  test("title, icon and group from the head, in any attribute order", () => {
    const html = '<html><head><title>Avanroad &amp; co</title><meta content="📊" name="vasya:icon"><meta name="vasya:group" content="acc-1"></head><body></body></html>';
    expect(parseMeta("x", html)).toEqual({ title: "Avanroad & co", icon: "📊", group: "acc-1" });
  });
  test("defaults: the id and its first letter, no group", () => {
    expect(parseMeta("dash", "<p>hi</p>")).toEqual({ title: "dash", icon: "D", group: "" });
  });
  test("control characters and long values are cut", () => {
    const meta = parseMeta("x", "<title>a\nb" + "c".repeat(200) + "</title>");
    expect(meta.title.startsWith("a b")).toBe(true);
    expect(meta.title.length).toBe(80);
  });
});

describe("pages store", () => {
  test("write, list, read, remove, and a watcher that sees plain file writes", async () => {
    const store = new PagesStore(join(mkdtempSync(join(tmpdir(), "vp-")), "pages"));
    await store.init();
    const seen: string[][] = [];
    const stop = store.watch((pages) => seen.push(pages.map((p) => p.id + ":" + p.title)));
    await Bun.sleep(50);
    const meta = await store.write("one", "<title>One</title>");
    expect(meta).toMatchObject({ id: "one", title: "One", icon: "O" });
    expect(() => store.path("../x")).toThrow();
    writeFileSync(store.path("two"), "<title>Two</title>");
    await Bun.sleep(400);
    expect((await store.list()).map((p) => p.id)).toEqual(["one", "two"]);
    expect(seen.at(-1)).toEqual(["one:One", "two:Two"]);
    expect((await store.read("one"))?.html).toBe("<title>One</title>");
    expect(await store.remove("one")).toBe(true);
    expect(await store.remove("one")).toBe(false);
    await Bun.sleep(400);
    expect(seen.at(-1)).toEqual(["two:Two"]);
    stop();
  });
});

describe("page commands and focus", () => {
  test("page command parses and is confirmed by a focus on that page", () => {
    expect(parseCommand({ op: "page", id: "avanroad" })).toEqual({ op: "page", id: "avanroad" });
    expect(parseCommand({ op: "page", id: "../x" })).toBe(null);
    const f = parseFocus({ accountId: "a1", pageId: "avanroad", pageTitle: "Avanroad", visible: true })!;
    expect(f.pageId).toBe("avanroad");
    expect(parseFocus({ accountId: "a1", pageId: "Bad Id", visible: true })!.pageId).toBe(null);
    expect(matches({ op: "page", id: "avanroad" }, f)).toBe(true);
    expect(matches({ op: "page", id: "other" }, f)).toBe(false);
    // A chat command is not confirmed while a page covers the chats.
    expect(matches({ op: "open", accountId: "a1" }, f)).toBe(false);
  });
});

const ORIGIN = "http://127.0.0.1:8791";
const OWNER = "owner-token";
const home = mkdtempSync(join(tmpdir(), "va-"));
const cfg = loadConfig({ VASYA_AGENT_HOME: home, VASYA_AGENT_ORIGINS: ORIGIN });
const tokens: string[] = [];
const app = createServer({
  cfg,
  verifyOwner: async (t) => t === OWNER,
  presets: async () => ({ claude: "/bin/sh", codex: null }),
  launcher: () => async (): Promise<Launch> => {
    const sessionToken = "st-" + tokens.length;
    tokens.push(sessionToken);
    return { argv: ["/bin/sh", "-c", "exec cat"], cwd: tmpdir(), env: { PATH: "/usr/bin:/bin" }, sessionToken, cleanup: async () => {} };
  },
});
let server: ReturnType<typeof Bun.serve>;
let base = "";
beforeAll(async () => {
  await app.pages.init();
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch as any, websocket: app.websocket as any });
  cfg.port = server.port!;
  base = "http://127.0.0.1:" + server.port;
});
afterAll(async () => {
  await app.sessions.shutdown();
  server.stop(true);
});

const browser = (path: string, init: RequestInit = {}) =>
  fetch(base + path, { ...init, headers: { origin: ORIGIN, authorization: "Bearer " + OWNER, ...(init.headers ?? {}) } });

describe("pages api", () => {
  test("the agent writes and deletes, the app reads; each side only with its own token", async () => {
    expect(app.pages.dir).toBe(join(home, "pages"));
    const made = await browser("/api/v1/terminal/sessions", { method: "POST", body: JSON.stringify({ preset: "claude" }) });
    expect(made.status).toBe(201);
    const st = tokens.at(-1)!;
    const agent = (method: string, path: string, body?: unknown) =>
      fetch(base + "/api/v1/agent/pages" + path, { method, headers: { authorization: "Bearer " + st }, body: body === undefined ? undefined : JSON.stringify(body) });

    expect((await fetch(base + "/api/v1/agent/pages", { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect((await fetch(base + "/api/v1/agent/pages", { headers: { authorization: "Bearer " + st, origin: ORIGIN } })).status).toBe(403);
    expect((await agent("PUT", "/Bad", { html: "<p>x</p>" })).status).toBe(400);
    expect((await agent("PUT", "/dash", { html: "" })).status).toBe(400);
    const put = await agent("PUT", "/dash", { html: '<title>Dash</title><meta name="vasya:icon" content="📈">' });
    expect(put.status).toBe(200);
    expect(((await put.json()) as any).page).toMatchObject({ id: "dash", title: "Dash", icon: "📈" });
    expect(((await (await agent("GET", "")).json()) as any).pages.map((p: any) => p.id)).toEqual(["dash"]);

    expect((await fetch(base + "/api/v1/pages", { headers: { origin: ORIGIN } })).status).toBe(401);
    expect((await fetch(base + "/api/v1/pages", { headers: { authorization: "Bearer " + st, origin: ORIGIN } })).status).toBe(401);
    const list = (await (await browser("/api/v1/pages")).json()) as any;
    expect(list.pages[0]).toMatchObject({ id: "dash", title: "Dash" });
    const one = (await (await browser("/api/v1/pages/dash")).json()) as any;
    expect(one.html).toContain("<title>Dash</title>");
    expect((await browser("/api/v1/pages/nope")).status).toBe(404);

    expect((await agent("DELETE", "/dash")).status).toBe(204);
    expect((await agent("DELETE", "/dash")).status).toBe(404);
  });

  test("the UI stream starts with the page list", async () => {
    const ctrl = new AbortController();
    const res = await browser("/api/v1/ui/stream", { signal: ctrl.signal });
    const reader = res.body!.getReader();
    let buf = "";
    while (!buf.includes("event: pages")) buf += new TextDecoder().decode((await reader.read()).value);
    expect(buf).toContain("event: hello");
    ctrl.abort();
  });
});
