import { NextResponse } from 'next/server';

/**
 * Bounded request-body reading. Content-Length is checked first and the
 * actual text length second (a lying/absent header cannot bypass it), so
 * chat/webhook/billing endpoints cannot be fed unbounded bodies.
 */
export class BodyTooLargeError extends Error {
  status = 413;
  constructor(maxBytes: number) {
    super(`Request body too large (max ${Math.round(maxBytes / 1024)} KB).`);
  }
}

export async function readTextLimited(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new BodyTooLargeError(maxBytes);
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    throw new BodyTooLargeError(maxBytes);
  }
  return text;
}

export async function readJsonLimited<T = Record<string, unknown>>(
  request: Request, maxBytes = 64 * 1024,
): Promise<T> {
  const text = await readTextLimited(request, maxBytes);
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

/** Parse JSON with a size cap; returns null on invalid/oversized JSON. */
export async function readJsonOrNull<T = Record<string, unknown>>(
  request: Request, maxBytes = 64 * 1024,
): Promise<T | null> {
  try {
    return await readJsonLimited<T>(request, maxBytes);
  } catch {
    return null;
  }
}

export function bodyTooLargeResponse(err: unknown): NextResponse | null {
  return err instanceof BodyTooLargeError
    ? NextResponse.json({ error: err.message }, { status: 413 })
    : null;
}
