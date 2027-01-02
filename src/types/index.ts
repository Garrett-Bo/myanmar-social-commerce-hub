export type PlatformType = 'facebook' | 'tiktok' | 'manual';

export type AIStatus = 'auto' | 'paused' | 'human_takeover';

export type SenderType = 'customer' | 'ai' | 'human_agent';

export type PaymentMethod = 'kpay' | 'wavepay' | 'cod' | 'cbpay' | 'ayapay';

export type OrderStatus =
  | 'pending_slip' | 'pending_approval' | 'confirmed' | 'shipped'
  | 'delivered' | 'returned' | 'cancelled';

export type RefundStatus = 'none' | 'pending' | 'refunded' | 'rejected';

export type ConversationPlatform = 'facebook' | 'tiktok' | 'telegram' | 'viber' | 'manual';

export type SubscriptionPlan = 'starter' | 'pro' | 'business';
export type SubscriptionStatus = 'active' | 'past_due' | 'trial';

export interface ShopSubscription {
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  monthlyOrderLimit: number;
  currentMonthOrders: number;
  monthlyAiTokensUsed: number;
  monthlyAiTokenLimit: number;
  priceMmk: number;
  expiresAt: string;
}

export interface ProviderMetrics {
  totalShops: number;
  activeChannels: number;
  totalOrders: number;
  monthlyRecurringRevenueMmk: number;
  monthlyRecurringRevenueUsd: number;
  estimatedMonthlyCogsUsd: number;
  grossMarginPercent: number;
  starterCount: number;
  proCount: number;
  businessCount: number;
}

export interface Shop {
  id: string;
  name: string;
  ownerEmail: string;
  telegramChatId?: string;
  telegramBotToken?: string;
  googleSheetId?: string;
  kpayNumber?: string;
  kpayName?: string;
  waveNumber?: string;
  waveName?: string;
  /** Per-shop opening hours, Burmese display text (topic 40). */
  openingHoursText?: string;
  geminiApiKey?: string;
  subscription?: ShopSubscription;
  createdAt?: string;
  updatedAt?: string;
}

export interface ChannelConnection {
  id: string;
  shopId: string;
  platform: PlatformType;
  accountName?: string;
  pageName?: string;
  pageId: string;
  accessToken: string;
  webhookSecret?: string;
  isActive?: boolean;
  isConnected?: boolean;
  avatarUrl?: string;
  updatedAt?: string;
}

export interface Product {
  id: string;
  shopId: string;
  sku: string;
  nameMm: string;
  nameEn: string;
  category: string;
  priceMmk: number;
  stockQuantity: number;
  imageUrl?: string;
  isAvailable: boolean;
  description?: string;
  variants?: string[]; // e.g. ['Red - M', 'Black - L']
  archivedAt?: string;
  lowStockThreshold?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface OrderItem {
  productId: string;
  name: string;
  quantity: number;
  priceMmk: number;
}

export interface Order {
  id: string;
  shopId: string;
  platform: PlatformType;
  customerPlatformId: string; // PSID or TikTok User ID (Stateless chat reference)
  customerName: string;
  customerPhone: string;
  township: string;
  fullAddress: string;
  items: OrderItem[];
  subtotalMmk: number;
  deliveryFeeMmk: number;
  totalMmk: number;
  paymentMethod: PaymentMethod;
  paymentType?: 'cod' | 'prepaid'; // migration 007; derived from paymentMethod when absent
  paymentSlipUrl?: string;
  status: OrderStatus;
  createdAt: string;
  conversationId?: string; // inbox thread that produced the order, when known
  refundStatus?: RefundStatus;
  refundAmountMmk?: number;
  refundReason?: string;
  deliveredAt?: string;
  returnedAt?: string;
  cancelledAt?: string;
  codCollectedAt?: string;
  codCollectedAmountMmk?: number;
  riderId?: string;
  riderName?: string;
  notes?: string;
  isTest?: boolean;
}

/**
 * EPHEMERAL CHANNEL TYPES (Zero-Chat Storage Architecture)
 * The types below represent live conversation threads and message payloads fetched
 * on-demand from Facebook Graph API / TikTok API or processed in-memory.
 * Persisted in Postgres conversations/messages in real mode; ephemeral in demo.
 */

export interface Message {
  id: string;
  conversationId: string;
  senderType: SenderType;
  rawContent: string;
  normalizedContent: string;
  mediaUrl?: string;
  createdAt: string;
}

export interface Conversation {
  id: string;
  shopId: string;
  platform: ConversationPlatform;
  customerPlatformId: string;
  customerName: string;
  customerAvatar?: string;
  aiStatus: AIStatus;
  aiPaused?: boolean; // migration 007, synced with aiStatus
  lastMessage: string;
  lastMessageAt: string;
  unreadCount: number;
  customerPhone?: string;
  customerTownship?: string;
  assignedTo?: string;
  assignedToEmail?: string;
  needsHuman?: boolean;
  notes?: string;
  tags?: string[];
}

/**
 * Logistics & Delivery Information Type (Myanmar Townships Matrix)
 */
export interface TownshipDeliveryInfo {
  nameMm: string;
  nameEn: string;
  region: 'Yangon' | 'Mandalay' | 'Naypyitaw' | 'State/Region';
  standardFeeMmk: number;
  codAvailable: boolean;
  estDays: string;
  notes?: string;
  // Backward compatibility & PROJECT.md contract aliases
  townshipMm?: string;
  townshipEn?: string;
  feeMmk?: number;
  isCodAvailable?: boolean;
  estimatedDays?: string;
}


export interface DeliveryFee {
  id: string;
  shopId: string;
  township: string;
  region?: string;
  feeMmk: number;
  codAvailable: boolean;
  estDays?: string;
  isActive: boolean;
}

export interface PaymentSlip {
  id: string;
  shopId: string;
  orderId?: string;
  conversationId?: string;
  method: 'kpay' | 'wavepay' | 'other';
  amountMmk?: number;
  senderName?: string;
  senderPhone?: string;
  transactionId?: string;
  imageName?: string;
  source: 'manual' | 'ai_vision';
  matchStatus: 'matched' | 'mismatch' | 'manual_review';
  status: 'pending' | 'confirmed' | 'rejected';
  createdAt?: string;
  rejectReason?: string;
  requestedNewAt?: string;
  mismatchReason?: string;
}
