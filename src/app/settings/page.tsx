'use client';

import React, { useState, useEffect } from 'react';
import { useAuth } from '@/context/auth-context';
import { db } from '@/lib/db';
import { ChannelConnection, Shop } from '@/types';
import {
  Settings,
  Send,
  CreditCard,
  CheckCircle2,
  Save,
  Link2,
  Sparkles,
} from 'lucide-react';
import { FacebookIcon, TikTokIcon } from '@/components/icons';
import { UsageMeter } from '@/components/usage-meter';
import { DeliveryFees } from '@/components/delivery-fees';
import ChannelConnections from '@/components/channel-connections';
import { TeamInvites } from '@/components/team-invites';
import Link from 'next/link';

export default function SettingsPage() {
  const { currentShop, updateCurrentShop, isDemo } = useAuth();
  const [shop, setShop] = useState<Shop>(currentShop);
  const [channels, setChannels] = useState<ChannelConnection[]>([]);
  const [savedSuccess, setSavedSuccess] = useState(false);
  // Real AI usage counts in real mode; labelled demo counts otherwise.
  const [aiUsage, setAiUsage] = useState<{ used: number; total: number; demo: boolean }>(
    { used: 0, total: 500, demo: true });

  useEffect(() => {
    setShop(currentShop);
    async function loadChannels() {
      const chs = await db.getChannels(currentShop.id);
      setChannels(chs);
    }
    loadChannels();
    if (isDemo || !currentShop?.id) {
      setAiUsage({ used: 0, total: 500, demo: true });
      return;
    }
    let cancelled = false;
    fetch(`/api/billing?shopId=${encodeURIComponent(currentShop.id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !json?.aiUsage) return;
        setAiUsage({ used: json.aiUsage.usedThisMonth,
          total: json.aiUsage.allowanceTotal, demo: false });
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [currentShop, isDemo]);


  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await updateCurrentShop({
      name: shop.name,
      ownerEmail: shop.ownerEmail,
      kpayNumber: shop.kpayNumber,
      kpayName: shop.kpayName,
      waveNumber: shop.waveNumber,
      waveName: shop.waveName,
      telegramChatId: shop.telegramChatId,
      telegramBotToken: shop.telegramBotToken,
    });
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 3000);
  };

  const toggleChannel = (channelId: string) => {
    setChannels((prev) =>
      prev.map((c) => (c.id === channelId ? { ...c, isActive: !c.isActive } : c))
    );
  };

  return (
    <div className="flex-1 bg-slate-50 p-4 sm:p-6 lg:p-8 overflow-y-auto">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Header */}
        <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-200 flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900 flex items-center space-x-2">
              <Settings className="w-6 h-6 text-amber-600" />
              <span className="burmese-heading">ဆက်တင်များ (Channels, AI & Payment Settings)</span>
            </h1>
            <p className="text-xs text-slate-500 mt-1 burmese-text">
              Facebook Pages, TikTok Shop, Telegram Alerts နှင့် KPay / WavePay ငွေလွှဲအကောင့်များ ပြင်ဆင်ရန်
            </p>
          </div>

          {savedSuccess && (
            <div className="flex items-center space-x-1.5 px-3 py-1.5 badge-jade text-xs font-bold rounded-xl animate-fade-in">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span className="burmese-text">သိမ်းဆည်းပြီးပါပြီ! (Saved)</span>
            </div>
          )}
        </div>

        <UsageMeter used={aiUsage.used} total={aiUsage.total} demo={aiUsage.demo} />
        <div className="flex flex-wrap gap-2 text-xs font-semibold">
          <Link href="/billing" className="min-h-11 inline-flex items-center rounded-lg bg-slate-900 px-4 text-white">Billing</Link>
          <Link href="/analytics" className="min-h-11 inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 text-slate-800">Analytics</Link>
        </div>
        <ChannelConnections shopId={currentShop.id} />
        <TeamInvites />
        <DeliveryFees shopId={currentShop.id} />
        <form onSubmit={handleSaveSettings} className="space-y-6 text-xs">
          {/* 1. Connected Channels (Facebook & TikTok) */}
          <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-200 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
              <Link2 className="w-4 h-4 text-amber-600" />
              <span className="burmese-heading">ချိတ်ဆက်ထားသော ချန်နယ်များ (Connected Channels)</span>
            </h2>


            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              {/* Facebook Card */}
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 flex items-start justify-between">
                <div className="flex items-start space-x-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
                    <FacebookIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-bold text-slate-900 text-sm">Facebook Page Messenger</h3>
                    <p className="text-slate-500 font-mono text-[11px] mt-0.5">
                      Page ID: 109283746501928
                    </p>
                    <span className="inline-flex items-center mt-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800">
                      Webhook Connected & Active
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => toggleChannel('ch-fb-01')}
                  className={`px-3 py-1 rounded-lg font-semibold text-[11px] transition-colors ${
                    channels.find((c) => c.id === 'ch-fb-01')?.isActive
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {channels.find((c) => c.id === 'ch-fb-01')?.isActive ? 'Enabled' : 'Disabled'}
                </button>
              </div>

              {/* TikTok Card */}
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 flex items-start justify-between">
                <div className="flex items-start space-x-3">
                  <div className="w-10 h-10 rounded-xl bg-black text-white flex items-center justify-center shrink-0">
                    <TikTokIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-bold text-slate-900 text-sm">TikTok Shop & Direct Messages</h3>
                    <p className="text-slate-500 font-mono text-[11px] mt-0.5">
                      Account: @aungthukha_trend
                    </p>
                    <span className="inline-flex items-center mt-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800">
                      Webhook Connected & Active
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => toggleChannel('ch-tt-01')}
                  className={`px-3 py-1 rounded-lg font-semibold text-[11px] transition-colors ${
                    channels.find((c) => c.id === 'ch-tt-01')?.isActive
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {channels.find((c) => c.id === 'ch-tt-01')?.isActive ? 'Enabled' : 'Disabled'}
                </button>
              </div>
            </div>
          </div>

          {/* 2. Myanmar Payments & Bank Account Details */}
          <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-200 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
              <CreditCard className="w-4 h-4 text-amber-600" />
              <span>Myanmar Payment Details (KPay / WavePay)</span>
            </h2>
            <p className="text-slate-500 text-[11px]">
              The AI Agent automatically provides these exact payment details to customers when they confirm an order.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div className="space-y-3">
                <h4 className="font-bold text-slate-800">KBZPay (KPay) Details</h4>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">KPay Phone Number</label>
                  <input
                    type="text"
                    value={shop.kpayNumber || ''}
                    onChange={(e) => setShop({ ...shop, kpayNumber: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">KPay Account Name</label>
                  <input
                    type="text"
                    value={shop.kpayName || ''}
                    onChange={(e) => setShop({ ...shop, kpayName: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-3">
                <h4 className="font-bold text-slate-800">WavePay Details</h4>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">WavePay Phone Number</label>
                  <input
                    type="text"
                    value={shop.waveNumber || ''}
                    onChange={(e) => setShop({ ...shop, waveNumber: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">WavePay Account Name</label>
                  <input
                    type="text"
                    value={shop.waveName || ''}
                    onChange={(e) => setShop({ ...shop, waveName: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* 3. Telegram Instant Order Alerts */}
          <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-200 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
              <Send className="w-4 h-4 text-amber-600" />
              <span>Free Telegram Bot Order Alerts</span>
            </h2>
            <p className="text-slate-500 text-[11px]">
              Receive instant push alerts with customer address and KPay slips directly on your smartphone via Telegram.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Telegram Bot Token</label>
                <input
                  type="text"
                  value={shop.telegramBotToken || ''}
                  onChange={(e) => setShop({ ...shop, telegramBotToken: e.target.value })}
                  placeholder="e.g. 789123456:AAFd9s8a7df98asd7f"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono text-[11px]"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Telegram Chat ID / Group</label>
                <input
                  type="text"
                  value={shop.telegramChatId || ''}
                  onChange={(e) => setShop({ ...shop, telegramChatId: e.target.value })}
                  placeholder="e.g. @aungthukha_orders_bot or -100123456"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono text-[11px]"
                />
              </div>
            </div>
          </div>

          {/* 4. AI provider (server env, never keys in the browser) */}
          <div className="bg-white p-4 sm:p-4 sm:p-6 rounded-xl border border-slate-200 space-y-3">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-600" />
              <span>AI replies</span>
            </h2>
            <p className="text-slate-600 text-sm leading-relaxed">
              Common questions (greetings, prices, delivery fees) are answered by
              zero-cost templates first. Other messages use the AI provider set on
              the server with <code className="font-mono text-xs bg-slate-100 px-1 py-0.5 rounded">AI_PROVIDER</code>
              {' '}(qwen, gemini or openai) — API keys stay on the server and are
              never entered here. Every AI reply is metered, and each shop has a
              daily AI cap so usage is never unlimited. See docs/AI_PROVIDERS.md.
            </p>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              className="min-h-11 px-5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-semibold flex items-center gap-2"
            >
              <Save className="w-4 h-4" />
              <span className="burmese-heading">ဆက်တင်များ သိမ်းဆည်းမည် (Save Settings)</span>
            </button>
          </div>

        </form>
      </div>
    </div>
  );
}
