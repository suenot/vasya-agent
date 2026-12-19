/**
 * Pages: HTML files the agent writes into <home>/pages and the owner sees in VasyaApp's left rail.
 * One file per page, <id>.html; its <title> and a few <meta name="vasya:*"> tags name it. A change to a
 * file (through the API or a plain file write) reaches the open app at once over the UI stream.
 */
import { watch, type FSWatcher } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const PAGE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const MAX_PAGES = 50;

export interface PageMeta {
  id: string;
  title: string;
  /** An emoji or one or two letters for the rail tile. */
  icon: string;
  /** Where the rail puts the page: an account id (its folder) or a folder name. Empty: at the end. */
  group: string;
  /** Changes whenever the file changes. */
  rev: string;
  updatedAt: number;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e: string) => ENTITIES[e] ?? "");
const CONTROL = /[\x00-\x1f\x7f\u{2028}\u{2029}]+/gu;
const oneLine = (s: string, max: number) => {
  const flat = decode(s).replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  return [...flat].slice(0, max).join("");
};

/** The content of <meta name="vasya:<name>" content="...">, attributes in any order. */
function metaTag(head: string, name: string): string | null {
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const n = /\bname\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    if ((n?.[2] ?? n?.[3])?.toLowerCase() !== "vasya:" + name) continue;
    const c = /\bcontent\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    return c ? (c[2] ?? c[3] ?? "") : "";
  }
  return null;
}

/** What the rail shows for a page, read from its HTML. */
export function parseMeta(id: string, html: string): Pick<PageMeta, "title" | "icon" | "group"> {
  const head = html.slice(0, 64 * 1024);
  const title = oneLine(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? "", 80) || id;
  const icon = oneLine(metaTag(head, "icon") ?? "", 4) || [...title][0]!.toUpperCase();
  const group = oneLine(metaTag(head, "group") ?? "", 80);
  return { title, icon, group };
}

const revOf = (size: number, mtimeMs: number) => size.toString(36) + "-" + Math.floor(mtimeMs).toString(36);

export class PagesStore {
  private watcher: FSWatcher | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last = "";
  private onChange: ((pages: PageMeta[]) => void) | null = null;

  constructor(readonly dir: string) {}

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700);
  }

  path(id: string): string {
    if (!PAGE_ID.test(id)) throw new RangeError("bad page id");
    return join(this.dir, id + ".html");
  }

  async list(): Promise<PageMeta[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const ids = names.filter((n) => n.endsWith(".html")).map((n) => n.slice(0, -5)).filter((id) => PAGE_ID.test(id)).sort();
    const pages = await Promise.all(ids.slice(0, MAX_PAGES).map((id) => this.read(id)));
    return pages.flatMap((p) => (p ? [p.meta] : []));
  }

  async read(id: string): Promise<{ meta: PageMeta; html: string } | null> {
    if (!PAGE_ID.test(id)) return null;
    try {
      const p = this.path(id);
      const s = await stat(p);
      if (!s.isFile() || s.size > MAX_PAGE_BYTES) return null;
      const html = await readFile(p, "utf8");
      return { meta: { id, ...parseMeta(id, html), rev: revOf(s.size, s.mtimeMs), updatedAt: Math.floor(s.mtimeMs) }, html };
    } catch {
      return null;
    }
  }

  /** Creates or replaces a page; the rename keeps a reader from seeing half a file. */
  async write(id: string, html: string): Promise<PageMeta> {
    if (Buffer.byteLength(html, "utf8") > MAX_PAGE_BYTES) throw new RangeError("page too large");
    const p = this.path(id);
    const exists = await stat(p).then(() => true, () => false);
    if (!exists && (await this.list()).length >= MAX_PAGES) throw new RangeError("too many pages");
    const tmp = join(this.dir, "." + id + "." + process.pid + "." + Date.now() + ".tmp");
    await writeFile(tmp, html, { mode: 0o600 });
    await rename(tmp, p);
    const page = await this.read(id);
    if (!page) throw new Error("page did not save");
    this.kick();
    return page.meta;
  }

  async remove(id: string): Promise<boolean> {
    const p = this.path(id);
    if (!(await stat(p).then(() => true, () => false))) return false;
    await rm(p, { force: true });
    this.kick();
    return true;
  }

  /** Reports the page list whenever a file in the folder changes (debounced, only real changes). */
  watch(onChange: (pages: PageMeta[]) => void): () => void {
    this.onChange = onChange;
    try {
      this.watcher = watch(this.dir, () => this.kick());
    } catch {
      this.watcher = null;
    }
    void this.list().then((pages) => (this.last = JSON.stringify(pages)));
    return () => {
      this.watcher?.close();
      this.watcher = null;
      this.onChange = null;
      clearTimeout(this.timer);
    };
  }

  private kick(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      const pages = await this.list();
      const sig = JSON.stringify(pages);
      if (sig === this.last) return;
      this.last = sig;
      this.onChange?.(pages);
    }, 120);
  }
}
