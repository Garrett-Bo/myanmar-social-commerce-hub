'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { Shop } from '@/types';
import { demoDb as db, MOCK_SHOPS } from '@/lib/demo/demo-db';
import { apiPatch, apiPost } from '@/lib/client-api';

/**
 * Own-auth tenancy (email + password, cookie session).
 * - Real mode (DATABASE_URL set on the server): GET /api/auth/me returns the
 *   signed-in user and only their member shops. Current shop is always one
 *   of those; localStorage only remembers which was selected, never grants
 *   access. Every data API re-checks membership server-side.
 * - Demo mode (server reports demo: true): mock shops, labelled via isDemo.
 */

export interface AuthUser { id: string; email: string; isAdmin?: boolean; emailVerified?: boolean }

interface AuthContextType {
  user: AuthUser | null;
  userEmail: string | null;
  currentShop: Shop; // placeholder with id '' when signed in with no shop yet (see needsOnboarding)
  availableShops: Shop[];
  shops: Shop[]; // alias of availableShops
  switchShop: (shopId: string) => void;
  createNewShop: (name: string, email: string, kpayNumber?: string, kpayName?: string) => Promise<Shop>;
  updateCurrentShop: (updates: Partial<Shop>) => Promise<void>;
  isLoading: boolean;
  isDemo: boolean;
  needsOnboarding: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshShops: () => Promise<void>;
}

const NO_SHOP: Shop = { id: '', name: 'No shop yet', ownerEmail: '' };

const AuthContext = createContext<AuthContextType | undefined>(undefined);

type ShopRow = {
  id: string; name: string; owner_email?: string; ownerEmail?: string;
  telegram_chat_id?: string | null; telegramChatId?: string;
  google_sheet_id?: string | null; googleSheetId?: string;
  kpay_number?: string | null; kpayNumber?: string;
  kpay_name?: string | null; kpayName?: string;
  wave_number?: string | null; waveNumber?: string;
  wave_name?: string | null; waveName?: string;
  opening_hours_text?: string | null; openingHoursText?: string;
  created_at?: string; createdAt?: string; updated_at?: string; updatedAt?: string;
};

function rowToShop(r: ShopRow): Shop {
  return {
    id: r.id, name: r.name, ownerEmail: r.owner_email ?? r.ownerEmail ?? '',
    telegramChatId: r.telegram_chat_id ?? r.telegramChatId ?? undefined,
    googleSheetId: r.google_sheet_id ?? r.googleSheetId ?? undefined,
    kpayNumber: r.kpay_number ?? r.kpayNumber ?? undefined,
    kpayName: r.kpay_name ?? r.kpayName ?? undefined,
    waveNumber: r.wave_number ?? r.waveNumber ?? undefined,
    waveName: r.wave_name ?? r.waveName ?? undefined,
    openingHoursText: r.opening_hours_text ?? r.openingHoursText ?? undefined,
    createdAt: r.created_at ?? r.createdAt, updatedAt: r.updated_at ?? r.updatedAt,
  };
}

function pickCurrent(shops: Shop[]): Shop {
  const saved = typeof window !== 'undefined'
    ? localStorage.getItem('shweshop_active_shop_id') : null;
  // Saved id is honoured only if it is still a member/demo shop.
  return shops.find((s) => s.id === saved) ?? shops[0] ?? NO_SHOP;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [currentShop, setCurrentShop] = useState<Shop>(NO_SHOP);
  const [availableShops, setAvailableShops] = useState<Shop[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isDemo, setIsDemo] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me');
      const json = (await res.json().catch(() => ({}))) as {
        user?: AuthUser | null; shops?: ShopRow[]; demo?: boolean;
      };
      if (json.demo) {
        // Demo mode (no DATABASE_URL): mock shops, clearly labelled.
        const shops = await db.getShops().catch(() => MOCK_SHOPS);
        setIsDemo(true); setUser(null);
        setAvailableShops(shops); setCurrentShop(pickCurrent(shops));
        return;
      }
      setIsDemo(false);
      if (!res.ok || !json.user) {
        setUser(null); setAvailableShops([]); setCurrentShop(NO_SHOP);
        return;
      }
      const shops = (json.shops ?? []).map(rowToShop);
      setUser(json.user);
      setAvailableShops(shops); setCurrentShop(pickCurrent(shops));
    } catch {
      setUser(null); setAvailableShops([]); setCurrentShop(NO_SHOP);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const switchShop = (shopId: string) => {
    const target = availableShops.find((s) => s.id === shopId);
    if (!target) return; // not a member shop (real mode) / unknown (demo)
    setCurrentShop(target);
    localStorage.setItem('shweshop_active_shop_id', shopId);
  };

  const adoptShop = (shop: Shop) => {
    setAvailableShops((prev) => [...prev.filter((s) => s.id !== shop.id), shop]);
    setCurrentShop(shop);
    localStorage.setItem('shweshop_active_shop_id', shop.id);
  };

  const createNewShop = async (
    name: string, email: string, kpayNumber?: string, kpayName?: string
  ): Promise<Shop> => {
    if (isDemo) {
      const newShop = await db.createShop({ name, ownerEmail: email, kpayNumber, kpayName });
      adoptShop(newShop);
      return newShop;
    }
    const { shop } = await apiPost<{ shop: ShopRow }>('/api/shops', { name, kpayNumber, kpayName });
    const created = rowToShop(shop);
    adoptShop(created);
    return created;
  };

  const updateCurrentShop = async (updates: Partial<Shop>) => {
    if (!currentShop.id) return;
    if (isDemo) {
      const updated = await db.updateShop(currentShop.id, updates);
      if (updated) {
        setCurrentShop(updated);
        setAvailableShops((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
      return;
    }
    const { shop } = await apiPatch<{ shop: ShopRow }>('/api/shops', {
      shopId: currentShop.id, updates,
    });
    const updated = rowToShop(shop);
    setCurrentShop(updated);
    setAvailableShops((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const login = async (email: string, password: string) => {
    await apiPost('/api/auth/login', { email, password });
    await load();
  };

  const register = async (email: string, password: string) => {
    await apiPost('/api/auth/register', { email, password });
    await load();
  };

  const signOut = async () => {
    await apiPost('/api/auth/logout', {}).catch(() => undefined);
    localStorage.removeItem('shweshop_active_shop_id');
    setUser(null); setAvailableShops([]); setCurrentShop(NO_SHOP);
    await load(); // demo mode re-enters labelled demo; real mode stays signed out
  };

  return (
    <AuthContext.Provider value={{
      user, userEmail: user?.email ?? null,
      currentShop, availableShops, shops: availableShops,
      switchShop, createNewShop, updateCurrentShop,
      isLoading, isDemo,
      needsOnboarding: !isDemo && !isLoading && Boolean(user) && availableShops.length === 0,
      login, register, signOut, refreshShops: load,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
