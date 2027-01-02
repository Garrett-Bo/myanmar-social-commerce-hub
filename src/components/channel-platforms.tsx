'use client';
/** Channel platform copy/types split out of channel-connections.tsx
 * (topic 36). Honest limit notes for TikTok/Viber live here. */
import {
} from 'lucide-react';

export type Platform = 'facebook' | 'tiktok' | 'telegram' | 'viber';

export interface Channel {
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

export interface PlatformInfo {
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

export const PLATFORM_INFO: PlatformInfo[] = [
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
      'TikTok does not allow sending replies with a pasted token — that needs an approved TikTok partner app, and the deployment owner must enable it. Until then, reply in TikTok Seller Center; ShweShop keeps the connection ready.',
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
      'Viber sending needs the registered bot plus subscribed customers, and the deployment owner must enable it. Until then, reply in the Viber app; ShweShop keeps the connection ready.',
  },
];

export const STATUS_STYLES: Record<string, string> = {
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  limited: 'bg-amber-50 text-amber-800 ring-amber-200',
  paused: 'bg-slate-100 text-slate-600 ring-slate-200',
  error: 'bg-red-50 text-red-700 ring-red-200',
  disconnected: 'bg-slate-100 text-slate-500 ring-slate-200',
};

export const STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  limited: 'Connected · limited',
  paused: 'Paused',
  error: 'Needs attention',
  disconnected: 'Not connected',
};

export interface FormState {
  accountName: string;
  pageId: string;
  accessToken: string;
}

export const EMPTY_FORM: FormState = { accountName: '', pageId: '', accessToken: '' };

export interface SetupChannel {
  platform: string; label: string; webhookUrl: string | null;
  verifyTokenEnv: string | null; verifyTokenConfigured: boolean;
  steps: string[]; warning: string | null;
}

