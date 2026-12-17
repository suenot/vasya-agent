/** Request guards for the browser routes. Threat: another page in the owner's browser. */

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Host must name loopback and this port (blocks DNS rebinding). */
export function hostIsLoopback(host: string | null, port: number): boolean {
  if (!host) return false;
  const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(host.trim().toLowerCase());
  if (!m) return false;
  return LOOPBACK.has(m[1]!) && Number(m[2]) === port;
}

/** Exact match only; a missing or "null" Origin is refused. */
export function originAllowed(origin: string | null, origins: readonly string[]): origin is string {
  return !!origin && origin !== "null" && origins.includes(origin);
}

export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization");
  const m = h ? /^Bearer\s+(\S+)$/i.exec(h.trim()) : null;
  return m ? m[1]! : null;
}

export function corsHeaders(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    vary: "Origin",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, PUT, DELETE",
    "access-control-max-age": "600",
  };
}

/** Constant-time string compare for tokens. */
export function sameToken(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function randomToken(bytes = 32): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Buffer.from(buf).toString("base64url");
}
