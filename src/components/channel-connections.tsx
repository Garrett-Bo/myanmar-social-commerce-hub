'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Loader2,
  MessageCircle,
  MessagesSquare,
  Music2,
  PhoneCall,
  Power,
  RefreshCw,
  Send,
  Copy,
  ShieldCheck,
  Trash2,
} from 'lucide-react';

/**
 * Channel connection settings: Messenger, TikTok, Telegram, Viber.
 *
 * Plain slate/amber, no gradients, mobile-first. Tokens are typed into a
 * password field, sent once to /api/channels, then cleared from state; the
 * UI only ever shows the masked token_hint returned by the API.
 */

type Platform = 'facebook' | 'tiktok' | 'telegram' | 'viber';

interface Channel {
  id: string;
  platform: Platform;
  account_name: string | null;
  page_id: string | null;
  is_active: boolean;
  status: string;
  last_message_at: string | null;
  last_error: string | null;
  token_hint: string | null;
  demo?: boolean;
}

interface PlatformInfo {
  platform: Platform;
  label: string;
  icon: typeof MessageCircle;
  /** What the base plan / extra-connection pricing means for this channel. */
  pricingNote: string;
  idLabel: string;
  idPlaceholder: string;
  tokenLabel: string;
  steps: string[];
  limitNote?: string;
}

const PLATFORM_INFO: PlatformInfo[] = [
  {
    platform: 'facebook',
    label: 'Messenger',
    icon: MessageCircle,
    pricingNote: 'Extra connection · +10,000 MMK/month',
    idLabel: 'Facebook Page ID',
    idPlaceholder: 'e.g. 123456789012345',
    tokenLabel: 'Page access token',
    steps: [
      'Open Meta for Developers and select (or create) your app.',
      'Add the Messenger product and connect your Facebook Page.',
      'Generate a Page access token and paste it below.',
      'In the app’s webhook settings, subscribe the Page to messages so customer chats reach ShweShop.',
    ],
  },
  {
    platform: 'telegram',
    label: 'Telegram',
    icon: Send,
    pricingNote: 'Extra connection · +10,000 MMK/month',
    idLabel: 'Bot username',
    idPlaceholder: 'e.g. @myshop_bot',
    tokenLabel: 'Bot token',
    steps: [
      'Open Telegram and message @BotFather.',
      'Send /newbot and follow the prompts to name your shop bot.',
      'BotFather replies with a bot token — paste it below.',
      'Customers must open your bot and tap Start before you can message them.',
    ],
  },
  {
    platform: 'tiktok',
    label: 'TikTok',
    icon: Music2,
    pricingNote: 'Can be your included base connection',
    idLabel: 'TikTok Shop ID / username',
    idPlaceholder: 'e.g. @myshop',
    tokenLabel: 'Access token (if you have one)',
    steps: [
      'Open TikTok Seller Center and note your shop username.',
      'Paste it below so orders and chats are labelled with the right shop.',
      'If TikTok gave you an access token through a partner app, paste that too.',
    ],
    limitNote:
      'TikTok does not allow sending replies with a pasted token — that needs an approved TikTok partner app. For now, reply in TikTok Seller Center; ShweShop keeps the connection ready.',
  },
  {
    platform: 'viber',
    label: 'Viber',
    icon: PhoneCall,
    pricingNote: 'Can be your included base connection',
    idLabel: 'Viber Public Account / bot name',
    idPlaceholder: 'e.g. My Shop',
    tokenLabel: 'Bot token (if you have one)',
    steps: [
      'Register a Viber Bot / Public Account for your shop with Viber.',
      'Copy the bot authentication token Viber issues you.',
      'Paste the bot name and token below.',
      'Customers must subscribe to your bot before you can message them.',
    ],
    limitNote:
      'Viber sending needs the registered bot plus subscribed customers. Until that registration is verified, reply in the Viber app; ShweShop keeps the connection ready.',
  },
];

const STATUS_STYLES: Record<string, string> = {
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  limited: 'bg-amber-50 text-amber-800 ring-amber-200',
  paused: 'bg-slate-100 text-slate-600 ring-slate-200',
  error: 'bg-red-50 text-red-700 ring-red-200',
  disconnected: 'bg-slate-100 text-slate-500 ring-slate-200',
};

const STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  limited: 'Connected · limited',
  paused: 'Paused',
  error: 'Needs attention',
  disconnected: 'Not connected',
};

interface FormState {
  accountName: string;
  pageId: string;
  accessToken: string;
}

const EMPTY_FORM: FormState = { accountName: '', pageId: '', accessToken: '' };

interface SetupChannel {
  platform: string; label: string; webhookUrl: string | null;
  verifyTokenEnv: string | null; verifyTokenConfigured: boolean;
  steps: string[]; warning: string | null;
}

export default function ChannelConnections({ shopId }: { shopId: string }) {
  const [setup, setSetup] = useState<SetupChannel[]>([]);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!shopId) return;
    fetch(`/api/channels/setup?shopId=${encodeURIComponent(shopId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.channels) setSetup(d.channels); })
      .catch(() => undefined);
  }, [shopId]);
  async function copyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(''), 2000);
    } catch { setCopied(''); }
  }
  const [channels, setChannels] = useState<Channel[]>([]);
  const [demo, setDemo] = useState(false);
  const [paidConnections, setPaidConnections] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openPlatform, setOpenPlatform] = useState<Platform | null>(null);
  const [forms, setForms] = useState<Record<Platform, FormState>>({
    facebook: EMPTY_FORM,
    telegram: EMPTY_FORM,
    tiktok: EMPTY_FORM,
    viber: EMPTY_FORM,
  });
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/channels?shopId=${encodeURIComponent(shopId)}`);
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? 'Could not load channels.');
      setChannels(body.channels ?? []);
      setDemo(Boolean(body.demo));
      setPaidConnections(
        typeof body.paidConnections === 'number' ? body.paidConnections : null,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load channels.');
    } finally {
      setLoading(false);
    }
  }, [shopId]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeCount = channels.filter((c) => c.is_active).length;

  async function connect(info: PlatformInfo) {
    const form = forms[info.platform];
    if (!form.accessToken.trim()) {
      setError(`Paste your ${info.tokenLabel.toLowerCase()} first.`);
      return;
    }
    setBusy(`connect-${info.platform}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/channels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopId,
          platform: info.platform,
          accountName: form.accountName.trim() || undefined,
          pageId: form.pageId.trim() || undefined,
          accessToken: form.accessToken.trim(),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          body?.code === 'connection_limit'
            ? `${body.error} Pause another channel or upgrade to add ${info.label}.`
            : (body?.error ?? 'Could not connect.'),
        );
      }
      // Clear the token from state as soon as it has been sent.
      setForms((prev) => ({ ...prev, [info.platform]: EMPTY_FORM }));
      setOpenPlatform(null);
      setNotice(
        body.demo
          ? `${info.label}: demo connection accepted — token was not stored.`
          : `${info.label} connected.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not connect.');
    } finally {
      setBusy(null);
    }
  }

  async function patch(channel: Channel, action: 'toggle' | 'test') {
    setBusy(`${action}-${channel.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/channels', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopId,
          id: channel.id,
          action,
          isActive: action === 'toggle' ? !channel.is_active : undefined,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? 'Something went wrong.');
      if (action === 'test') {
        setNotice(body.detail ?? (body.ok ? 'Connection looks good.' : 'Test finished.'));
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(null);
    }
  }

  async function disconnect(channel: Channel, label: string) {
    if (
      !window.confirm(
        `Disconnect ${label}? The stored token will be deleted and you will need to paste it again to reconnect.`,
      )
    ) {
      return;
    }
    setBusy(`disconnect-${channel.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/channels?shopId=${encodeURIComponent(shopId)}&id=${encodeURIComponent(channel.id)}`,
        { method: 'DELETE' },
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? 'Could not disconnect.');
      setNotice(`${label} disconnected.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disconnect.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
      <header className="mb-5">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
          <MessagesSquare className="h-5 w-5 text-amber-600" aria-hidden />
          Sales channels
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Your base plan includes 1 active connection (TikTok or Viber).
          Messenger, Telegram, or any extra connection is +10,000 MMK/month.
          {paidConnections != null && (
            <>
              {' '}
              You have {paidConnections} paid connection
              {paidConnections === 1 ? '' : 's'} · {activeCount} active.
            </>
          )}
        </p>
        <p className="mt-2 flex items-start gap-1.5 text-xs text-slate-500">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
          Tokens are stored on the server only and shown masked. Never share a
          token in chat or screenshots.
        </p>
      </header>

      {setup.length > 0 && (
        <div className="mb-4 rounded-xl bg-white p-4 ring-1 ring-slate-200">
          <h3 className="text-sm font-bold text-slate-900">Webhook setup help</h3>
          <p className="mt-1 text-xs text-slate-500">
            Paste these URLs into each platform. Verify-token values live in
            your host env and are never shown here — copy them from there.
          </p>
          <ul className="mt-3 space-y-3">
            {setup.map((c) => (
              <li key={c.platform} className="text-sm">
                <p className="font-semibold text-slate-900">{c.label}</p>
                {c.webhookUrl && (
                  <div className="mt-1 flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded-lg bg-slate-50 px-2.5 py-2 text-xs text-slate-700 ring-1 ring-slate-200">
                      {c.webhookUrl}
                    </code>
                    <button type="button"
                      onClick={() => void copyText(c.platform, c.webhookUrl!)}
                      className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700">
                      <Copy className="h-3.5 w-3.5" />
                      {copied === c.platform ? 'Copied' : 'Copy URL'}
                    </button>
                  </div>
                )}
                {c.verifyTokenEnv && (
                  <p className="mt-1 text-xs text-slate-500">
                    Verify token: <code>{c.verifyTokenEnv}</code> in host env —{' '}
                    {c.verifyTokenConfigured
                      ? <span className="font-semibold text-emerald-700">configured</span>
                      : <span className="font-semibold text-red-700">not set yet</span>}
                  </p>
                )}
                <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs text-slate-600">
                  {c.steps.map((step) => <li key={step}>{step}</li>)}
                </ol>
                {c.warning && (
                  <p className="mt-1.5 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                    {c.warning}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {demo && (
        <p className="mb-4 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          Demo mode — the server has no service-role key yet, so connections
          are preview-only and tokens are not stored.
        </p>
      )}
      {error && (
        <p className="mb-4 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}
      {notice && (
        <p className="mb-4 flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 ring-1 ring-emerald-200">
          <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {notice}
        </p>
      )}

      {loading ? (
        <p className="flex items-center gap-2 py-10 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Loading channels…
        </p>
      ) : (
        <ul className="space-y-3">
          {PLATFORM_INFO.map((info) => {
            const channel = channels.find((c) => c.platform === info.platform);
            const connected = Boolean(
              channel && channel.status !== 'disconnected',
            );
            const status = channel?.status ?? 'disconnected';
            const isOpen = openPlatform === info.platform;
            const form = forms[info.platform];
            const Icon = info.icon;

            return (
              <li
                key={info.platform}
                className="rounded-xl bg-white ring-1 ring-slate-200"
              >
                <div className="flex items-start gap-3 px-4 py-3.5">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
                    <Icon className="h-5 w-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        {info.label}
                      </h3>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${STATUS_STYLES[status] ?? STATUS_STYLES.disconnected}`}
                      >
                        {STATUS_LABELS[status] ?? status}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {info.pricingNote}
                    </p>
                    {connected && channel && (
                      <p className="mt-1 truncate text-xs text-slate-600">
                        {channel.account_name || channel.page_id || 'Connected'}
                        {channel.token_hint && (
                          <span className="text-slate-400">
                            {' '}
                            · token {channel.token_hint}
                          </span>
                        )}
                        {channel.last_message_at && (
                          <span className="text-slate-400">
                            {' '}
                            · last message{' '}
                            {new Date(channel.last_message_at).toLocaleString()}
                          </span>
                        )}
                      </p>
                    )}
                    {channel?.last_error && (
                      <p className="mt-1 text-xs text-red-600">
                        {channel.last_error}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setOpenPlatform(isOpen ? null : info.platform)
                    }
                    className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50"
                    aria-expanded={isOpen}
                  >
                    <span className="flex items-center gap-1">
                      {connected ? 'Reconnect' : 'Connect'}
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                        aria-hidden
                      />
                    </span>
                  </button>
                </div>

                {connected && channel && (
                  <div className="flex flex-wrap gap-2 border-t border-slate-100 px-4 py-3">
                    <button
                      type="button"
                      disabled={busy != null}
                      onClick={() => void patch(channel, 'test')}
                      className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {busy === `test-${channel.id}` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                      )}
                      Test connection
                    </button>
                    <button
                      type="button"
                      disabled={busy != null}
                      onClick={() => void patch(channel, 'toggle')}
                      className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Power className="h-3.5 w-3.5" aria-hidden />
                      {channel.is_active ? 'Pause' : 'Resume'}
                    </button>
                    <button
                      type="button"
                      disabled={busy != null}
                      onClick={() => void disconnect(channel, info.label)}
                      className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-red-700 ring-1 ring-red-200 hover:bg-red-50 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      Disconnect
                    </button>
                  </div>
                )}

                {isOpen && (
                  <div className="border-t border-slate-100 px-4 py-4">
                    <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-600">
                      {info.steps.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>

                    {info.limitNote && (
                      <p className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
                        <AlertTriangle
                          className="mt-0.5 h-3.5 w-3.5 shrink-0"
                          aria-hidden
                        />
                        {info.limitNote}
                      </p>
                    )}

                    <div className="mt-4 space-y-3">
                      <label className="block">
                        <span className="mb-1 block text-xs font-medium text-slate-700">
                          Shop / account name
                        </span>
                        <input
                          type="text"
                          value={form.accountName}
                          onChange={(e) =>
                            setForms((prev) => ({
                              ...prev,
                              [info.platform]: {
                                ...prev[info.platform],
                                accountName: e.target.value,
                              },
                            }))
                          }
                          placeholder="e.g. Shwe Fashion"
                          autoComplete="off"
                          className="w-full rounded-lg px-3 py-2 text-sm text-slate-900 ring-1 ring-slate-300 outline-none placeholder:text-slate-400 focus:ring-2 focus:ring-amber-500"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs font-medium text-slate-700">
                          {info.idLabel}
                        </span>
                        <input
                          type="text"
                          value={form.pageId}
                          onChange={(e) =>
                            setForms((prev) => ({
                              ...prev,
                              [info.platform]: {
                                ...prev[info.platform],
                                pageId: e.target.value,
                              },
                            }))
                          }
                          placeholder={info.idPlaceholder}
                          autoComplete="off"
                          className="w-full rounded-lg px-3 py-2 text-sm text-slate-900 ring-1 ring-slate-300 outline-none placeholder:text-slate-400 focus:ring-2 focus:ring-amber-500"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs font-medium text-slate-700">
                          {info.tokenLabel}
                        </span>
                        <input
                          type="password"
                          value={form.accessToken}
                          onChange={(e) =>
                            setForms((prev) => ({
                              ...prev,
                              [info.platform]: {
                                ...prev[info.platform],
                                accessToken: e.target.value,
                              },
                            }))
                          }
                          placeholder="Paste token — shown masked after saving"
                          autoComplete="off"
                          className="w-full rounded-lg px-3 py-2 text-sm text-slate-900 ring-1 ring-slate-300 outline-none placeholder:text-slate-400 focus:ring-2 focus:ring-amber-500"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={busy != null}
                        onClick={() => void connect(info)}
                        className="w-full rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50 sm:w-auto"
                      >
                        {busy === `connect-${info.platform}`
                          ? 'Connecting…'
                          : `Connect ${info.label}`}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
