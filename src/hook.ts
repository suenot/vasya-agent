#!/usr/bin/env bun
/**
 * Claude Code UserPromptSubmit hook: adds one [Vasya screen] line with what the owner sees.
 * Never fails the prompt: any problem prints nothing. Usage: bun src/hook.ts <session dir>
 */
import { clean } from "./screen.ts";
import type { FocusRead } from "./focus.ts";
import { readSecrets } from "./secrets.ts";

export function screenLine(r: FocusRead): string | null {
  const f = r.focus;
  if (r.state !== "fresh" || !f || !f.accountId) return null;
  const parts = ["[Vasya screen] account " + clean(f.accountLabel ?? f.accountId, 40) + " (" + (f.provider ?? "telegram") + ", accountId " + f.accountId + ")"];
  if (f.pageId) {
    parts.push('page "' + clean(f.pageTitle ?? f.pageId, 60) + '" (pageId ' + f.pageId + ") open instead of the chats, this is what the owner means by this page; change it with vasya-ui page_write");
  } else if (f.chatId !== null || f.providerChatId) {
    parts.push('chat "' + clean(f.chatTitle ?? "?", 60) + '"' + (f.chatId !== null ? " (chatId " + f.chatId + ")" : ""));
    if (f.topicId !== null) parts.push('topic "' + clean(f.topicTitle ?? "?", 40) + '"');
    parts.push("this is what the owner means by this chat; read it with vasya-ui screen");
  } else {
    parts.push("no chat open");
  }
  return clean(parts.join(", ") + ".", 400);
}

if (import.meta.main) {
  try {
    const s = readSecrets(process.argv[2]);
    const res = await fetch(s.agentUrl + "/api/v1/focus", {
      headers: { authorization: "Bearer " + s.sessionToken },
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      const line = screenLine((await res.json()) as FocusRead);
      if (line) console.log(line);
    }
  } catch {}
  process.exit(0);
}
