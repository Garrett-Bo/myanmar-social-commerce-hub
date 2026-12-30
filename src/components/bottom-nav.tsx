'use client';
import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { MessageSquare, ShoppingBag, Package, Settings, ShieldCheck, BarChart3 } from 'lucide-react';
import { useAuth } from '@/context/auth-context';

/** Mobile bottom navigation (PWA). Admin shows only when the signed-in email
 *  is listed in NEXT_PUBLIC_ADMIN_EMAILS (UI hint only — /admin itself is
 *  guarded server-side by ADMIN_EMAILS; keep both lists the same). */
export function BottomNav() {
  const pathname = usePathname();
  const { userEmail } = useAuth();
  const adminEmails = (process.env.NEXT_PUBLIC_ADMIN_EMAILS ?? '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const isAdmin = Boolean(userEmail && adminEmails.includes(userEmail.toLowerCase()));

  const items = [
    { href: '/', label: 'Inbox', icon: MessageSquare },
    { href: '/orders', label: 'Orders', icon: ShoppingBag },
    { href: '/catalog', label: 'Products', icon: Package },
    { href: '/analytics', label: 'Stats', icon: BarChart3 },
    { href: '/settings', label: 'Settings', icon: Settings },
    ...(isAdmin ? [{ href: '/admin', label: 'Admin', icon: ShieldCheck }] : []),
  ];
  return (
    <nav aria-label="Primary" className="no-print lg:hidden fixed bottom-0 inset-x-0 z-50 bg-white border-t border-slate-200 pb-[env(safe-area-inset-bottom)]">
      <div className="grid" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0,1fr))` }}>
        {items.map(({ href, label, icon: Icon }) => {
          const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
          return (
            <Link key={href} href={href} aria-current={active ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 min-h-14 py-1.5 text-[11px] font-medium ${
                active ? 'text-amber-700' : 'text-slate-500'}`}>
              <Icon className="w-5 h-5" />
              <span>{label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
