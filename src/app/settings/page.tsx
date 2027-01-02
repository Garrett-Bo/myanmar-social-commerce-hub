'use client';

import React, { useState, useEffect } from 'react';
import { useAuth } from '@/context/auth-context';
import { Shop } from '@/types';
import {
  Settings,
  Send,
  CreditCard,
  CheckCircle2,
  Save,
  Sparkles,
} from 'lucide-react';
import { UsageMeter } from '@/components/usage-meter';
import { DeliveryFees } from '@/components/delivery-fees';
import ChannelConnections from '@/components/channel-connections';
import { TeamInvites } from '@/components/team-invites';
import { OnboardingChecklist } from '@/components/onboarding-checklist';
import Link from 'next/link';

export default function SettingsPage() {
  const { currentShop, updateCurrentShop, isDemo } = useAuth();
  const [shop, setShop] = useState<Shop>(currentShop);
  const [savedSuccess, setSavedSuccess] = useState(false);
  // Real AI usage counts in real mode; labelled demo counts otherwise.
  const [aiUsage, setAiUsage] = useState<{ used: number; total: number; demo: boolean }>(
    { used: 0, total: 500, demo: true });

  useEffect(() => {
    setShop(currentShop);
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
      openingHoursText: shop.openingHoursText,
      telegramChatId: shop.telegramChatId,
      telegramBotToken: shop.telegramBotToken,
    });
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 3000);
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

        {!isDemo && currentShop?.id && <OnboardingChecklist shopId={currentShop.id} />}
        <UsageMeter used={aiUsage.used} total={aiUsage.total} demo={aiUsage.demo} />
        <div className="flex flex-wrap gap-2 text-xs font-semibold">
          <Link href="/billing" className="min-h-11 inline-flex items-center rounded-lg bg-slate-900 px-4 text-white">Billing</Link>
          <Link href="/analytics" className="min-h-11 inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 text-slate-800">Analytics</Link>
        </div>
        <ChannelConnections shopId={currentShop.id} />
        <TeamInvites />
        <DeliveryFees shopId={currentShop.id} />
        <form onSubmit={handleSaveSettings} className="space-y-6 text-xs">
          {/* Myanmar Payments & Bank Account Details */}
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

          {/* Opening hours (topic 40): answered by zero-cost rule replies */}
          <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-200 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
              <Sparkles className="w-4 h-4 text-amber-600" />
              <span>Opening hours (ဆိုင်ဖွင့်ချိန်)</span>
            </h2>
            <p className="text-slate-500 text-[11px]">
              Written in Burmese exactly as customers should see it, e.g.
              "နေ့တိုင်း မနက် ၉ နာရီ – ည ၉ နာရီ". When a customer asks about
              opening hours, the assistant replies with this text at zero AI
              cost. Leave blank and the assistant will not invent hours.
            </p>
            <input
              type="text"
              maxLength={200}
              value={shop.openingHoursText || ''}
              onChange={(e) => setShop({ ...shop, openingHoursText: e.target.value })}
              placeholder="နေ့တိုင်း မနက် ၉ နာရီ – ည ၉ နာရီ"
              className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
            />
          </div>

          {/* Legacy Telegram order alerts (not a channel connection) */}
          <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-200 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
              <Send className="w-4 h-4 text-amber-600" />
              <span>Telegram order alerts (legacy)</span>
            </h2>
            <p className="text-slate-500 text-[11px]">
              Legacy fields only: saving a bot token and chat ID here does not connect Telegram
              as a customer channel and does not show a connected status. Connect Telegram for
              customer replies in Channel connections above. Order alerts from these fields are
              not guaranteed — check Orders in this app.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Telegram Bot Token</label>
                <input
                  type="password"
                  autoComplete="off"
                  value={shop.telegramBotToken || ''}
                  onChange={(e) => setShop({ ...shop, telegramBotToken: e.target.value })}
                  placeholder="Bot token from BotFather"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono text-[11px]"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Telegram Chat ID / Group</label>
                <input
                  type="text"
                  value={shop.telegramChatId || ''}
                  onChange={(e) => setShop({ ...shop, telegramChatId: e.target.value })}
                  placeholder="Chat ID or @channel"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono text-[11px]"
                />
              </div>
            </div>
          </div>

          {/* AI provider (server env, never keys in the browser) */}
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
