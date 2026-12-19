#!/usr/bin/env bun
/** vasya-agent: loopback host for the owner's Claude Code / Codex beside VasyaApp. */
import { loadConfig } from "./config.ts";
import { Detector } from "./detect.ts";
import { realLauncher } from "./launcher.ts";
import { OwnerAuth } from "./owner.ts";
import { PolicyStore } from "./policy.ts";
import { createServer } from "./server.ts";
import { prepareHome } from "./session-files.ts";
import { VERSION } from "./version.ts";

const cfg = loadConfig();
await prepareHome(cfg);
const detector = new Detector(cfg.shell);
const owner = new OwnerAuth(cfg.apiUrl);
const policy = new PolicyStore(cfg.home);
await policy.load();
const app = createServer({
  cfg,
  verifyOwner: (t) => owner.verify(t),
  launcher: realLauncher(cfg, detector, policy),
  policy,
  presets: () => detector.presets(),
});
await app.pages.init();
const stopPages = app.pages.watch((pages) => app.bus.broadcast("pages", { pages }));
const server = Bun.serve({ hostname: cfg.host, port: cfg.port, fetch: app.fetch, websocket: app.websocket, idleTimeout: 120 });
const found = await detector.presets();
console.log(
  "[vasya-agent] v" + VERSION + " on http://" + cfg.host + ":" + server.port +
    " origins=" + cfg.origins.join(",") + " api=" + cfg.apiUrl +
    " claude=" + (found.claude ? "yes" : "no") + " codex=" + (found.codex ? "yes" : "no") +
    " vasya-mcp=" + (cfg.mcpEntry ? "yes" : "no") + " pages=" + cfg.pagesDir,
);

let stopping = false;
async function stop(sig: string) {
  if (stopping) return;
  stopping = true;
  console.log("[vasya-agent] " + sig + ": closing sessions");
  stopPages();
  await Promise.race([app.sessions.shutdown(), Bun.sleep(5000)]);
  server.stop(true);
  process.exit(0);
}
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
