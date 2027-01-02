import Link from 'next/link';
import { LayoutDashboard } from 'lucide-react';

/**
 * Legacy route. The old provider "executive console" showed invented SLA and
 * revenue figures, so it was removed. Real platform numbers live in /admin,
 * which is guarded by the ADMIN_EMAILS allowlist.
 */
export default function ProviderPage() {
  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-4 sm:p-6">
      <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white p-6">
        <h1 className="text-base font-bold text-slate-900">This page has moved</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          The old provider console has been removed — it displayed sample figures,
          not real shop data. Platform overview, billing approvals and analytics
          are in the admin area.
        </p>
        <Link
          href="/admin"
          className="mt-4 inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-amber-600 px-4 text-sm font-semibold text-white hover:bg-amber-700"
        >
          <LayoutDashboard className="h-4 w-4" /> Go to Admin
        </Link>
      </div>
    </div>
  );
}
