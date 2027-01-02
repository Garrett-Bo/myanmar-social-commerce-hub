import 'server-only';
import { createSign } from 'node:crypto';

/**
 * Google Sheets API sync (topic 40) - ENV-GATED, disabled by default.
 *
 * This is real API code, but it does nothing until Bo supplies Google
 * credentials manually (see docs/SHEETS_AND_CHANNEL_OAUTH.md):
 *   GOOGLE_SHEETS_SYNC_ENABLED=true
 *   plus EITHER a service account:
 *     GOOGLE_SHEETS_CLIENT_EMAIL + GOOGLE_SHEETS_PRIVATE_KEY
 *     (share the sheet with that email as Viewer)
 *   OR an OAuth refresh token:
 *     GOOGLE_OAUTH_CLIENT_ID + GOOGLE_OAUTH_CLIENT_SECRET
 *     + GOOGLE_OAUTH_REFRESH_TOKEN
 * Without those, sheetsSyncStatus() reports disabled and callers must
 * say so honestly - the CSV import/export in google-sheets.ts remains
 * the working path. No credential is ever sent to the browser.
 */

export type SheetsSyncStatus =
  | { enabled: true; auth: 'service_account' | 'oauth' }
  | { enabled: false; reason: string };

export function sheetsSyncStatus(): SheetsSyncStatus {
  if (process.env.GOOGLE_SHEETS_SYNC_ENABLED !== 'true') {
    return {
      enabled: false,
      reason:
        'Google Sheets sync is not enabled on this deployment ' +
        '(GOOGLE_SHEETS_SYNC_ENABLED is not "true"). Use CSV import/export.',
    };
  }
  if (process.env.GOOGLE_SHEETS_CLIENT_EMAIL && process.env.GOOGLE_SHEETS_PRIVATE_KEY) {
    return { enabled: true, auth: 'service_account' };
  }
  if (
    process.env.GOOGLE_OAUTH_CLIENT_ID &&
    process.env.GOOGLE_OAUTH_CLIENT_SECRET &&
    process.env.GOOGLE_OAUTH_REFRESH_TOKEN
  ) {
    return { enabled: true, auth: 'oauth' };
  }
  return {
    enabled: false,
    reason:
      'Google Sheets sync is enabled but no credentials are configured ' +
      '(service account or OAuth refresh token). See docs/SHEETS_AND_CHANNEL_OAUTH.md.',
  };
}

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

async function serviceAccountToken(): Promise<string> {
  const email = process.env.GOOGLE_SHEETS_CLIENT_EMAIL!;
  const key = process.env.GOOGLE_SHEETS_PRIVATE_KEY!.replace(/\\n/g, '\n');
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({
    iss: email, scope: SCOPE,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(key).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${signature}`,
    }),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (${res.status}).`);
  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) throw new Error('Google token exchange returned no token.');
  return json.access_token;
}

async function oauthToken(): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: process.env.GOOGLE_OAUTH_CLIENT_ID!,
      client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET!,
      refresh_token: process.env.GOOGLE_OAUTH_REFRESH_TOKEN!,
    }),
  });
  if (!res.ok) throw new Error(`Google OAuth refresh failed (${res.status}).`);
  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) throw new Error('Google OAuth refresh returned no token.');
  return json.access_token;
}

export interface SheetProductRow {
  sku: string; nameMm: string; nameEn: string; category: string;
  priceMmk: number; stockQuantity: number; imageUrl: string;
}

/**
 * Read product rows from a sheet. Expected columns (same as CSV export):
 * SKU | Name (Burmese) | Name (English) | Category | Price (MMK) |
 * Stock Quantity | Image URL. First row is treated as a header when its
 * first cell is "SKU". Throws when disabled - check sheetsSyncStatus()
 * first and surface the disabled reason instead.
 */
export async function fetchSheetProductRows(
  spreadsheetId: string,
): Promise<SheetProductRow[]> {
  const status = sheetsSyncStatus();
  if (!status.enabled) throw new Error(status.reason);
  const token = status.auth === 'service_account'
    ? await serviceAccountToken() : await oauthToken();
  const range = process.env.GOOGLE_SHEETS_RANGE?.trim() || 'A1:G1000';
  const url =
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}` +
    `/values/${encodeURIComponent(range)}`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) {
    throw new Error(
      `Sheets read failed (${res.status}). Check the sheet ID and that ` +
      'the sheet is shared with the service account / OAuth account.');
  }
  const json = (await res.json()) as { values?: unknown[][] };
  const values = Array.isArray(json.values) ? json.values : [];
  const rows: SheetProductRow[] = [];
  for (const cells of values.slice(0, 501)) {
    const c = cells.map((v) => String(v ?? '').trim());
    if (!c[0] || c[0].toLowerCase() === 'sku') continue;
    const priceMmk = Number(c[4]?.replace(/,/g, ''));
    const stockQuantity = Number(c[5]?.replace(/,/g, ''));
    if (!c[1] || !Number.isFinite(priceMmk) || priceMmk < 0) continue;
    rows.push({
      sku: c[0], nameMm: c[1], nameEn: c[2] || c[1],
      category: c[3] || 'General', priceMmk,
      stockQuantity: Number.isFinite(stockQuantity) && stockQuantity > 0
        ? Math.floor(stockQuantity) : 0,
      imageUrl: c[6] || '',
    });
    if (rows.length >= 500) break;
  }
  return rows;
}
