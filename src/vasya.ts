/** The few vasya-server calls vasya-agent makes itself. */

/** What a dock session's agent key may do. Edit, delete and forward stay out. */
export const SESSION_SCOPES = ["accounts:read", "chats:read", "messages:read", "messages:send", "folders:read"] as const;
export const SESSION_KEY_TTL_SECS = 12 * 3600;

export interface AgentKey {
  id: string;
  secret: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function createAgentKey(apiUrl: string, ownerToken: string, name: string, fetchImpl: Fetch = fetch): Promise<AgentKey> {
  const res = await fetchImpl(apiUrl + "/api/v1/agent-keys", {
    method: "POST",
    headers: { authorization: "Bearer " + ownerToken, "content-type": "application/json" },
    body: JSON.stringify({ name, scopes: SESSION_SCOPES, ttlSecs: SESSION_KEY_TTL_SECS }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error("could not create the session's agent key: HTTP " + res.status);
  const body = (await res.json()) as { id?: unknown; secret?: unknown };
  if (typeof body.id !== "string" || typeof body.secret !== "string") throw new Error("vasya-server returned no agent key");
  return { id: body.id, secret: body.secret };
}

export async function revokeAgentKey(apiUrl: string, ownerToken: string, id: string, fetchImpl: Fetch = fetch): Promise<void> {
  await fetchImpl(apiUrl + "/api/v1/agent-keys/" + encodeURIComponent(id), {
    method: "DELETE",
    headers: { authorization: "Bearer " + ownerToken },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
}
