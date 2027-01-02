'use client';
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useAuth } from '@/context/auth-context';
import { db } from '@/lib/db';
import { getEphemeralConversations, getEphemeralMessages } from '@/lib/store';
import { apiJson, apiPost } from '@/lib/client-api';
import { SlipPanel } from '@/components/slip-panel';
import { CustomerContext } from '@/components/customer-context';
import { Conversation, Message, Product } from '@/types';
import { processCustomerMessage } from '@/lib/gemini-agent';
import { normalizeBurmese, toBurmeseNumerals } from '@/lib/burmese-converter';
import {
  Bot,
  User,
  Send,
  Sparkles,
  ShoppingBag,
  Clock,
  MapPin,
  CheckCircle2,
  AlertCircle,
  MessageSquare,
  Play,
  Receipt,
  ArrowLeft,
  Info,
} from 'lucide-react';
import { FacebookIcon, TikTokIcon } from '@/components/icons';

const BURMESE_QUICK_REPLIES = [
  { label: 'ဆီရမ် ဈေးဘယ်လောက်လဲ', query: 'Serum ဈေးဘယ်လောက်လဲရှင့်? instock ရှိလား?' },
  { label: 'စမ်းချောင်း ပို့ခ ဘယ်လောက်လဲ', query: 'စမ်းချောင်းမြို့နယ် ပို့ခ ဘယ်လောက်ကျမလဲ?' },
  { label: 'KPay နဲ့ ရှင်းမယ်', query: 'Lip tint ၁ ဘူး KPay နဲ့ ဝယ်ပါမယ်' },
  { label: 'COD ရလား', query: 'ပစ္စည်းရောက်မှ ငွေချေ (COD) ရလားခင်ဗျာ?' },
  { label: 'မန္တလေး ကားဂိတ်ပို့', query: 'မန္တလေး ကားဂိတ်ကနေ ပို့ပေးလို့ရမလား?' },
];

const SIMULATOR_PERSONAS = [
  {
    name: 'Ma Thiri San',
    nameMm: 'မသီရိစံ',
    township: 'Sanchaung',
    channel: 'facebook' as const,
    presetQuery: 'Serum နဲ့ lip tint စမ်းချောင်းကို ပို့ခဘယ်လောက်ကျမလဲ? KPay နဲ့ ဝယ်ချင်လို့ပါ',
    badge: 'Yangon COD',
  },
  {
    name: 'Ko Min Min',
    nameMm: 'ကိုမင်းမင်း',
    township: 'Chanayethazan',
    channel: 'tiktok' as const,
    presetQuery: 'ေလာင္ဂ်ီ ၂ ထည္ မႏၲေလး ခ်မ္းေအးသာစံကို ပို႔ေပးပါ KPay နဲ႔ခ်င္ပါတယ္',
    badge: 'Mandalay Zawgyi',
  },
  {
    name: 'Ma Nan Hsai',
    nameMm: 'မနန်းဆိုင်',
    township: 'Taunggyi',
    channel: 'tiktok' as const,
    presetQuery: 'Vintage bag တောင်ကြီးကို ကားဂိတ်ကနေ ပို့ပေးလို့ရမလား? KPay နဲ့ ရှင်းပါမယ်',
    badge: 'Highway Bus Gate',
  },
];

function BurmeseVoucherPreview({ content }: { content: string }) {
  const hasVoucher = content.includes('ဘောက်ချာ') || (content.includes('အော်ဒါ') && content.includes('MMK'));
  if (!hasVoucher) return null;

  return (
    <div className="mt-3 p-3.5 rounded-lg receipt-paper text-xs text-slate-800">
      <div className="flex items-center justify-between border-b border-dashed border-slate-300 pb-2 mb-2">
        <div className="flex items-center space-x-1.5">
          <Receipt className="w-4 h-4 text-amber-600" />
          <span className="font-bold text-amber-950 burmese-heading tracking-tight">
            တရားဝင် အော်ဒါဘောက်ချာ (Order Voucher)
          </span>
        </div>
        <span className="badge-jade px-2 py-0.5 rounded-full text-[10px] font-bold">
          Verified
        </span>
      </div>
      <div className="text-[11px] text-slate-700 burmese-text whitespace-pre-wrap leading-relaxed">
        {content}
      </div>
      <div className="mt-2.5 pt-2 border-t border-dashed border-slate-300 flex items-center justify-between text-[10px] text-slate-500 font-medium">
        <span>Myanmar Social Commerce</span>
        <span className="font-bold text-amber-800">ShweShop AI</span>
      </div>
    </div>
  );
}

export default function UnifiedInboxPage() {

  const { currentShop, isDemo } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedConvId, setSelectedConvId] = useState<string>('');
  const [messages, setMessages] = useState<Record<string, Message[]>>({});
  const [products, setProducts] = useState<Product[]>([]);
  const [inputText, setInputText] = useState('');
  const [filterPlatform, setFilterPlatform] = useState<'all' | 'facebook' | 'tiktok' | 'telegram' | 'viber'>('all');
  const [search, setSearch] = useState('');
  const [triage, setTriage] = useState<'all' | 'unread' | 'needsHuman'>('all');
  const [quickReplies, setQuickReplies] = useState<{ id: string; title: string; body: string }[]>([]);
  const [newQuickTitle, setNewQuickTitle] = useState('');
  const [members, setMembers] = useState<{ user_id: string; email: string; role: string }[]>([]);
  const [convHasMore, setConvHasMore] = useState(false);
  const [msgHasMore, setMsgHasMore] = useState(false);
  const [msgOffset, setMsgOffset] = useState(0);
  const [isAiProcessing, setIsAiProcessing] = useState(false);
  const [inboxError, setInboxError] = useState('');
  const [inboxLoading, setInboxLoading] = useState(false);
  const [showSlipPanel, setShowSlipPanel] = useState(false);
  // Mobile: one pane at a time (list -> chat -> details, with back
  // buttons). Desktop (lg:) always shows all three panes.
  const [mobilePane, setMobilePane] = useState<'list' | 'chat' | 'panel'>('list');

  // Load tenant-scoped data when currentShop changes
  useEffect(() => {
    async function loadTenantData() {
      if (isDemo) {
        setProducts(await db.getProducts(currentShop.id));
      } else if (currentShop.id) {
        const { products: prods } = await apiJson<{ products: Product[] }>(
          `/api/products?shopId=${encodeURIComponent(currentShop.id)}`).catch(() => ({ products: [] as Product[] }));
        setProducts(prods);
      }

      // Real mode reads conversations via /api/conversations; demo uses simulator.
      let convs: Conversation[] = [];
      if (!isDemo && currentShop.id) {
        setInboxLoading(true); setInboxError('');
        try {
          const data = await apiJson<{ conversations: Conversation[]; hasMore?: boolean }>(
            `/api/conversations?shopId=${encodeURIComponent(currentShop.id)}&limit=50`);
          convs = data.conversations;
          setConvHasMore(Boolean(data.hasMore));
          apiJson<{ quickReplies: { id: string; title: string; body: string }[] }>(
            `/api/conversations?shopId=${encodeURIComponent(currentShop.id)}&quickReplies=1`)
            .then((d) => setQuickReplies(d.quickReplies ?? [])).catch(() => undefined);
          apiJson<{ members: { user_id: string; email: string; role: string }[] }>(
            `/api/invitations?shopId=${encodeURIComponent(currentShop.id)}`)
            .then((d) => setMembers(d.members ?? [])).catch(() => undefined);
        }
        catch (e: any) { setInboxError(e?.message || 'Failed to load inbox'); }
        finally { setInboxLoading(false); }
      } else {
        convs = getEphemeralConversations(currentShop.id);
      }
      setConversations(convs);

      if (convs.length > 0) {
        setSelectedConvId(convs[0].id);
        const msgs = !isDemo
          ? (await apiJson<{ messages: Message[] }>(`/api/conversations?conversationId=${encodeURIComponent(convs[0].id)}`).catch(() => ({ messages: [] as Message[] }))).messages
          : getEphemeralMessages(convs[0].id);
        setMessages({ [convs[0].id]: msgs });
      } else {
        setSelectedConvId('');
        setMessages({});
      }
    }
    loadTenantData();
  }, [currentShop.id, isDemo]);

  // Load messages when conversation selection changes
  useEffect(() => {
    if (!selectedConvId) return;
    if (!isDemo) {
      apiJson<{ messages: Message[]; hasMore?: boolean }>(`/api/conversations?conversationId=${encodeURIComponent(selectedConvId)}&limit=50`)
        .then(({ messages: msgs, hasMore }) => {
          setMessages((prev) => ({ ...prev, [selectedConvId]: msgs }));
          setMsgHasMore(Boolean(hasMore)); setMsgOffset(50);
        })
        .catch((e) => setInboxError(e?.message || 'Failed to load messages'));
      return;
    }
    setMessages((prev) => {
      if (prev[selectedConvId]) return prev;
      const msgs = getEphemeralMessages(selectedConvId);
      return { ...prev, [selectedConvId]: msgs };
    });
  }, [selectedConvId, isDemo]);

  // Live polling (21): refresh list + open thread every 15s in real mode.
  useEffect(() => {
    if (isDemo || !currentShop.id) return;
    const timer = setInterval(async () => {
      try {
        const data = await apiJson<{ conversations: Conversation[]; hasMore?: boolean }>(
          `/api/conversations?shopId=${encodeURIComponent(currentShop.id)}&limit=50`);
        setConversations((prev) => {
          const extra = prev.filter((c) => !data.conversations.some((n) => n.id === c.id));
          return [...data.conversations, ...extra];
        });
        setConvHasMore(Boolean(data.hasMore));
        if (selectedConvId) {
          const { messages: msgs } = await apiJson<{ messages: Message[] }>(
            `/api/conversations?conversationId=${encodeURIComponent(selectedConvId)}&limit=50`);
          setMessages((prev) => ({ ...prev, [selectedConvId]: msgs }));
        }
      } catch { /* keep last good state; next poll retries */ }
    }, 15_000);
    return () => clearInterval(timer);
  }, [isDemo, currentShop.id, selectedConvId]);

  async function loadMoreConversations() {
    if (isDemo || !currentShop.id) return;
    const data = await apiJson<{ conversations: Conversation[]; hasMore?: boolean }>(
      `/api/conversations?shopId=${encodeURIComponent(currentShop.id)}&limit=50&offset=${conversations.length}`);
    setConversations((prev) => [...prev,
      ...data.conversations.filter((c) => !prev.some((p) => p.id === c.id))]);
    setConvHasMore(Boolean(data.hasMore));
  }

  async function loadOlderMessages() {
    if (isDemo || !selectedConvId) return;
    const data = await apiJson<{ messages: Message[]; hasMore?: boolean }>(
      `/api/conversations?conversationId=${encodeURIComponent(selectedConvId)}&limit=50&offset=${msgOffset}`);
    setMessages((prev) => ({
      ...prev,
      [selectedConvId]: [...data.messages, ...(prev[selectedConvId] ?? [])],
    }));
    setMsgHasMore(Boolean(data.hasMore));
    setMsgOffset((o) => o + 50);
  }

  function selectConversation(conv: Conversation) {
    setSelectedConvId(conv.id);
    setMobilePane('chat');
    if (!isDemo && conv.unreadCount > 0) {
      setConversations((prev) => prev.map((c) =>
        c.id === conv.id ? { ...c, unreadCount: 0 } : c));
      apiPost('/api/conversations', { action: 'read', conversationId: conv.id })
        .catch(() => undefined);
    }
  }

  async function assignConversation(convId: string, assigneeUserId: string) {
    const value = assigneeUserId || null;
    setConversations((prev) => prev.map((c) => c.id === convId
      ? { ...c, assignedTo: value ?? undefined,
          assignedToEmail: members.find((m) => m.user_id === value)?.email }
      : c));
    try {
      await apiPost('/api/conversations',
        { action: 'assign', conversationId: convId, assigneeUserId: value });
    } catch (e: any) { setInboxError(e?.message || 'Failed to assign'); }
  }

  async function toggleNeedsHuman(conv: Conversation) {
    const next = !conv.needsHuman;
    setConversations((prev) => prev.map((c) =>
      c.id === conv.id ? { ...c, needsHuman: next } : c));
    try {
      await apiPost('/api/conversations',
        { action: 'needsHuman', conversationId: conv.id, needsHuman: next });
    } catch (e: any) { setInboxError(e?.message || 'Failed to update flag'); }
  }

  // Simulator State
  const [simChannel, setSimChannel] = useState<'facebook' | 'tiktok'>('facebook');
  const [simCustomerName, setSimCustomerName] = useState('Ma Thiri San');
  const [simMessage, setSimMessage] = useState('Serum နဲ့ lip tint စမ်းချောင်းကို ပို့ခဘယ်လောက်ကျမလဲ? KPay နဲ့ ဝယ်ချင်လို့ပါ');

  const activeConversation = conversations.find((c) => c.id === selectedConvId) || conversations[0];
  const activeMessages = messages[activeConversation?.id] || [];

  // Filter conversations
  const filteredConversations = conversations.filter((c) => {
    if (filterPlatform !== 'all' && c.platform !== filterPlatform) return false;
    if (triage === 'unread' && !(c.unreadCount > 0)) return false;
    if (triage === 'needsHuman' && !(c.needsHuman || c.aiStatus !== 'auto')) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = [c.customerName, c.lastMessage, c.customerPhone ?? '',
        c.customerPlatformId, c.customerTownship ?? ''].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Human takeover toggle: pause/resume AI for this conversation.
  // Persisted to conversations.ai_paused/ai_status in real mode; the
  // webhook processor checks it and stores inbound without AI replying.
  const toggleAiStatus = async (convId: string) => {
    const conv = conversations.find((c) => c.id === convId);
    if (!conv) return;
    const paused = conv.aiStatus === 'auto';
    setConversations((prev) => prev.map((c) => c.id === convId
      ? { ...c, aiStatus: paused ? 'human_takeover' : 'auto', aiPaused: paused } : c));
    try { if (!isDemo) await apiPost('/api/conversations', { action: 'pause', conversationId: convId, paused }); }
    catch (e: any) {
      setInboxError(e?.message || 'Failed to update AI pause');
      setConversations((prev) => prev.map((c) => c.id === convId ? conv : c));
    }
  };

  // Human Staff Sends a Manual Message
  const handleSendManualMessage = () => {
    if (!inputText.trim()) return;

    const newMsg: Message = {
      id: `msg-${Date.now()}`,
      conversationId: activeConversation.id,
      senderType: 'human_agent',
      rawContent: inputText,
      normalizedContent: normalizeBurmese(inputText),
      createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages((prev) => ({
      ...prev,
      [activeConversation.id]: [...(prev[activeConversation.id] || []), newMsg],
    }));

    // Sending manually = human takeover: AI pauses for this conversation
    // until the seller explicitly resumes it.
    setConversations((prev) =>
      prev.map((c) => (c.id === activeConversation.id
        ? { ...c, lastMessage: inputText, lastMessageAt: 'Just now', aiStatus: 'human_takeover', aiPaused: true } : c))
    );
    if (!isDemo) {
      apiPost('/api/conversations', { action: 'reply', conversation: activeConversation, text: inputText })
        .catch((e: any) => setInboxError(e?.message || 'Reply saved locally only'));
    }

    setInputText('');
  };

  // Simulate Inbound Customer Message (from Facebook Messenger or TikTok)
  const handleSimulateInbound = async () => {
    // Demo only: a simulated thread must never appear in a real shop inbox.
    if (!isDemo || !simMessage.trim()) return;

    const convId = `conv-sim-${Date.now()}`;
    const newConv: Conversation = {
      id: convId,
      shopId: currentShop.id,
      platform: simChannel,
      customerPlatformId: `${simChannel}_usr_${Math.floor(Math.random() * 8999 + 1000)}`,
      customerName: simCustomerName,
      aiStatus: 'auto',
      lastMessage: simMessage,
      lastMessageAt: 'Just now',
      unreadCount: 1,
    };

    const customerMsg: Message = {
      id: `msg-${Date.now()}`,
      conversationId: convId,
      senderType: 'customer',
      rawContent: simMessage,
      normalizedContent: normalizeBurmese(simMessage),
      createdAt: 'Just now',
    };

    // Add to conversations and select
    setConversations((prev) => [newConv, ...prev]);
    setMessages((prev) => ({
      ...prev,
      [convId]: [customerMsg],
    }));
    setSelectedConvId(convId);
    setIsAiProcessing(true);

    // Run Burmese AI Agent
    setTimeout(async () => {
      const response = await processCustomerMessage(simMessage, {
        shop: currentShop,
        products,
        customerName: simCustomerName,
        conversationHistory: [{ role: 'user', content: simMessage }],
      });

      const aiMsg: Message = {
        id: `msg-ai-${Date.now()}`,
        conversationId: convId,
        senderType: 'ai',
        rawContent: response.replyTextMm,
        normalizedContent: response.replyTextMm,
        createdAt: 'Just now',
      };

      setMessages((prev) => ({
        ...prev,
        [convId]: [...(prev[convId] || []), aiMsg],
      }));

      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                customerTownship: response.detectedTownship || c.customerTownship,
                lastMessage: response.replyTextMm.slice(0, 60) + '...',
              }
            : c
        )
      );

      setIsAiProcessing(false);
    }, 900);
  };

  return (
    <div className="flex-1 flex flex-col lg:flex-row h-[calc(100dvh-3.5rem-3.5rem)] lg:h-[calc(100dvh-3.5rem)] overflow-hidden bg-slate-100">
      {/* 1. LEFT SIDEBAR: Conversations List & Filters */}
      <div className={`w-full lg:w-80 bg-white border-r border-slate-200 flex-col shrink-0 min-h-0 flex-1 lg:flex-none ${mobilePane === 'list' ? 'flex' : 'hidden'} lg:flex`}>
        {/* Filter Tabs */}
        <div className="p-3 border-b border-slate-200">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-bold text-slate-800 flex items-center">
              <MessageSquare className="w-4 h-4 mr-1.5 text-amber-600" />
              Inbox ({conversations.length}){inboxLoading ? ' …' : ''}{inboxError ? ` — ${inboxError}` : ''}{isDemo ? ' (demo)' : ''}
            </h2>
            <span className="text-xs px-2 py-0.5 bg-slate-100 text-slate-700 font-medium rounded-full">
              {isDemo ? 'Demo data' : 'Shop inbox'}
            </span>
          </div>
          <input value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, phone, message…"
            className="mb-2 w-full min-h-11 rounded-lg border border-slate-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
          <div className="flex flex-wrap gap-1 text-xs font-medium text-slate-600">
            {(['all', 'facebook', 'tiktok', 'telegram', 'viber'] as const).map((pf) => (
              <button key={pf} type="button" onClick={() => setFilterPlatform(pf)}
                className={`min-h-11 px-2.5 rounded-lg capitalize ${filterPlatform === pf
                  ? 'bg-slate-900 text-white font-semibold' : 'bg-slate-100 hover:text-slate-900'}`}>
                {pf === 'all' ? 'All channels' : pf}
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1 text-xs font-medium text-slate-600">
            {([['all', 'All'], ['unread', 'Unread'], ['needsHuman', 'Needs human']] as const).map(([key, label]) => (
              <button key={key} type="button" onClick={() => setTriage(key)}
                className={`min-h-11 px-2.5 rounded-lg ${triage === key
                  ? 'bg-amber-600 text-white font-semibold' : 'bg-slate-100 hover:text-slate-900'}`}>
                {label}
                {key === 'unread' && conversations.some((c) => c.unreadCount > 0)
                  ? ` (${conversations.reduce((a, c) => a + (c.unreadCount || 0), 0)})` : ''}
              </button>
            ))}
            {!isDemo && <span className="self-center text-[11px] text-slate-400">Auto-refresh 15s</span>}
          </div>
        </div>

        {/* Conversation Items */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {filteredConversations.map((conv) => {
            const isSelected = conv.id === selectedConvId;
            return (
              <div
                key={conv.id}
                onClick={() => selectConversation(conv)}
                className={`p-3.5 cursor-pointer transition-colors relative flex space-x-3 items-start ${
                  isSelected ? 'bg-amber-50/50 border-l-4 border-amber-600' : 'hover:bg-slate-50'
                }`}
              >
                {/* Avatar with Platform Badge */}
                <div className="relative shrink-0">
                  <div aria-hidden className="w-11 h-11 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-sm font-bold text-slate-600">
                    {(conv.customerName || '?').trim().charAt(0).toUpperCase()}
                  </div>
                  <div
                    className={`absolute -bottom-1 -right-1 p-0.5 rounded-full text-white ${
                      'bg-slate-900'
                    }`}
                  >
                    {conv.platform === 'facebook' ? (
                      <FacebookIcon className="w-3 h-3" />
                    ) : (
                      <TikTokIcon className="w-3 h-3" />
                    )}
                  </div>
                </div>

                {/* Content */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between mb-0.5">
                    <span className="font-bold text-sm text-slate-900 truncate burmese-heading">
                      {conv.customerName}
                    </span>
                    <span className="text-[11px] text-slate-400 shrink-0 flex items-center">
                      <Clock className="w-3 h-3 mr-0.5" />
                      {conv.lastMessageAt}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 truncate leading-relaxed burmese-text">
                    {conv.lastMessage}
                  </p>

                  <div className="flex items-center space-x-2 mt-2">
                    {conv.aiStatus === 'auto' ? (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold badge-jade">
                        <Bot className="w-2.5 h-2.5 mr-1 text-emerald-600" />
                        AI on
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold badge-shwe">
                        <User className="w-2.5 h-2.5 mr-1 text-amber-600" />
                        AI paused · you
                      </span>
                    )}

                    {conv.unreadCount > 0 && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-600 text-white">
                        {conv.unreadCount} unread
                      </span>
                    )}
                    {conv.needsHuman && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-50 text-red-700 border border-red-200">
                        Needs human
                      </span>
                    )}
                    {conv.assignedToEmail && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600">
                        {conv.assignedToEmail}
                      </span>
                    )}
                    {conv.customerTownship && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] badge-thanaka font-medium">
                        <MapPin className="w-2.5 h-2.5 mr-0.5 text-amber-700" />
                        {conv.customerTownship}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {filteredConversations.length === 0 && (
            <p className="p-4 text-sm text-slate-500">No conversations match.</p>
          )}
          {convHasMore && !isDemo && (
            <button type="button" onClick={() => void loadMoreConversations()}
              className="m-3 min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700">
              Load more conversations
            </button>
          )}
        </div>
      </div>

      {/* 2. CENTER: Live Conversation Chat Window */}
      <div className={`flex-1 flex-col bg-white border-r border-slate-200 overflow-hidden min-h-0 ${mobilePane === 'chat' ? 'flex' : 'hidden'} lg:flex`}>
        {activeConversation ? (
          <>
            {/* Chat Header */}
            <div className="p-3 sm:p-4 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50/50">
              <div className="flex items-center space-x-2 sm:space-x-3 min-w-0">
                <button type="button" onClick={() => setMobilePane('list')}
                  aria-label="Back to inbox list"
                  className="lg:hidden shrink-0 inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div aria-hidden className="w-10 h-10 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-sm font-bold text-slate-600 shrink-0">
                {(activeConversation?.customerName || '?').trim().charAt(0).toUpperCase()}
              </div>
                <div>
                  <div className="flex items-center space-x-2">
                    <h3 className="font-bold text-slate-900 text-base">
                      {activeConversation?.customerName}
                    </h3>
                    <span
                      className={`px-2 py-0.5 text-xs font-semibold rounded-full text-white flex items-center space-x-1 ${
                        'bg-slate-900'
                      }`}
                    >
                      {activeConversation?.platform === 'facebook' ? 'Facebook'
                        : activeConversation?.platform === 'tiktok' ? 'TikTok Shop'
                        : activeConversation?.platform}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 flex items-center space-x-2">
                    <span>ID: {activeConversation?.customerPlatformId}</span>
                    {activeConversation?.customerTownship && (
                      <>
                        <span>•</span>
                        <span className="text-amber-600 font-medium">
                          Township: {activeConversation.customerTownship}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              {!isDemo && (
                <div className="hidden md:flex items-center gap-2 shrink-0">
                  <select aria-label="Assign conversation"
                    value={activeConversation.assignedTo ?? ''}
                    onChange={(e) => void assignConversation(activeConversation.id, e.target.value)}
                    className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-xs font-medium text-slate-700">
                    <option value="">Unassigned</option>
                    {members.map((m) => (
                      <option key={m.user_id} value={m.user_id}>{m.email}</option>
                    ))}
                  </select>
                  <button type="button" onClick={() => void toggleNeedsHuman(activeConversation)}
                    aria-pressed={Boolean(activeConversation.needsHuman)}
                    className={`min-h-11 rounded-lg border px-2.5 text-xs font-semibold ${activeConversation.needsHuman
                      ? 'bg-red-50 border-red-300 text-red-700'
                      : 'border-slate-300 text-slate-700'}`}>
                    Needs human
                  </button>
                </div>
              )}
              {/* AI vs Human Toggle Switch */}
              <div className="flex items-center gap-2 shrink-0">
                <button type="button" onClick={() => setMobilePane('panel')}
                  aria-label="Open conversation details"
                  className="lg:hidden inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700">
                  <Info className="w-5 h-5" />
                </button>
                <button
                  onClick={() => toggleAiStatus(activeConversation.id)}
                  className={`flex items-center gap-1.5 min-h-11 px-3 rounded-lg text-xs font-semibold border ${
                    activeConversation?.aiStatus === 'auto'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-700 hover:bg-emerald-100'
                      : 'bg-amber-50 border-amber-300 text-amber-700 hover:bg-amber-100'
                  }`}
                >
                  {activeConversation?.aiStatus === 'auto' ? (
                    <>
                      <Bot className="w-4 h-4 text-emerald-600" />
                      <span>AI on — tap to take over</span>
                    </>
                  ) : (
                    <>
                      <User className="w-4 h-4 text-amber-600" />
                      <span>AI paused — tap to resume AI</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {(activeConversation.platform === 'tiktok' || activeConversation.platform === 'viber') && (
              <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-900">
                {activeConversation.platform === 'tiktok'
                  ? 'TikTok: sending replies needs an approved TikTok partner app. If a reply fails here, answer in TikTok Seller Center.'
                  : 'Viber: sending needs the registered bot and a subscribed customer. If a reply fails here, answer in the Viber app.'}
              </div>
            )}
            {/* Message Log */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-[#f8fafc]">
              {msgHasMore && !isDemo && (
                <div className="text-center">
                  <button type="button" onClick={() => void loadOlderMessages()}
                    className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700">
                    Load older messages
                  </button>
                </div>
              )}
              {activeMessages.map((msg) => {
                const isCustomer = msg.senderType === 'customer';
                const isAi = msg.senderType === 'ai';

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isCustomer ? 'items-start' : 'items-end'}`}
                  >
                    <div className="flex items-center space-x-1.5 mb-1 text-[11px] text-slate-400">
                      {isAi && <Sparkles className="w-3 h-3 text-amber-500" />}
                      <span className="font-medium">
                        {isCustomer
                          ? activeConversation?.customerName
                          : isAi
                          ? 'AI assistant'
                          : 'Staff Agent'}
                      </span>
                      <span>•</span>
                      <span>{msg.createdAt}</span>
                    </div>

                    <div
                      className={`max-w-xl rounded-2xl px-4 py-3 text-sm burmese-text leading-relaxed whitespace-pre-line shadow-xs transition-all ${
                        isCustomer
                          ? 'bg-white border border-slate-200 text-slate-900 rounded-tl-xs'
                          : isAi
                          ? 'bg-slate-900 text-white rounded-tr-xs'
                          : 'bg-slate-900 text-white rounded-tr-xs'
                      }`}
                    >
                      {msg.rawContent}

                      {/* Authentic Myanmar Order Voucher Card */}
                      {isAi && <BurmeseVoucherPreview content={msg.rawContent} />}
                    </div>
                  </div>
                );
              })}

              {isAiProcessing && (
                <div className="flex items-center space-x-2 text-xs text-amber-800 bg-amber-50/90 p-3 rounded-xl border border-amber-200 animate-pulse">
                  <Sparkles className="w-4 h-4 text-amber-600 animate-spin" />
                  <span className="burmese-text">AI မှ ပစ္စည်းလက်ကျန် စစ်ဆေးနေပြီး မြို့နယ်အလိုက် ပို့ခ တွက်ချက်နေပါသည်...</span>
                </div>
              )}
            </div>

            {activeConversation?.aiStatus !== 'auto' && (
              <div className="px-4 py-2.5 bg-amber-50 border-t border-amber-200 text-xs font-semibold text-amber-900 flex items-center justify-between gap-3">
                <span>AI is paused for this conversation. New customer messages are saved, AI will not reply.</span>
                <button type="button" onClick={() => toggleAiStatus(activeConversation.id)}
                  className="shrink-0 min-h-11 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold">
                  Resume AI
                </button>
              </div>
            )}
            {showSlipPanel && (
              <div className="p-4 border-t border-slate-200 bg-white max-h-[55vh] overflow-y-auto">
                <h4 className="text-sm font-bold text-slate-900 mb-2">Check KPay / WavePay slip</h4>
                <SlipPanel shopId={currentShop.id} conversationId={activeConversation?.id} />
              </div>
            )}

            {/* Quick replies (21): shop-shared seller replies in real mode,
                demo prompts in demo mode. */}
            <div className="px-3 py-2 bg-slate-50/90 border-t border-slate-200 flex items-center space-x-1.5 overflow-x-auto text-[11px]">
              <span className="text-slate-400 font-semibold shrink-0 text-[10px] uppercase tracking-wider flex items-center">
                <Sparkles className="w-3 h-3 mr-1 text-amber-500" />
                Quick replies:
              </span>
              {isDemo ? BURMESE_QUICK_REPLIES.map((qr, idx) => (
                <button key={idx} type="button"
                  onClick={() => { setInputText(qr.query); setSimMessage(qr.query); }}
                  className="px-2.5 py-1 rounded-full bg-white hover:bg-amber-50 text-slate-700 hover:text-amber-900 border border-slate-200 whitespace-nowrap burmese-text text-[11px]">
                  {qr.label}
                </button>
              )) : (
                <>
                  {quickReplies.map((qr) => (
                    <span key={qr.id} className="inline-flex shrink-0 items-center gap-1">
                      <button type="button" onClick={() => setInputText(qr.body)}
                        title={qr.body}
                        className="px-2.5 py-1 rounded-full bg-white hover:bg-amber-50 text-slate-700 border border-slate-200 whitespace-nowrap text-[11px]">
                        {qr.title}
                      </button>
                      <button type="button" aria-label={`Delete quick reply ${qr.title}`}
                        onClick={async () => {
                          await apiPost('/api/conversations', {
                            action: 'quickReplyDelete', shopId: currentShop.id,
                            quickReplyId: qr.id }).catch(() => undefined);
                          setQuickReplies((prev) => prev.filter((x) => x.id !== qr.id));
                        }}
                        className="text-slate-400 hover:text-red-600 text-xs">×</button>
                    </span>
                  ))}
                  <input value={newQuickTitle} onChange={(e) => setNewQuickTitle(e.target.value)}
                    placeholder="New quick reply title (uses typed message)"
                    className="min-h-11 w-52 shrink-0 rounded-lg border border-slate-300 px-2 text-xs" />
                  <button type="button"
                    disabled={!newQuickTitle.trim() || !inputText.trim()}
                    onClick={async () => {
                      try {
                        const { quickReply } = await apiPost<{ quickReply: { id: string; title: string; body: string } }>(
                          '/api/conversations', {
                            action: 'quickReplyCreate', shopId: currentShop.id,
                            title: newQuickTitle.trim(), body: inputText.trim() });
                        setQuickReplies((prev) => [...prev, quickReply]);
                        setNewQuickTitle('');
                      } catch (e: any) { setInboxError(e?.message || 'Could not save quick reply'); }
                    }}
                    className="min-h-11 shrink-0 rounded-lg border border-slate-300 px-2.5 text-xs font-semibold text-slate-700 disabled:opacity-50">
                    Save typed as quick reply
                  </button>
                </>
              )}
            </div>

            {/* Chat Input Bar */}
            <div className="p-3 border-t border-slate-200 bg-white">
              <div className="flex items-center space-x-2">
                <input
                  type="text"
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSendManualMessage()}
                  placeholder={
                    activeConversation?.aiStatus === 'auto'
                      ? 'Reply manually — sending pauses AI for this chat'
                      : 'Reply as staff (AI paused)'
                  }
                  className="flex-1 min-w-0 min-h-11 px-3 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 bg-white burmese-text"
                />
                <button type="button" onClick={() => setShowSlipPanel((v) => !v)}
                  aria-pressed={showSlipPanel}
                  className={`min-h-11 px-3 rounded-lg border text-sm font-semibold flex items-center gap-1.5 shrink-0 ${
                    showSlipPanel ? 'bg-amber-50 border-amber-300 text-amber-800' : 'border-slate-300 text-slate-700'}`}>
                  <Receipt className="w-4 h-4" /><span className="hidden sm:inline">Slip</span>
                </button>
                <button
                  onClick={handleSendManualMessage}
                  className="px-4 py-2.5 min-h-11 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-sm font-semibold flex items-center gap-1.5 px-4"
                >
                  <Send className="w-4 h-4" />
                  <span>Send</span>
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-slate-50/50">
            <div className="w-16 h-16 rounded-2xl bg-slate-100 text-slate-600 flex items-center justify-center mb-4">
              <MessageSquare className="w-8 h-8" />
            </div>
            <button type="button" onClick={() => setMobilePane('list')}
              className="lg:hidden mb-4 inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700">
              <ArrowLeft className="w-4 h-4" /> Back to inbox
            </button>
            <h3 className="font-bold text-slate-900 text-base mb-1">No Active Conversations</h3>
            <p className="text-xs text-slate-500 max-w-sm mb-4">
              {isDemo
                ? 'Demo mode: use the demo simulator on the right to test Burmese AI replies with sample customers.'
                : 'This shop has no customer threads yet. Connect a channel in Settings, then real customer messages will appear here.'}
            </p>
          </div>
        )}
      </div>

      {/* 3. RIGHT SIDEBAR: demo simulator (demo only) & catalog stock */}
      <div className={`w-full lg:w-96 bg-white border-l border-slate-200 flex-col shrink-0 overflow-y-auto min-h-0 flex-1 lg:flex-none ${mobilePane === 'panel' ? 'flex' : 'hidden'} lg:flex`}>
        <div className="lg:hidden flex items-center gap-2 border-b border-slate-200 p-3">
          <button type="button" onClick={() => setMobilePane('chat')}
            aria-label="Back to conversation"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <span className="text-sm font-bold text-slate-800">Details</span>
        </div>
        {isDemo ? (
        <div className="p-4 border-b border-slate-200 bg-slate-900 text-white">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-bold flex items-center space-x-1.5">
              <Play className="w-4 h-4 text-emerald-400" />
              <span>Demo simulator</span>
            </h3>
            <span className="text-[10px] px-2 py-0.5 bg-amber-600 rounded-full font-semibold text-white">
              Demo only
            </span>
          </div>
          <p className="text-xs text-slate-300 mb-3">
            Demo mode only — these are sample customers, not real messages. Nothing here is
            sent to Facebook or TikTok.
          </p>

          <div className="space-y-2.5 text-xs">
            {/* Persona Scenarios Quick Buttons */}
            <div>
              <label className="block text-[11px] text-slate-300 font-semibold mb-1 flex items-center justify-between">
                <span>Select Customer Persona:</span>
                <span className="text-[10px] text-amber-300">1-Click Auto Fill</span>
              </label>
              <div className="grid grid-cols-1 gap-1">
                {SIMULATOR_PERSONAS.map((p, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setSimCustomerName(p.name);
                      setSimChannel(p.channel);
                      setSimMessage(p.presetQuery);
                    }}
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 hover:border-amber-400/50 flex items-center justify-between text-[11px] transition-all text-left"
                  >
                    <div className="flex items-center space-x-1.5 truncate">
                      <span className="font-semibold text-white">{p.name}</span>
                      <span className="text-slate-400 text-[10px] burmese-text">({p.nameMm})</span>
                    </div>
                    <span className="badge-shwe px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0">
                      {p.badge}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Channel Pick */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSimChannel('facebook')}
                className={`py-1.5 px-2 rounded-lg flex items-center justify-center space-x-1 border transition-all ${
                  simChannel === 'facebook'
                    ? 'bg-blue-600 border-blue-500 text-white font-semibold shadow-xs'
                    : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                }`}
              >
                <FacebookIcon className="w-3.5 h-3.5 mr-1" />
                <span>Facebook Msg</span>
              </button>
              <button
                type="button"
                onClick={() => setSimChannel('tiktok')}
                className={`py-1.5 px-2 rounded-lg flex items-center justify-center space-x-1 border transition-all ${
                  simChannel === 'tiktok'
                    ? 'bg-slate-900 border-pink-500 text-pink-400 font-semibold shadow-xs'
                    : 'bg-white/5 border-white/10 text-slate-300 hover:bg-white/10'
                }`}
              >
                <TikTokIcon className="w-3.5 h-3.5 mr-1" />
                <span>TikTok Shop</span>
              </button>
            </div>

            {/* Customer Name */}
            <div>
              <label className="block text-[11px] text-slate-300 mb-1">Customer Name:</label>
              <input
                type="text"
                value={simCustomerName}
                onChange={(e) => setSimCustomerName(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/10 border border-white/20 text-white text-xs focus:outline-none focus:ring-1 focus:ring-amber-400 font-medium"
              />
            </div>

            {/* Sample Message presets */}
            <div>
              <label className="block text-[11px] text-slate-300 mb-1">Burmese Query / Order:</label>
              <textarea
                rows={2}
                value={simMessage}
                onChange={(e) => setSimMessage(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/10 border border-white/20 text-white text-xs focus:outline-none focus:ring-1 focus:ring-amber-400 burmese-text"
              />
            </div>

            <button
              type="button"
              onClick={handleSimulateInbound}
              className="w-full min-h-11 bg-amber-600 hover:bg-amber-700 text-white font-semibold rounded-lg text-sm flex items-center justify-center gap-1.5"
            >
              <Sparkles className="w-4 h-4 text-amber-200" />
              <span>Send Simulated Customer Message</span>
            </button>
          </div>
        </div>

        ) : (
          <div className="p-4 border-b border-slate-200 bg-white">
            <h3 className="text-sm font-bold text-slate-900">Real customer messages</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              This is your real shop inbox. There is no simulator here, so test
              messages can never be mistaken for customers. Messages arrive from
              the channels you connect; check connection status in Settings.
            </p>
            <Link
              href="/settings"
              className="mt-3 inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              Channel connections in Settings
            </Link>
          </div>
        )}

        {!isDemo && activeConversation && (
          <div className="border-b border-slate-200">
            <CustomerContext conversationId={activeConversation.id} />
          </div>
        )}

        {/* Catalog stock quick view */}
        <div className="p-4 flex-1">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-xs font-bold text-slate-800 flex items-center uppercase tracking-wider">
              <ShoppingBag className="w-3.5 h-3.5 mr-1 text-amber-600" />
              {isDemo ? 'Demo stock' : 'Catalog stock'} ({products.length})
            </h4>
            <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-slate-100 text-slate-600">
              {isDemo ? 'Demo data' : 'From your catalog'}
            </span>
          </div>

          <div className="space-y-2.5">
            {products.length === 0 && (
              <p className="text-xs text-slate-500">
                {isDemo ? 'No demo products.' : 'No products yet. Add products in the Catalog so prices and stock can be quoted to customers.'}
              </p>
            )}
            {products.map((prod) => (
              <div
                key={prod.id}
                onClick={isDemo ? () => {
                  setSimMessage(`${prod.nameMm} ဈေးဘယ်လောက်လဲရှင့်? instock ရှိလား?`);
                } : undefined}
                className={`flex items-center space-x-3 p-2.5 rounded-xl border border-slate-200 text-xs group ${isDemo ? 'hover:border-amber-300 hover:bg-amber-50/30 cursor-pointer' : ''}`}
                title={isDemo ? 'Click to test a demo inquiry for this item' : undefined}
              >
                <img
                  src={prod.imageUrl}
                  alt={prod.nameMm}
                  className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0 group-hover:scale-105 transition-transform"
                />
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-slate-900 truncate burmese-heading">{prod.nameMm}</p>
                  <div className="flex items-baseline space-x-1.5 mt-0.5">
                    <span className="text-xs text-amber-800 font-extrabold">
                      {prod.priceMmk.toLocaleString()} MMK
                    </span>
                    <span className="text-[10px] text-slate-400 burmese-text">
                      ({toBurmeseNumerals(prod.priceMmk.toLocaleString())} ကျပ်)
                    </span>
                  </div>
                  <div className="flex items-center space-x-1.5 mt-1">
                    {prod.stockQuantity > 0 ? (
                      <span className="badge-jade text-[9px] px-1.5 py-0.2 rounded font-bold flex items-center">
                        <CheckCircle2 className="w-2.5 h-2.5 mr-0.5 text-emerald-600" />
                        {prod.stockQuantity} in stock
                      </span>
                    ) : (
                      <span className="text-[9px] px-1.5 py-0.2 rounded bg-rose-100 text-rose-700 font-bold flex items-center">
                        <AlertCircle className="w-2.5 h-2.5 mr-0.5 text-rose-500" />
                        Out of stock
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
