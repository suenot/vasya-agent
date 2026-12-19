/**
 * What the owner sees in VasyaApp: account, chat and topic. Kept in memory only;
 * the app posts it on every change and every 60 s while visible.
 */

export interface Focus {
  accountId: string | null;
  accountLabel: string | null;
  /** "telegram", "whatsapp", "email", ... */
  provider: string | null;
  /** The app's chat number (the one in the address /c/<n>). */
  chatId: number | null;
  /** The provider's own chat id (WhatsApp jid, email thread) when not Telegram. */
  providerChatId: string | null;
  chatTitle: string | null;
  topicId: number | null;
  topicTitle: string | null;
  /** An agent page shown instead of the chat list and chat (vasya-agent 0.4.0). */
  pageId: string | null;
  pageTitle: string | null;
  visible: boolean;
}

import { PAGE_ID } from "./pages.ts";

export type FocusState = "fresh" | "stale" | "none";
export const FRESH_MS = 10 * 60_000;

const str = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
const int = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) ? v : null;

/** Strict parse of the app's body; unknown keys are dropped. */
export function parseFocus(body: unknown): Focus | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.visible !== "boolean") return null;
  const accountId = str(b.accountId, 64);
  if (accountId !== null && !/^[A-Za-z0-9_.:@-]{1,64}$/.test(accountId)) return null;
  return {
    accountId,
    accountLabel: str(b.accountLabel, 120),
    provider: str(b.provider, 32),
    chatId: int(b.chatId),
    providerChatId: str(b.providerChatId, 256),
    chatTitle: str(b.chatTitle, 200),
    topicId: int(b.topicId),
    topicTitle: str(b.topicTitle, 200),
    pageId: typeof b.pageId === "string" && PAGE_ID.test(b.pageId) ? b.pageId : null,
    pageTitle: str(b.pageTitle, 200),
    visible: b.visible,
  };
}

export interface FocusRead {
  state: FocusState;
  focus: Focus | null;
  ageSec: number | null;
}

export class FocusStore {
  private focus: Focus | null = null;
  private at = 0;
  private listeners = new Set<(f: Focus) => void>();

  constructor(private now: () => number = Date.now) {}

  set(f: Focus): void {
    // A hidden tab never replaces a visible focus that is still fresh.
    if (!f.visible && this.focus?.visible && this.now() - this.at < FRESH_MS) return;
    this.focus = f;
    this.at = this.now();
    for (const l of this.listeners) l(f);
  }

  clear(): void {
    this.focus = null;
    this.at = 0;
  }

  read(): FocusRead {
    if (!this.focus) return { state: "none", focus: null, ageSec: null };
    const age = this.now() - this.at;
    const state: FocusState = this.focus.visible && age <= FRESH_MS ? "fresh" : "stale";
    return { state, focus: this.focus, ageSec: Math.round(age / 1000) };
  }

  onChange(listener: (f: Focus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
