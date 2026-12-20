import { describe, expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_POLICY, parsePolicy, PolicyStore, scopesFor } from "../src/policy.ts";
import { createAgentKey } from "../src/vasya.ts";

describe("policy", () => {
  test("a session key does not expire by default", () => {
    expect(DEFAULT_POLICY.ttlHours).toBeNull();
  });

  test("scopes: read has no send, send adds only messages:send", () => {
    expect(scopesFor("read")).not.toContain("messages:send");
    expect(scopesFor("send")).toContain("messages:send");
    for (const level of ["read", "send"] as const) {
      const s = scopesFor(level).join(" ");
      expect(s).not.toMatch(/delete|forward|edit|write|login/);
    }
  });

  test("parsePolicy takes the defaults and rejects anything off", () => {
    expect(parsePolicy(DEFAULT_POLICY)).toEqual(DEFAULT_POLICY);
    expect(parsePolicy({ ...DEFAULT_POLICY, level: "admin" })).toBeNull();
    expect(parsePolicy({ ...DEFAULT_POLICY, ttlHours: 5 })).toBeNull();
    expect(parsePolicy({ ...DEFAULT_POLICY, ttlHours: undefined })).toBeNull();
    expect(parsePolicy({ ...DEFAULT_POLICY, ttlHours: 168 })!.ttlHours).toBe(168);
    expect(parsePolicy({ ...DEFAULT_POLICY, accountIds: [] })).toBeNull();
    expect(parsePolicy({ ...DEFAULT_POLICY, accountIds: ["../x"] })).toBeNull();
    expect(parsePolicy({ ...DEFAULT_POLICY, presets: { claude: true } })).toBeNull();
    expect(parsePolicy(null)).toBeNull();
    expect(parsePolicy({ ...DEFAULT_POLICY, accountIds: ["a", "a", "b"] })!.accountIds).toEqual(["a", "b"]);
  });

  test("store: defaults, save, reload, mode 600, broken file", async () => {
    const home = mkdtempSync(join(tmpdir(), "va-pol-"));
    const a = new PolicyStore(home);
    await a.load();
    expect(a.get()).toEqual(DEFAULT_POLICY);
    const next = { presets: { claude: true, codex: false }, level: "read" as const, accountIds: ["acc1"], ttlHours: 24 };
    await a.set(next);
    expect(statSync(a.file).mode & 0o777).toBe(0o600);
    const b = new PolicyStore(home);
    await b.load();
    expect(b.get()).toEqual(next);
    await Bun.write(a.file, "{not json");
    const c = new PolicyStore(home);
    await c.load();
    expect(c.get()).toEqual(DEFAULT_POLICY);
  });

  test("the session key request carries the policy", async () => {
    let sent: any;
    const fake = async (_: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ id: "ak1", secret: "vk_ak1_x" }), { status: 201 });
    };
    await createAgentKey("http://x", "tok", "n", { scopes: scopesFor("read"), accountIds: ["acc1"], ttlSecs: 3600 }, fake as any);
    expect(sent.scopes).not.toContain("messages:send");
    expect(sent.accountIds).toEqual(["acc1"]);
    expect(sent.ttlSecs).toBe(3600);
    await createAgentKey("http://x", "tok", "n", { scopes: scopesFor("send"), accountIds: null, ttlSecs: 60 }, fake as any);
    expect("accountIds" in sent).toBe(false);
    await createAgentKey("http://x", "tok", "n", { scopes: scopesFor("send"), accountIds: null, ttlSecs: null }, fake as any);
    expect(sent.ttlSecs).toBeNull();
  });
});
