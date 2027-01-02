'use client';
/** Inbox simulator constants + voucher preview, split out of
 * src/app/page.tsx (topic 36). No behaviour change. */
import { Receipt } from 'lucide-react';

export const BURMESE_QUICK_REPLIES = [
  { label: 'ဆီရမ် ဈေးဘယ်လောက်လဲ', query: 'Serum ဈေးဘယ်လောက်လဲရှင့်? instock ရှိလား?' },
  { label: 'စမ်းချောင်း ပို့ခ ဘယ်လောက်လဲ', query: 'စမ်းချောင်းမြို့နယ် ပို့ခ ဘယ်လောက်ကျမလဲ?' },
  { label: 'KPay နဲ့ ရှင်းမယ်', query: 'Lip tint ၁ ဘူး KPay နဲ့ ဝယ်ပါမယ်' },
  { label: 'COD ရလား', query: 'ပစ္စည်းရောက်မှ ငွေချေ (COD) ရလားခင်ဗျာ?' },
  { label: 'မန္တလေး ကားဂိတ်ပို့', query: 'မန္တလေး ကားဂိတ်ကနေ ပို့ပေးလို့ရမလား?' },
];

export const SIMULATOR_PERSONAS = [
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

export function BurmeseVoucherPreview({ content }: { content: string }) {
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

