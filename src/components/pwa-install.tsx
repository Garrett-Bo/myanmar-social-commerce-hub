'use client';
import React, { useEffect, useState } from 'react';
import { Bell, Download, X } from 'lucide-react';
import { useAuth } from '@/context/auth-context';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

/**
 * PWA (27): registers the service worker, offers install when the
 * browser allows it, enables Web Push when VAPID is configured on the
 * server (honestly hidden/labelled when it is not), and badges the
 * installed app with the real unread count from the inbox API.
 */
export function PwaInstall() {
  const { currentShop, isDemo } = useAuth();
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [pushState, setPushState] = useState<'unknown' | 'off' | 'on' | 'unconfigured' | 'denied'>('unknown');
  const [note, setNote] = useState('');

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  // App badge = real unread total; cleared when zero / unsupported.
  useEffect(() => {
    if (isDemo || !currentShop?.id) return;
    let cancelled = false;
    const update = async () => {
      try {
        const res = await fetch(
          `/api/conversations?shopId=${encodeURIComponent(currentShop.id)}&limit=1`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const nav = navigator as Navigator & {
          setAppBadge?: (n?: number) => Promise<void>;
          clearAppBadge?: () => Promise<void>;
        };
        if (data.unreadTotal > 0) await nav.setAppBadge?.(data.unreadTotal);
        else await nav.clearAppBadge?.();
      } catch { /* badge is best-effort */ }
    };
    void update();
    const timer = setInterval(update, 60_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [currentShop?.id, isDemo]);

  useEffect(() => {
    if (isDemo) { setPushState('unconfigured'); return; }
    fetch('/api/push').then((r) => r.json()).then((d) => {
      if (!d.configured) setPushState('unconfigured');
      else if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
        setPushState('denied');
      } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        setPushState('on');
      } else setPushState('off');
    }).catch(() => setPushState('unconfigured'));
  }, [isDemo]);

  async function enablePush() {
    setNote('');
    try {
      const cfg = await (await fetch('/api/push')).json();
      if (!cfg.configured || !cfg.vapidPublicKey) {
        setPushState('unconfigured');
        setNote('Push is not configured on the server yet (VAPID keys). See docs/OPS.md.');
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { setPushState('denied'); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(cfg.vapidPublicKey) as BufferSource,
      });
      const res = await fetch('/api/push', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: currentShop?.id, subscription: sub.toJSON() }),
      });
      if (!res.ok) throw new Error('Could not save the push subscription.');
      setPushState('on');
      setNote('Notifications on for this device.');
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Could not enable notifications.');
    }
  }

  if (dismissed || (!installEvent && pushState !== 'off' && !note)) return null;
  return (
    <div className="no-print fixed bottom-20 lg:bottom-4 right-3 z-40 max-w-xs rounded-xl border border-slate-200 bg-white p-3 shadow-lg text-sm">
      <button type="button" aria-label="Dismiss" onClick={() => setDismissed(true)}
        className="absolute right-1 top-1 inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-500">
        <X className="h-4 w-4" />
      </button>
      <p className="pr-8 font-semibold text-slate-900">ShweShop on this phone</p>
      {note && <p className="mt-1 text-xs text-slate-600">{note}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {installEvent && (
          <button type="button"
            onClick={async () => {
              await installEvent.prompt();
              const choice = await installEvent.userChoice;
              if (choice.outcome === 'accepted') setInstallEvent(null);
            }}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-amber-600 px-3 font-semibold text-white">
            <Download className="h-4 w-4" /> Install app
          </button>
        )}
        {pushState === 'off' && (
          <button type="button" onClick={() => void enablePush()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 px-3 font-semibold text-slate-800">
            <Bell className="h-4 w-4" /> Notify me
          </button>
        )}
      </div>
    </div>
  );
}
