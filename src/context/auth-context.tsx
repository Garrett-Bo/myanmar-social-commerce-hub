'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { Shop } from '@/types';
import { db, MOCK_SHOPS } from '@/lib/db';
import { createClient } from '@/lib/supabase/client';

/**
 * Phase 2 tenancy.
 * - Supabase env configured: real mode. Session user -> shop_members -> shops.
 *   Current shop is always one of the user's member shops. localStorage only
 *   remembers which member shop was selected; it never grants access.
 * - Env not configured: demo mode with mock shops, clearly labelled via isDemo.
 */

export const isSupabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
);

interface AuthContextType {
  currentShop: Shop; // placeholder with id '' when signed in with no shop yet (see needsOnboarding)
  availableShops: Shop[];
  switchShop: (shopId: string) => void;
  createNewShop: (name: string, email: string, kpayNumber?: string, kpayName?: string) => Promise<Shop>;
  updateCurrentShop: (updates: Partial<Shop>) => Promise<void>;
  isLoading: boolean;
  isDemo: boolean;
  userEmail: string | null;
  needsOnboarding: boolean;
  signOut: () => Promise<void>;
  refreshShops: () => Promise<void>;
}

const NO_SHOP: Shop = { id: '', name: 'No shop yet', ownerEmail: '' };

const AuthContext = createContext<AuthContextType | undefined>(undefined);

type ShopRow = {
  id: string; name: string; owner_email: string;
  telegram_chat_id?: string | null; google_sheet_id?: string | null;
  kpay_number?: string | null; kpay_name?: string | null;
  wave_number?: string | null; wave_name?: string | null;
  created_at?: string; updated_at?: string;
};

function rowToShop(r: ShopRow): Shop {
  return {
    id: r.id, name: r.name, ownerEmail: r.owner_email,
    telegramChatId: r.telegram_chat_id ?? undefined,
    googleSheetId: r.google_sheet_id ?? undefined,
    kpayNumber: r.kpay_number ?? undefined, kpayName: r.kpay_name ?? undefined,
    waveNumber: r.wave_number ?? undefined, waveName: r.wave_name ?? undefined,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [currentShop, setCurrentShop] = useState<Shop>(isSupabaseConfigured ? NO_SHOP : MOCK_SHOPS[0]);
  const [availableShops, setAvailableShops] = useState<Shop[]>(isSupabaseConfigured ? [] : MOCK_SHOPS);
  const [isLoading, setIsLoading] = useState(true);
  const [userEmail, setUserEmail] = useState<string | null>(null);

  const loadReal = useCallback(async () => {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    setUserEmail(user?.email ?? null);
    if (!user) {
      setAvailableShops([]); setCurrentShop(NO_SHOP); setIsLoading(false);
      return;
    }
    const { data, error } = await supabase
      .from('shop_members')
      .select('role, shops (*)')
      .eq('user_id', user.id);
    if (error) {
      console.error('Failed to load shop memberships', error);
      setAvailableShops([]); setCurrentShop(NO_SHOP); setIsLoading(false);
      return;
    }
    const shops = (data ?? [])
      .map((m: { shops: ShopRow | ShopRow[] | null }) =>
        Array.isArray(m.shops) ? m.shops[0] : m.shops)
      .filter(Boolean)
      .map((r) => rowToShop(r as ShopRow));
    setAvailableShops(shops);
    const saved = typeof window !== 'undefined'
      ? localStorage.getItem('shweshop_active_shop_id') : null;
    // Saved id is honoured only if it is still a member shop.
    setCurrentShop(shops.find((s) => s.id === saved) ?? shops[0] ?? NO_SHOP);
    setIsLoading(false);
  }, []);

  useEffect(() => {
    if (isSupabaseConfigured) {
      loadReal();
      const supabase = createClient();
      const { data: sub } = supabase.auth.onAuthStateChange(() => loadReal());
      return () => sub.subscription.unsubscribe();
    }
    // Demo mode (no Supabase env): mock shops, as before.
    (async () => {
      const shops = await db.getShops();
      setAvailableShops(shops);
      const saved = localStorage.getItem('shweshop_active_shop_id');
      const found = shops.find((s) => s.id === saved);
      if (found) setCurrentShop(found);
      setIsLoading(false);
    })();
  }, [loadReal]);

  const switchShop = (shopId: string) => {
    const target = availableShops.find((s) => s.id === shopId);
    if (!target) return; // not a member shop (real mode) / unknown (demo)
    setCurrentShop(target);
    localStorage.setItem('shweshop_active_shop_id', shopId);
  };

  const createNewShop = async (
    name: string, email: string, kpayNumber?: string, kpayName?: string
  ): Promise<Shop> => {
    if (!isSupabaseConfigured) {
      const newShop = await db.createShop({ name, ownerEmail: email, kpayNumber, kpayName });
      setAvailableShops((prev) => [...prev, newShop]);
      setCurrentShop(newShop);
      localStorage.setItem('shweshop_active_shop_id', newShop.id);
      return newShop;
    }
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user?.email) throw new Error('Sign in first, then create your shop.');
    const { data: shop, error } = await supabase
      .from('shops')
      .insert({ name, owner_email: user.email, kpay_number: kpayNumber, kpay_name: kpayName })
      .select('*').single();
    if (error) throw new Error(error.message);
    const { error: memberError } = await supabase
      .from('shop_members')
      .insert({ user_id: user.id, shop_id: shop.id, role: 'owner' });
    if (memberError) throw new Error(memberError.message);
    const created = rowToShop(shop as ShopRow);
    setAvailableShops((prev) => [...prev, created]);
    setCurrentShop(created);
    localStorage.setItem('shweshop_active_shop_id', created.id);
    return created;
  };

  const updateCurrentShop = async (updates: Partial<Shop>) => {
    if (!currentShop.id) return;
    if (!isSupabaseConfigured) {
      const updated = await db.updateShop(currentShop.id, updates);
      if (updated) {
        setCurrentShop(updated);
        setAvailableShops((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      }
      return;
    }
    const supabase = createClient();
    const { data, error } = await supabase
      .from('shops')
      .update({
        name: updates.name,
        telegram_chat_id: updates.telegramChatId,
        google_sheet_id: updates.googleSheetId,
        kpay_number: updates.kpayNumber, kpay_name: updates.kpayName,
        wave_number: updates.waveNumber, wave_name: updates.waveName,
      })
      .eq('id', currentShop.id)
      .select('*').single();
    if (error) throw new Error(error.message);
    const updated = rowToShop(data as ShopRow);
    setCurrentShop(updated);
    setAvailableShops((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const signOut = async () => {
    if (isSupabaseConfigured) await createClient().auth.signOut();
    setUserEmail(null); setAvailableShops([]); setCurrentShop(NO_SHOP);
    localStorage.removeItem('shweshop_active_shop_id');
  };

  return (
    <AuthContext.Provider value={{
      currentShop, availableShops, switchShop, createNewShop, updateCurrentShop,
      isLoading, isDemo: !isSupabaseConfigured, userEmail,
      needsOnboarding: isSupabaseConfigured && !isLoading && Boolean(userEmail) && availableShops.length === 0,
      signOut, refreshShops: loadReal,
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
