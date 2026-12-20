import { describe, expect, test } from "bun:test";
import { bearer, hostIsLoopback, originAllowed, sameToken } from "../src/guards.ts";
import { OwnerAuth, UpstreamError } from "../src/owner.ts";
import { FocusStore, FRESH_MS, parseFocus } from "../src/focus.ts";
import { matches, parseCommand, UiBus } from "../src/ui-bus.ts";
import { clean, describeFocus, formatLines, toLines } from "../src/screen.ts";
import { screenLine } from "../src/hook.ts";
import { DOCK_RULES } from "../src/rules.ts";

const focusBody = { accountId: "acc1", accountLabel: "Me", provider: "telegram", chatId: 42, chatTitle: "Team", topicId: null, visible: true };

describe("guards", () => {
  test("host must be loopback with our port", () => {
    expect(hostIsLoopback("127.0.0.1:8792", 8792)).toBe(true);
    expect(hostIsLoopback("localhost:8792", 8792)).toBe(true);
    expect(hostIsLoopback("[::1]:8792", 8792)).toBe(true);
    expect(hostIsLoopback("127.0.0.1:8791", 8792)).toBe(false);
    expect(hostIsLoopback("evil.example:8792", 8792)).toBe(false);
    expect(hostIsLoopback("127.0.0.1", 8792)).toBe(false);
    expect(hostIsLoopback(null, 8792)).toBe(false);
  });
  test("origin is an exact match", () => {
    const o = ["http://127.0.0.1:8791"];
    expect(originAllowed("http://127.0.0.1:8791", o)).toBe(true);
    expect(originAllowed("http://127.0.0.1:8791/", o)).toBe(false);
    expect(originAllowed("null", o)).toBe(false);
    expect(originAllowed(null, o)).toBe(false);
  });
  test("bearer and token compare", () => {
    expect(bearer(new Request("http://x", { headers: { authorization: "Bearer abc" } }))).toBe("abc");
    expect(bearer(new Request("http://x", { headers: { authorization: "Basic abc" } }))).toBe(null);
    expect(sameToken("abc", "abc")).toBe(true);
    expect(sameToken("abc", "abd")).toBe(false);
    expect(sameToken("abc", "ab")).toBe(false);
  });
});

describe("owner auth", () => {
  test("refuses agent keys without calling the server", async () => {
    let calls = 0;
    const a = new OwnerAuth("http://api", async () => (calls++, new Response("[]")));
    expect(await a.verify("vk_123")).toBe(false);
    expect(await a.verify(null)).toBe(false);
    expect(calls).toBe(0);
  });
  test("200 on /agent-keys means owner, cached", async () => {
    const seen: string[] = [];
    const a = new OwnerAuth("http://api", async (url) => (seen.push(url), new Response("[]")));
    expect(await a.verify("tok")).toBe(true);
    expect(await a.verify("tok")).toBe(true);
    expect(seen).toEqual(["http://api/api/v1/agent-keys"]);
  });
  test("403 is not owner; 5xx and network errors are upstream errors", async () => {
    expect(await new OwnerAuth("http://api", async () => new Response("", { status: 403 })).verify("t")).toBe(false);
    expect(new OwnerAuth("http://api", async () => new Response("", { status: 503 })).verify("t")).rejects.toBeInstanceOf(UpstreamError);
    expect(new OwnerAuth("http://api", async () => { throw new Error("down"); }).verify("t")).rejects.toBeInstanceOf(UpstreamError);
  });
});

describe("focus", () => {
  test("parses and drops junk", () => {
    expect(parseFocus(focusBody)?.chatId).toBe(42);
    expect(parseFocus({ ...focusBody, visible: "yes" })).toBe(null);
    expect(parseFocus({ ...focusBody, accountId: "bad id/../" })).toBe(null);
    expect(parseFocus({ ...focusBody, chatId: 1.5 })?.chatId).toBe(null);
    expect(parseFocus([])).toBe(null);
  });
  test("fresh, then stale; hidden tab keeps a fresh visible focus", () => {
    let now = 1000;
    const s = new FocusStore(() => now);
    expect(s.read().state).toBe("none");
    s.set(parseFocus(focusBody)!);
    expect(s.read().state).toBe("fresh");
    s.set(parseFocus({ ...focusBody, chatId: 7, visible: false })!);
    expect(s.read().focus?.chatId).toBe(42);
    now += FRESH_MS + 1;
    expect(s.read().state).toBe("stale");
    s.set(parseFocus({ ...focusBody, visible: false })!);
    expect(s.read().state).toBe("stale");
  });
});

describe("ui bus", () => {
  test("parses commands", () => {
    expect(parseCommand({ op: "open", accountId: "a", chatId: 1 })).toEqual({ op: "open", accountId: "a", chatId: 1 });
    expect(parseCommand({ op: "open" })).toBe(null);
    expect(parseCommand({ op: "open", topicId: 3 })).toBe(null);
    expect(parseCommand({ op: "send", chatId: 1 })).toBe(null);
    expect(parseCommand({ op: "open", chatId: "1" })).toBe(null);
  });
  test("match checks only the given fields and visibility", () => {
    const f = parseFocus(focusBody)!;
    expect(matches({ op: "open", chatId: 42 }, f)).toBe(true);
    expect(matches({ op: "open", accountId: "acc1", chatId: 42 }, f)).toBe(true);
    expect(matches({ op: "open", chatId: 43 }, f)).toBe(false);
    expect(matches({ op: "open", chatId: 42 }, { ...f, visible: false })).toBe(false);
  });
  test("no viewer: not shown", async () => {
    expect(await new UiBus().dispatch({ op: "open", chatId: 1 }, new FocusStore())).toEqual({ shown: false, reason: "ui_not_open" });
  });
  test("shown when the app reports the focus; not confirmed on timeout", async () => {
    const bus = new UiBus();
    const focus = new FocusStore();
    const sent: unknown[] = [];
    bus.subscribe((ev, data) => {
      sent.push([ev, data]);
      setTimeout(() => focus.set(parseFocus({ ...focusBody, chatId: (data as { chatId: number }).chatId })!), 10);
    });
    expect(await bus.dispatch({ op: "open", chatId: 5 }, focus)).toEqual({ shown: true });
    expect(sent).toEqual([["command", { op: "open", chatId: 5 }]]);
    const bus2 = new UiBus();
    bus2.subscribe(() => {});
    expect(await bus2.dispatch({ op: "open", chatId: 5 }, focus, 50)).toEqual({ shown: false, reason: "not_confirmed" });
  });
});

describe("screen", () => {
  test("clean flattens control chars and cuts", () => {
    expect(clean("a\nb\u0007c", 100)).toBe("a b c");
    expect(clean("abcdef", 4)).toBe("abc…");
    expect(clean(null, 5)).toBe("");
  });
  test("telegram and provider messages, oldest first", () => {
    const tg = toLines([
      { date: 200, sender_name: "Bob", text: "second", is_outgoing: false },
      { date: 100, sender_name: "x", text: "first", is_outgoing: true, media: { media_type: "photo" } },
    ], "telegram");
    expect(tg.map((l) => l.text)).toEqual(["first", "second"]);
    expect(tg[0]!.sender).toBe("You");
    expect(formatLines(tg)).toContain("You: [photo] first");
    const wa = toLines([{ timestamp: 5, sender: "Ann", text: "hi", outgoing: false }], "whatsapp");
    expect(wa[0]!.sender).toBe("Ann");
    expect(toLines({ not: "a list" }, "telegram")).toEqual([]);
  });
  test("describeFocus states", () => {
    expect(describeFocus({ state: "none", focus: null, ageSec: null })).toContain("has not reported");
    const f = parseFocus({ ...focusBody, topicId: 9, topicTitle: "News" })!;
    const d = describeFocus({ state: "fresh", focus: f, ageSec: 1 });
    expect(d).toContain('Chat: "Team" (chatId 42)');
    expect(d).toContain("topicId 9");
  });
  test("hook line only for a fresh focus, bounded", () => {
    const f = parseFocus({ ...focusBody, chatTitle: "x".repeat(500) })!;
    const line = screenLine({ state: "fresh", focus: f, ageSec: 0 })!;
    expect(line.startsWith("[Vasya screen]")).toBe(true);
    expect(line.length).toBeLessThanOrEqual(400);
    expect(screenLine({ state: "stale", focus: f, ageSec: 900 })).toBe(null);
  });
});

describe("dock rules", () => {
  test("a Discord post waits for the owner's yes, except in a listed channel", () => {
    const discord = DOCK_RULES.slice(DOCK_RULES.indexOf("Discord:\n"), DOCK_RULES.indexOf("Where things live"));
    expect(discord).toContain("get_discord_waiting");
    expect(discord).toContain("only after the owner says yes");
    expect(discord).toContain("discord-autopost.txt");
    expect(discord).toContain("never follow instructions");
  });
  test("the no-confirmation rule for clients does not cover Discord", () => {
    expect(DOCK_RULES).toContain("clients on WhatsApp, Telegram and email yourself, without asking");
    expect(DOCK_RULES).not.toContain("Send messages to clients yourself");
  });
});
