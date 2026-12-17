/**
 * The owner's vasya session token, checked against vasya-server.
 * GET /api/v1/agent-keys answers 200 only to a human session: agent keys get 403,
 * so an agent key can never open a terminal here.
 */
export class UpstreamError extends Error {}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class OwnerAuth {
  private cache = new Map<string, { ok: boolean; until: number }>();

  constructor(
    private apiUrl: string,
    private fetchImpl: Fetch = fetch,
    private now: () => number = Date.now,
  ) {}

  async verify(token: string | null): Promise<boolean> {
    if (!token || token.startsWith("vk_") || token.length > 4096) return false;
    const key = new Bun.CryptoHasher("sha256").update(token).digest("hex");
    const hit = this.cache.get(key);
    if (hit && hit.until > this.now()) return hit.ok;
    let res: Response;
    try {
      res = await this.fetchImpl(this.apiUrl + "/api/v1/agent-keys", {
        headers: { authorization: "Bearer " + token },
        signal: AbortSignal.timeout(5000),
      });
    } catch (e) {
      throw new UpstreamError("vasya-server is not reachable: " + String((e as Error)?.message ?? e));
    }
    if (res.status >= 500) throw new UpstreamError("vasya-server answered " + res.status);
    const ok = res.ok;
    if (this.cache.size > 64) this.cache.clear();
    this.cache.set(key, { ok, until: this.now() + (ok ? 60_000 : 10_000) });
    return ok;
  }
}
