/** The few vasya-server calls vasya-agent makes itself. */

/** What a dock session's agent key may do comes from the owner's policy (policy.ts). Edit, delete and forward are never granted. */
export interface KeyRequest {
  scopes: string[];
  /** Null: every account of the owner. */
  accountIds: string[] | null;
  /** Null: the key never expires. */
  ttlSecs: number | null;
}

export interface AgentKey {
  id: string;
  secret: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function createAgentKey(apiUrl: string, ownerToken: string, name: string, want: KeyRequest, fetchImpl: Fetch = fetch): Promise<AgentKey> {
  const res = await fetchImpl(apiUrl + "/api/v1/agent-keys", {
    method: "POST",
    headers: { authorization: "Bearer " + ownerToken, "content-type": "application/json" },
    body: JSON.stringify({ name, scopes: want.scopes, ttlSecs: want.ttlSecs, ...(want.accountIds ? { accountIds: want.accountIds } : {}) }),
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
