import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from '@/components/providers';
import { Navbar } from '@/components/navbar';
import { BottomNav } from '@/components/bottom-nav';
import { PwaInstall } from '@/components/pwa-install';

export const metadata: Metadata = {
  title: 'ShweShop AI | Inbox, Orders & Slips',
  description: 'Sell on Messenger, TikTok and Viber from one inbox: Burmese AI replies, orders, KPay/WavePay slip checking and delivery lists.',
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'ShweShop', statusBarStyle: 'default' },
  icons: {
    icon: [
      { url: '/icons/icon-192.svg', sizes: '192x192', type: 'image/svg+xml' },
      { url: '/icons/icon-512.svg', sizes: '512x512', type: 'image/svg+xml' },
    ],
    apple: [{ url: '/icons/icon-192.svg' }],
  },
};

export const viewport: Viewport = {
  themeColor: '#d97706',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="my">
      <head>
        <link rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Noto+Sans+Myanmar:wght@300;400;500;600;700&display=swap" />
      </head>
      <body className="min-h-screen bg-slate-50 text-slate-900 flex flex-col antialiased">
        <Providers>
          <Navbar />
          {/* Bottom padding clears the mobile bottom nav + safe area. */}
          <main className="flex-1 flex flex-col overflow-hidden pb-[calc(3.5rem+env(safe-area-inset-bottom))] lg:pb-0">
            {children}
          </main>
          <BottomNav />
          <PwaInstall />
        </Providers>
      </body>
    </html>
  );
}
