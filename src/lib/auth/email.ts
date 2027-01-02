import nodemailer from 'nodemailer';

/**
 * Transactional email via SMTP (nodemailer), configured purely by env:
 *   SMTP_HOST, SMTP_PORT (default 587), SMTP_USER, SMTP_PASS,
 *   SMTP_FROM (default SMTP_USER), SMTP_SECURE=true for implicit TLS (465).
 * APP_URL is the public base URL used to build links.
 *
 * No SMTP configured: in development the link is logged server-side only so
 * flows can be tested; in production nothing is sent and the link is NEVER
 * logged or returned to the client.
 */

export function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

export function appUrl(): string {
  return (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
}

export async function sendEmail(input: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<{ delivered: boolean; skipped: boolean }> {
  if (!isSmtpConfigured()) {
    if (process.env.NODE_ENV !== 'production') {
      console.log(`[email:dev] to=${input.to} subject=${JSON.stringify(input.subject)}\n${input.text}`);
    } else {
      console.error('[email] SMTP_* not configured; email not sent to', input.to);
    }
    return { delivered: false, skipped: true };
  }
  const port = Number(process.env.SMTP_PORT ?? 587);
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  await transporter.sendMail({
    from: process.env.SMTP_FROM ?? process.env.SMTP_USER,
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
  });
  return { delivered: true, skipped: false };
}

export async function sendPasswordResetEmail(to: string, token: string): Promise<void> {
  const link = `${appUrl()}/reset-password?token=${encodeURIComponent(token)}`;
  await sendEmail({
    to,
    subject: 'Reset your ShweShop password',
    text: `Reset your ShweShop password (link valid for 1 hour):\n${link}\n\nIf you did not request this, ignore this email.`,
  });
}

export async function sendInviteEmail(
  to: string,
  token: string,
  shopName?: string,
): Promise<void> {
  const link = `${appUrl()}/invite/${encodeURIComponent(token)}`;
  await sendEmail({
    to,
    subject: shopName ? `You are invited to ${shopName} on ShweShop` : 'You are invited to ShweShop',
    text: `You have been invited to join ${shopName ?? 'a shop'} on ShweShop (link valid for 7 days):\n${link}`,
  });
}

export async function sendVerificationEmail(to: string, token: string): Promise<void> {
  const link = `${appUrl()}/verify-email?token=${encodeURIComponent(token)}`;
  await sendEmail({
    to,
    subject: 'Verify your ShweShop email',
    text: `Verify your ShweShop email (link valid for 24 hours):\n${link}\n\n` +
      'You need a verified email to create a shop, accept a team invitation, or use admin access. ' +
      'If you did not create this account, ignore this email.',
  });
}
