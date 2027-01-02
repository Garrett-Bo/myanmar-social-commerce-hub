/** Client-side fetch helper for our own API routes. Throws Error with the
 *  server's `error` message so pages can show it directly. */
export async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
  return json;
}

export function apiPost<T>(url: string, body: unknown): Promise<T> {
  return apiJson<T>(url, { method: 'POST', body: JSON.stringify(body) });
}
export function apiPatch<T>(url: string, body: unknown): Promise<T> {
  return apiJson<T>(url, { method: 'PATCH', body: JSON.stringify(body) });
}
