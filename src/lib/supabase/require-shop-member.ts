import { createClient } from './server';

/**
 * Server-only tenancy guard for API routes.
 * Returns the signed-in user + role if they are a member of shopId, else null.
 * RLS also enforces this in the database; this gives routes a clean 401/403.
 */
export async function requireShopMember(shopId: string) {
  if (!shopId) return null;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return null;
  }
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data, error } = await supabase
    .from('shop_members')
    .select('role')
    .eq('user_id', user.id)
    .eq('shop_id', shopId)
    .maybeSingle();
  if (error || !data) return null;
  return { user, role: data.role as 'owner' | 'staff' };
}
