import { NextResponse, type NextRequest } from 'next/server';

/**
 * Edge-safe route guard for own-auth.
 * - Demo mode (DATABASE_URL unset): no-op, mock-data demo keeps working.
 * - Configured: only checks that a plausibly-shaped session cookie exists
 *   (token.signature). It cannot verify the HMAC or DB session at the edge;
 *   every page/API must still enforce auth server-side (getCurrentUser /
 *   requireShopMember). This layer just keeps signed-out browsers on /login.
 */
const SESSION_COOKIE = 'shweshop_session';
const COOKIE_SHAPE = /^[A-Za-z0-9_-]{40,}\.[A-Za-z0-9_-]{40,}$/;

const PUBLIC_PATHS = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/pricing',
  '/invite',
  '/api/auth',
  '/api/webhooks',
];

function isPublic(path: string): boolean {
  return PUBLIC_PATHS.some((p) => path === p || path.startsWith(p + '/'));
}

export function middleware(request: NextRequest) {
  if (!process.env.DATABASE_URL) {
    // Demo preview is local/dev only. Production without a database is a
    // misconfiguration: fail closed instead of opening demo/admin.
    if (process.env.NODE_ENV === 'production') {
      return new NextResponse(
        'Server is not configured (DATABASE_URL missing).',
        { status: 503 },
      );
    }
    return NextResponse.next();
  }

  const path = request.nextUrl.pathname;
  if (isPublic(path)) return NextResponse.next();

  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  if (cookie && COOKIE_SHAPE.test(cookie)) return NextResponse.next();

  if (path.startsWith('/api/')) {
    return NextResponse.json({ error: 'Sign in required.' }, { status: 401 });
  }
  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = '/login';
  loginUrl.search = '';
  loginUrl.searchParams.set('next', path);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: [
    // All routes except API webhooks (own signature checks), Next internals and static assets.
    '/((?!api/webhooks|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
