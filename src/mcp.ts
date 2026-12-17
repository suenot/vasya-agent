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

await server.connect(new StdioServerTransport());
