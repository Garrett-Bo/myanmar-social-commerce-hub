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

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789',
  '1234567890', 'qwerty123', 'qwertyuiop', '11111111', '00000000',
  'iloveyou', 'letmein123', 'admin123', 'welcome1', 'monkey123',
  'football', 'baseball', 'sunshine', 'princess', 'dragon123',
  'myanmar123', 'yangon123', 'shweshop', 'shweshop123', 'kpay1234',
  'abcd1234', 'abc12345', '1q2w3e4r', 'qazwsxedc', 'zxcvbnm1',
]);

/**
 * Password policy (topic 39): at least 10 characters, not a common
 * password, not all one character, and not the account email / its
 * local part. Existing passwords are unaffected (login does not call
 * this); it applies to register + reset only.
 */
export function validatePassword(value: unknown, email?: string | null): string | null {
  if (typeof value !== 'string') return null;
  if (value.length < 10 || value.length > 256) return null;
  const lower = value.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return null;
  if (/^(.)\1+$/.test(value)) return null;
  if (email) {
    const local = email.split('@')[0]?.toLowerCase();
    if (lower === email.toLowerCase() || (local && local.length >= 4 && lower === local)) {
      return null;
    }
  }
  return value;
}

export const PASSWORD_RULE_MESSAGE =
  'Password must be at least 10 characters and not a common password.';
