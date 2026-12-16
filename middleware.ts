import { withAuth } from 'next-auth/middleware'
import { NextResponse } from 'next/server'

export default withAuth(
  function middleware(req) {
    const token = req.nextauth.token
    const path = req.nextUrl.pathname

    // Enforce email OTP completion for any authenticated session (e.g. Google OAuth)
    if (token && token.otpVerified === false && !path.startsWith('/verify-otp')) {
      return NextResponse.redirect(new URL('/verify-otp', req.url))
    }

    if (token && token.otpVerified === true && path.startsWith('/verify-otp')) {
      return NextResponse.redirect(new URL('/dashboard', req.url))
    }

    return NextResponse.next()
  },
  {
    callbacks: {
      authorized: ({ token }) => Boolean(token),
    },
  }
)

export const config = {
  matcher: ['/dashboard/:path*', '/goals/:path*', '/profile/:path*', '/digital/icfai/admin/:path*', '/verify-otp'],
}
