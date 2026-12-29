'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/context/auth-context';
import { MessageSquare, Package, ShoppingBag, Settings, Store, ChevronDown, ShieldCheck } from 'lucide-react';

/** Top bar: shop switcher + desktop nav. Mobile uses BottomNav instead.
 *  Flat slate/white, single amber accent, 44px targets, no fake status. */
export function Navbar() {
  const { currentShop, availableShops, switchShop, isDemo, userEmail } = useAuth();
  const pathname = usePathname();
  const adminEmails = (process.env.NEXT_PUBLIC_ADMIN_EMAILS ?? '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const isAdmin = Boolean(userEmail && adminEmails.includes(userEmail.toLowerCase()));

  const links = [
    { href: '/', label: 'Inbox', icon: MessageSquare },
    { href: '/catalog', label: 'Products', icon: Package },
    { href: '/orders', label: 'Orders', icon: ShoppingBag },
    { href: '/settings', label: 'Settings', icon: Settings },
    ...(isAdmin ? [{ href: '/admin', label: 'Admin', icon: ShieldCheck }] : []),
  ];

  return (
    <header className="no-print bg-white border-b border-slate-200 sticky top-0 z-40 pt-[env(safe-area-inset-top)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/" aria-label="ShweShop AI inbox"
            className="w-9 h-9 rounded-lg bg-amber-600 flex items-center justify-center text-white font-bold text-sm shrink-0">
            S
          </Link>
          <div className="relative group min-w-0">
            <button type="button" className="flex items-center gap-1.5 min-h-11 max-w-[220px] sm:max-w-xs text-left">
              <span className="font-semibold text-sm text-slate-900 truncate burmese-heading">
                {currentShop?.name || 'ShweShop AI'}
              </span>
              {isDemo && (
                <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                  Demo
                </span>
              )}
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </button>
            <div className="absolute top-full left-0 mt-1 w-64 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 hidden group-hover:block group-focus-within:block z-50">
              <div className="px-3 py-1.5 text-[11px] font-semibold text-slate-400 uppercase tracking-wide">
                Switch shop
              </div>
              {availableShops.map((s) => (
                <button key={s.id} type="button" onClick={() => switchShop(s.id)}
                  className={`w-full min-h-11 px-3 text-left text-sm flex items-center justify-between hover:bg-slate-50 ${
                    s.id === currentShop?.id ? 'text-amber-800 font-semibold' : 'text-slate-700'}`}>
                  <span className="truncate burmese-text">{s.name}</span>
                  {s.id === currentShop?.id && <span className="w-1.5 h-1.5 rounded-full bg-amber-600 shrink-0" />}
                </button>
              ))}
              <div className="border-t border-slate-100 mt-1 pt-1">
                <Link href="/login" className="flex items-center min-h-11 px-3 text-sm text-amber-700 font-medium">
                  Manage shops
                </Link>
              </div>
            </div>
          </div>
        </div>

        <nav aria-label="Primary" className="hidden lg:flex items-center gap-1">
          {links.map(({ href, label, icon: Icon }) => {
            const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
            return (
              <Link key={href} href={href} aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-1.5 min-h-11 px-3 rounded-lg text-sm font-medium ${
                  active ? 'text-amber-800 bg-amber-50 font-semibold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'}`}>
                <Icon className="w-4 h-4" /> {label}
              </Link>
            );
          })}
          <Link href="/login"
            className="flex items-center gap-1.5 min-h-11 px-3 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 ml-2">
            <Store className="w-4 h-4 text-slate-500" /> Shops
          </Link>
        </nav>
      </div>
    </header>
  );
}
