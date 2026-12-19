/** UI commands from the agent to the open VasyaApp, confirmed by the app's next focus. */
import type { Focus, FocusStore } from "./focus.ts";

import { PAGE_ID } from "./pages.ts";

export interface OpenCommand {
  op: "open";
  accountId?: string;
  chatId?: number;
  providerChatId?: string;
  topicId?: number;
}

/** Show one of the agent's pages. */
export interface PageCommand {
  op: "page";
  id: string;
}

export type UiCommand = OpenCommand | PageCommand;

export function parseCommand(body: unknown): UiCommand | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.op === "page") return typeof b.id === "string" && PAGE_ID.test(b.id) ? { op: "page", id: b.id } : null;
  if (b.op !== "open") return null;
  const cmd: OpenCommand = { op: "open" };
  if (b.accountId !== undefined) {
    if (typeof b.accountId !== "string" || !/^[A-Za-z0-9_.:@-]{1,64}$/.test(b.accountId)) return null;
    cmd.accountId = b.accountId;
  }
  if (b.chatId !== undefined) {
    if (typeof b.chatId !== "number" || !Number.isSafeInteger(b.chatId)) return null;
    cmd.chatId = b.chatId;
  }
  if (b.providerChatId !== undefined) {
    if (typeof b.providerChatId !== "string" || b.providerChatId.length === 0 || b.providerChatId.length > 256) return null;
    cmd.providerChatId = b.providerChatId;
  }
  if (b.topicId !== undefined) {
    if (typeof b.topicId !== "number" || !Number.isSafeInteger(b.topicId)) return null;
    cmd.topicId = b.topicId;
  }
  if (cmd.topicId !== undefined && cmd.chatId === undefined) return null;
  if (cmd.accountId === undefined && cmd.chatId === undefined && cmd.providerChatId === undefined) return null;
  return cmd;
}

export function matches(cmd: UiCommand, f: Focus): boolean {
  if (!f.visible) return false;
  if (cmd.op === "page") return f.pageId === cmd.id;
  if (f.pageId !== null && f.pageId !== undefined) return false;
  if (cmd.accountId !== undefined && f.accountId !== cmd.accountId) return false;
  if (cmd.chatId !== undefined && f.chatId !== cmd.chatId) return false;
  if (cmd.providerChatId !== undefined && f.providerChatId !== cmd.providerChatId) return false;
  if (cmd.topicId !== undefined && f.topicId !== cmd.topicId) return false;
  return true;
}

export interface DispatchResult {
  shown: boolean;
  reason?: "ui_not_open" | "not_confirmed";
}

type Send = (event: string, data: unknown) => void;

export class UiBus {
  private subs = new Set<Send>();

  subscribe(send: Send): () => void {
    this.subs.add(send);
    return () => this.subs.delete(send);
  }

  /** An event for every open app (the page list after a change). */
  broadcast(event: string, data: unknown): void {
    for (const send of this.subs) send(event, data);
  }

  get viewers(): number {
    return this.subs.size;
  }

  async dispatch(cmd: UiCommand, focus: FocusStore, timeoutMs = 4000): Promise<DispatchResult> {
    if (this.subs.size === 0) return { shown: false, reason: "ui_not_open" };
    const shown = new Promise<boolean>((resolve) => {
      const off = focus.onChange((f) => {
        if (matches(cmd, f)) {
          off();
          clearTimeout(timer);
          resolve(true);
        }
      });
      const timer = setTimeout(() => {
        off();
        resolve(false);
      }, timeoutMs);
    });
    for (const send of this.subs) send("command", cmd);
    return (await shown) ? { shown: true } : { shown: false, reason: "not_confirmed" };
  }
}
