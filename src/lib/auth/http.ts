import { NextResponse } from 'next/server';
import { isDbConfigured } from '@/lib/db/postgres';

/** Shared helpers for /api/auth/* routes. Server-only. */

export function jsonError(status: number, error: string, headers?: HeadersInit) {
  return NextResponse.json({ error }, { status, headers });
}

/** 503 response when DATABASE_URL is unset (demo mode has no real auth). */
export function demoModeResponse(): NextResponse | null {
  if (isDbConfigured()) return null;
  return jsonError(503, 'Authentication is not configured on this deployment yet.');
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const { readJsonLimited } = await import('@/lib/http/request');
    const body = await readJsonLimited(request, 16 * 1024);
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  // Deliberately simple shape check; deliverability is proven by email flows.
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

export function validatePassword(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length < 8 || value.length > 256) return null;
  return value;
}

export const PASSWORD_RULE_MESSAGE = 'Password must be at least 8 characters.';
