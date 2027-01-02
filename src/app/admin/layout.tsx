import Link from 'next/link';
import { redirect } from 'next/navigation';
import { BarChart3, LayoutDashboard, LifeBuoy, Receipt, Store } from 'lucide-react';
import { requireAdmin } from '@/lib/admin';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  if (!admin) redirect('/login');
  return (
    <div className="flex-1 overflow-y-auto bg-slate-50">
      <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div>
            <h1 className="text-base font-bold text-slate-900">ShweShop Admin</h1>
            <p className="text-xs text-slate-500">{admin === 'demo' ? 'Demo preview — set DATABASE_URL for live data' : admin}</p>
          </div>
          <nav className="flex flex-wrap gap-1 text-sm">
            <Link href="/admin" className="flex min-h-11 items-center gap-1.5 rounded-lg px-3 font-medium text-slate-700 hover:bg-white">
              <LayoutDashboard className="h-4 w-4" /> Overview
            </Link>
            <Link href="/admin/shops" className="flex min-h-11 items-center gap-1.5 rounded-lg px-3 font-medium text-slate-700 hover:bg-white">
              <Store className="h-4 w-4" /> Shops
            </Link>
            <Link href="/admin/billing" className="flex min-h-11 items-center gap-1.5 rounded-lg px-3 font-medium text-slate-700 hover:bg-white">
              <Receipt className="h-4 w-4" /> Billing
            </Link>
            <Link href="/admin/support" className="flex min-h-11 items-center gap-1.5 rounded-lg px-3 font-medium text-slate-700 hover:bg-white">
              <LifeBuoy className="h-4 w-4" /> Support
            </Link>
            <Link href="/admin/analytics" className="flex min-h-11 items-center gap-1.5 rounded-lg px-3 font-medium text-slate-700 hover:bg-white">
              <BarChart3 className="h-4 w-4" /> Analytics
            </Link>
          </nav>
        </div>
        {children}
      </div>
    </div>
  );
}
