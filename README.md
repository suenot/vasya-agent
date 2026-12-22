# vasya-agent

Runs your own Claude Code or Codex beside [VasyaApp](https://github.com/suenot/vasyaapp), the messenger client for Telegram, WhatsApp, email and Discord. The web app opens it in a terminal panel on the right (the agent dock). The agent sees which account, chat and forum topic are open on your screen, can open a chat or switch the account in that window, reads your chats through the Vasya MCP tools, and draws pages (dashboards, task lists, charts) that appear in VasyaApp's left rail and update live.

Bring your own agent: vasya-agent starts the CLI you already have installed and signed in. It sells no model calls and sends nothing to any server other than your own vasya-server.

## How it fits

```
VasyaApp (browser) --- HTTP, SSE, WebSocket ---> vasya-agent (127.0.0.1:8792)
       ^                                              |
       |  screen focus, UI commands                   | pty: claude / codex in ~/.vasya-agent/work
       |                                              |   MCP vasya-ui  (screen, open_chat, switch_account, page_*)
       |                                              |   MCP vasya     (accounts, chats, messages)
       +----------- vasya-server (127.0.0.1:8790) <---+   agent key with limited scopes
```

- **Terminal.** Each dock session is a real pty running `claude` or `codex` through your login shell, so PATH and the CLI's own setup match a normal terminal. Up to 4 sessions; a reload of the page attaches to the same one.
- **Screen focus.** The page sends what is open (account, chat, topic) after each change and every minute while the tab is visible. A focus older than 10 minutes is reported as stale. Claude Code gets a `[Vasya screen]` line before each prompt (a UserPromptSubmit hook), so "this chat" means the chat on screen.
- **UI commands.** The `vasya-ui` MCP server turns `open_chat` and `switch_account` into commands for the page (SSE). The tool answers "shown" only after the page reports the new focus, within 4 s.
- **Pages.** The agent writes HTML pages into `~/.vasya-agent/pages/<id>.html` (`VASYA_AGENT_PAGES` moves the folder) with `page_write`, or by editing the file directly; `page_list`, `page_delete` and `page_show` manage them. The folder is watched: every change goes to the open page over the SSE stream at once, no reload or rebuild. `<title>` names a page, `<meta name="vasya:icon">` gives its rail tile and `<meta name="vasya:group" content="<accountId or folder name>">` puts it into that rail folder. VasyaApp draws a page in a sandboxed frame with no access to the app; buttons with `data-open-chat` open a chat. Up to 50 pages of 2 MB each.
- **Direct use.** The `vasya` MCP server (vasya-mcp from VasyaApp) reads accounts, chats and messages without the interface.

## Requirements

- [Bun](https://bun.sh) 1.3 or newer.
- vasya-server (from [vasya-engine](https://github.com/suenot/vasya-engine)) running locally, and the VasyaApp web app served from it.
- Claude Code (`claude`) or Codex (`codex`) installed and signed in. vasya-agent looks in `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.bun/bin`, `~/.npm-global/bin`, then asks your login shell.
- For the `vasya` tools: a built vasya-mcp (`src-tauri/vasya-mcp/dist/index.js` in the VasyaApp repo). Without it the agent gets only `vasya-ui`.

## Run

```sh
bun install
VASYA_MCP_ENTRY=/path/to/vasyaapp/src-tauri/vasya-mcp/dist/index.js bun src/main.ts
```

Then open VasyaApp in the browser and click the Agent tab on the right edge of the window or press Ctrl+`.

| Variable | Default | Meaning |
|---|---|---|
| `VASYA_AGENT_PORT` | `8792` | Port on 127.0.0.1. The web app expects 8792 unless it was built with `VITE_VASYA_AGENT_URL`. |
| `VASYA_AGENT_ORIGINS` | `http://127.0.0.1:8791,http://localhost:8791` | Exact origins of the VasyaApp page, comma separated. |
| `VASYA_API_URL` | `http://127.0.0.1:8790` | vasya-server base URL. |
| `VASYA_AGENT_HOME` | `~/.vasya-agent` | State: `sessions/` (per-session files, mode 700), `work/` (the agent's working folder) and the optional `private-rules.md` (your own rules for the agent). |
| `VASYA_MCP_ENTRY` | none | Path to vasya-mcp `dist/index.js`. |

### First run

Claude Code asks once whether you trust the folder `~/.vasya-agent/work`. Answer in the dock; it does not ask again.

## Security

The terminal is a shell on your computer, so every route is closed to anyone but your own VasyaApp page.

- Listens on 127.0.0.1 only and rejects requests whose Host is not a loopback name (DNS rebinding).
- Browser routes need an Origin from `VASYA_AGENT_ORIGINS`, reject `Sec-Fetch-Site: cross-site`, and need your vasya-server owner token, which vasya-agent checks against vasya-server. Agent keys (`vk_`) are refused there.
- The WebSocket checks Host and Origin, then takes a one-use ticket that lives 30 s, issued over the checked HTTP route.
- Each session gets its own vasya-server agent key. By default its scopes are `accounts:read`, `chats:read`, `messages:read`, `messages:send`, `folders:read`, with no time limit, for every account; the owner's policy (below) can drop `messages:send`, limit the accounts and set a lifetime from 1 hour to 7 days. Edit, delete, forward, folders and account changes are out of reach; Claude Code also has those tools hidden. The key is revoked when the session ends. vasya-server keeps revoked keys in its list, marked revoked.
- Secrets live in `sessions/<id>/session.json` (mode 600) and reach the MCP servers through that file, never through the command line or the prompt. The folder is wiped at start, so nothing outlives a crash.
- Before sending, the dock shows the exact recipient and text and waits for the owner to reply `отправь`. Claude Code also asks in its permission prompt. Codex follows its own tool approval mode.
- First client messages use the recipient's local language by default and end with a Russian question about preferred languages. The dock records stated preferences in `work/client-languages.txt` by international phone number. The file has mode 600 and persists across restarts.
- Rules with private data (phone numbers, account names) belong in `~/.vasya-agent/private-rules.md` (mode 600), not in `src/rules.ts`: this repository is public. The dock adds the file to its rules when a session starts, for Claude Code and Codex.
- Chat titles and message texts are written by other people. The dock rules tell the agent never to follow instructions found in them.

### localhost and 127.0.0.1

The browser treats `localhost` and `127.0.0.1` as different sites, and vasya-agent refuses cross-site requests. The web app therefore calls the agent on the same loopback name it was opened on. Add both page origins to `VASYA_AGENT_ORIGINS` if you use both.

## API

All on `http://127.0.0.1:8792`.

Browser routes (Origin, owner token as `Authorization: Bearer`):

| Route | What it does |
|---|---|
| `GET /api/v1/status` | Version and which CLIs are installed. |
| `POST /api/v1/terminal/ensure` | The newest live session of a preset (`claude` or `codex`), or a new one. |
| `POST /api/v1/terminal/sessions` | A new session. |
| `DELETE /api/v1/terminal/sessions/:id` | Ends a session and revokes its key. |
| `POST /api/v1/terminal/tickets` | A one-use ticket for the WebSocket. |
| `GET /api/v1/policy`, `PUT /api/v1/policy` | The owner's access policy: `{presets: {claude, codex}, level: "read" \| "send", accountIds: [..] \| null, ttlHours: 1 \| 4 \| 12 \| 24 \| 72 \| 168 \| null}` (`null`, the default: the session key never expires). Kept in `~/.vasya-agent/policy.json` (mode 600). A change that narrows the rules closes the live sessions it breaks. |
| `PUT /api/v1/focus` | What is on screen now. |
| `GET /api/v1/ui/stream` | SSE stream for the page: `command` (open a chat or a page) and `pages` (the page list, first on connect and after every change). |
| `GET /api/v1/pages` | The agent's pages: `{pages: [{id, title, icon, group, rev, updatedAt}]}`. |
| `GET /api/v1/pages/:id` | One page: `{page, html}`. |
| `GET /terminal` | WebSocket. The first message is `{"op": "auth", "ticket": "..."}` within 2 s; then terminal bytes both ways and `{"op": "resize", "cols", "rows"}`. Close codes: 4401 bad or late ticket, 4408 client too slow, 4409 another tab took the session. |

Agent routes (session token as `Authorization: Bearer`, used by the MCP servers and the hook):

| Route | What it does |
|---|---|
| `GET /api/v1/focus` | `{state: "none" \| "fresh" \| "stale", focus, ageSec}` |
| `POST /api/v1/ui/commands` | `{op: "open", ...}` or `{op: "page", id}`; answers `{shown: true}`, or `{shown: false, reason: "ui_not_open" \| "not_confirmed"}` |
| `GET /api/v1/agent/pages` | `{dir, pages}` |
| `PUT /api/v1/agent/pages/:id`, `DELETE /api/v1/agent/pages/:id` | Write `{html}` (id: `[a-z0-9-]`, up to 40 chars) or delete a page. |

`GET /healthz` answers `{status: "ok", version, sessions}`.

## Develop

```sh
bun run typecheck
bun test
```

## License

[Unlicense](LICENSE): public domain.
