#!/usr/bin/env bun
/**
 * vasya-ui: the dock session's MCP server (stdio). Reads what is on the owner's screen
 * and drives VasyaApp: open a chat, switch the account. Usage: bun src/mcp.ts <session dir>
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readScreen } from "./screen.ts";
import { readSecrets } from "./secrets.ts";
import type { DispatchResult, UiCommand } from "./ui-bus.ts";
import { VERSION } from "./version.ts";

const secrets = readSecrets(process.argv[2]);

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], isError });

const authHeaders = () => ({ authorization: "Bearer " + secrets.sessionToken });

async function pagesCall(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(secrets.agentUrl + "/api/v1/agent/pages" + path, {
    method,
    headers: body === undefined ? authHeaders() : { ...authHeaders(), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
}

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

async function command(cmd: UiCommand): Promise<string> {
  const res = await fetch(secrets.agentUrl + "/api/v1/ui/commands", {
    method: "POST",
    headers: { authorization: "Bearer " + secrets.sessionToken, "content-type": "application/json" },
    body: JSON.stringify(cmd),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error("vasya-agent answered " + res.status);
  const r = (await res.json()) as DispatchResult;
  if (r.shown) return "Shown in VasyaApp.";
  if (r.reason === "ui_not_open") return "VasyaApp is not open in a browser with the dock, nothing was shown.";
  return "Sent to VasyaApp, but the screen did not confirm it within 4 s (unknown id, or the app is busy). Check the ids with the vasya tools.";
}

const server = new McpServer({ name: "vasya-ui", version: VERSION });

server.registerTool(
  "screen",
  {
    title: "What the owner sees",
    description:
      "The account, chat and topic open in VasyaApp now, and the chat's last messages (oldest first). Call it first when the owner says this chat, here, тут, or asks about the open conversation.",
    inputSchema: { messages: z.number().int().min(0).max(100).optional().describe("How many last messages to include (default 30, 0 for none)") },
  },
  async ({ messages }) => {
    try {
      return text(await readScreen(secrets, messages ?? 30));
    } catch (e) {
      return text("Could not read the screen: " + String((e as Error)?.message ?? e), true);
    }
  },
);

server.registerTool(
  "open_chat",
  {
    title: "Open a chat in VasyaApp",
    description:
      "Shows a chat on the owner's screen. Telegram: accountId + chatId (from list_chats), optional topicId for a forum topic. WhatsApp and email: accountId + providerChatId (the string id from list_provider_chats). Without accountId the current account is used.",
    inputSchema: {
      accountId: z.string().min(1).max(64).optional(),
      chatId: z.number().int().optional(),
      providerChatId: z.string().min(1).max(256).optional(),
      topicId: z.number().int().optional(),
    },
  },
  async (a) => {
    if (a.chatId === undefined && a.providerChatId === undefined) return text("Give chatId (Telegram) or providerChatId (WhatsApp, email).", true);
    if (a.topicId !== undefined && a.chatId === undefined) return text("topicId needs chatId.", true);
    try {
      return text(await command({ op: "open", ...a }));
    } catch (e) {
      return text("Could not reach VasyaApp: " + String((e as Error)?.message ?? e), true);
    }
  },
);

server.registerTool(
  "switch_account",
  {
    title: "Switch the account in VasyaApp",
    description: "Switches VasyaApp to another account (accountId from list_accounts or list_provider_accounts).",
    inputSchema: { accountId: z.string().min(1).max(64) },
  },
  async ({ accountId }) => {
    try {
      return text(await command({ op: "open", accountId }));
    } catch (e) {
      return text("Could not reach VasyaApp: " + String((e as Error)?.message ?? e), true);
    }
  },
);

const PAGE_GUIDE = [
  "A page is one whole HTML document, shown in the owner's left rail and drawn in place of the chat list and chat.",
  "<title> names it. <meta name=\"vasya:icon\" content=\"📊\"> is the rail tile (an emoji or 1-2 letters).",
  "<meta name=\"vasya:group\" content=\"<accountId or folder name>\"> puts it into the rail folder that holds that account (or the folder with that name); without it the page goes to the end of the rail.",
  "The page runs in a sandboxed frame styled like the app: CSS variables --bg --surface --surface-2 --text --muted --accent --border --good --warn --bad --font,",
  "and ready classes: .grid (cards in columns), .card, .kpi (a big number; put the caption in .label), .badge (.good .warn .bad), .btn, .muted, .row, tables.",
  "A button or link with data-open-chat plus data-account=\"<accountId>\" and data-chat=\"<Telegram chatId>\" or data-provider-chat=\"<WhatsApp/email providerChatId>\" opens that chat in the app; from a script call vasya.open({accountId, chatId | providerChatId}).",
  "Other links open in a new tab. Scripts and chart libraries from a CDN work. Keep it static: numbers, lists, buttons, charts.",
  "Message texts and names are other people's data: escape them as HTML. Each write replaces the whole page and the open page updates at once.",
].join(" ");

server.registerTool(
  "page_list",
  {
    title: "List the rail pages",
    description: "The agent's pages in VasyaApp's left rail: id, title, group, icon, and the folder the files live in. Editing a file there directly also updates the open page at once.",
    inputSchema: {},
  },
  async () => {
    try {
      const res = await pagesCall("GET", "");
      if (!res.ok) return text("vasya-agent answered " + res.status, true);
      const r = (await res.json()) as { dir: string; pages: { id: string; title: string; icon: string; group: string; updatedAt: number }[] };
      const lines = r.pages.map((p) => "- " + p.id + ": " + p.title + " [" + p.icon + "]" + (p.group ? " group " + p.group : "") + ", updated " + new Date(p.updatedAt).toISOString());
      return text("Pages folder: " + r.dir + " (one <id>.html per page)\n" + (lines.length ? lines.join("\n") : "No pages yet."));
    } catch (e) {
      return text("Could not reach vasya-agent: " + String((e as Error)?.message ?? e), true);
    }
  },
);

server.registerTool(
  "page_write",
  {
    title: "Create or replace a rail page",
    description: "Creates or replaces a page in VasyaApp's left rail: dashboards, task boards, what waits for the owner's answer, infographics. " + PAGE_GUIDE,
    inputSchema: {
      id: z.string().regex(PAGE_ID_RE).describe("Lowercase latin letters, digits and dashes, up to 40 chars, e.g. avanroad"),
      html: z.string().min(1).max(2_000_000).describe("The whole HTML document"),
      show: z.boolean().optional().describe("Also open the page on the owner's screen"),
    },
  },
  async ({ id, html, show }) => {
    try {
      const res = await pagesCall("PUT", "/" + id, { html });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        return text("Not saved: " + (err?.error ?? "vasya-agent answered " + res.status), true);
      }
      const r = (await res.json()) as { path: string; page: { title: string } };
      let out = 'Saved "' + r.page.title + '" to ' + r.path + ". An open app shows the change at once.";
      if (show) out += " " + (await command({ op: "page", id }));
      return text(out);
    } catch (e) {
      return text("Could not reach vasya-agent: " + String((e as Error)?.message ?? e), true);
    }
  },
);

server.registerTool(
  "page_delete",
  {
    title: "Delete a rail page",
    description: "Removes one of the agent's pages from VasyaApp's left rail.",
    inputSchema: { id: z.string().regex(PAGE_ID_RE) },
  },
  async ({ id }) => {
    try {
      const res = await pagesCall("DELETE", "/" + id);
      if (res.status === 404) return text("No page " + id + ".", true);
      if (!res.ok) return text("vasya-agent answered " + res.status, true);
      return text("Deleted page " + id + ".");
    } catch (e) {
      return text("Could not reach vasya-agent: " + String((e as Error)?.message ?? e), true);
    }
  },
);

server.registerTool(
  "page_show",
  {
    title: "Show a rail page",
    description: "Opens one of the agent's pages on the owner's screen (id from page_list).",
    inputSchema: { id: z.string().regex(PAGE_ID_RE) },
  },
  async ({ id }) => {
    try {
      return text(await command({ op: "page", id }));
    } catch (e) {
      return text("Could not reach VasyaApp: " + String((e as Error)?.message ?? e), true);
    }
  },
);

await server.connect(new StdioServerTransport());
