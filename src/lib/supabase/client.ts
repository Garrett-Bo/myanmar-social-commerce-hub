import { createBrowserClient } from '@supabase/ssr';

/** Browser Supabase client. Uses only public (anon) credentials; RLS protects data. */
export function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      'Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY. See docs/SUPABASE_SETUP.md'
    );
  }
  return createBrowserClient(url, anonKey);
}
