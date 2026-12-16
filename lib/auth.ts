import { NextAuthOptions } from 'next-auth'
import CredentialsProvider from 'next-auth/providers/credentials'
import GoogleProvider from 'next-auth/providers/google'
import bcrypt from 'bcryptjs'
import { prisma, ensureDatabaseSchema } from './prisma'
import { logger } from './logger'
import { resolveUserRole } from './admin'
import { consumeOtpProof, OtpLockError, OtpValidationError, verifyLoginOtp } from './otp'

const providers: NextAuthOptions['providers'] = [
  CredentialsProvider({
    name: 'credentials',
    credentials: {
      email: { label: 'Email', type: 'email' },
      password: { label: 'Password', type: 'password' },
      otp: { label: 'OTP', type: 'text' },
    },
    async authorize(credentials) {
      if (!credentials?.email || !credentials?.password) {
        throw new Error('Email and password are required')
      }
      if (!credentials?.otp) {
        throw new Error('Please enter the 6-digit OTP sent to your email')
      }

      await ensureDatabaseSchema()
      const user = await prisma.user.findUnique({
        where: { email: credentials.email.toLowerCase().trim() },
      })
      if (!user || !user.password) {
        logger.warn('AUTH', 'Login failed: user not found or no password set', { email: credentials.email })
        throw new Error('Invalid email or password')
      }

      const valid = await bcrypt.compare(credentials.password, user.password)
      if (!valid) {
        logger.warn('AUTH', 'Login failed: incorrect password', { email: credentials.email })
        throw new Error('Invalid email or password')
      }

      try {
        await verifyLoginOtp(user.id, credentials.otp)
      } catch (err) {
        if (err instanceof OtpLockError || err instanceof OtpValidationError) {
          throw new Error(err.message)
        }
        logger.error('AUTH', 'Unexpected error verifying login OTP', err)
        throw new Error('Could not verify OTP right now. Please try again.')
      }

      logger.info('AUTH', 'User signed in via credentials + email OTP', { userId: user.id, email: user.email })
      return { id: user.id, email: user.email, name: user.name }
    },
  }),
]

// Google is optional — only enabled when credentials are configured.
if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  providers.push(
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    })
  )
}

export const authOptions: NextAuthOptions = {
  secret: process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET || (process.env.NODE_ENV === 'development' ? 'graa-ai-dev-fallback-secret-key-32-chars-long' : undefined),
  providers,
  session: { strategy: 'jwt' },
  pages: { signIn: '/login' },
  callbacks: {
    // For Google sign-ins, make sure a matching user row exists in our DB.
    async signIn({ user, account }) {
      try {
        await ensureDatabaseSchema()
        if (account?.provider === 'google' && user.email) {
          await prisma.user.upsert({
            where: { email: user.email.toLowerCase().trim() },
            create: { email: user.email.toLowerCase().trim(), name: user.name || user.email.split('@')[0], image: user.image || null },
            update: { name: user.name || undefined, image: user.image || undefined },
          })
          logger.info('AUTH', 'User signed in via Google (pending email OTP verification)', { email: user.email })
        }
        return true
      } catch (err) {
        logger.error('AUTH', 'Error during Google sign-in callback', err)
        return true
      }
    },
    async jwt({ token, user, account, trigger, session }) {
      try {
        await ensureDatabaseSchema()
        // Credentials sign-in: OTP was already verified in authorize()
        if (user?.id && account?.provider !== 'google') {
          token.id = user.id
          token.otpVerified = true
        }
        // Google sign-in: resolve DB id and require email OTP on /verify-otp
        if (account?.provider === 'google' && token.email) {
          const dbUser = await prisma.user.findUnique({
            where: { email: token.email.toLowerCase().trim() },
            select: { id: true, email: true, language: true, primaryLanguage: true, role: true },
          })
          if (dbUser) {
            token.id = dbUser.id
            token.language = dbUser.language || 'en'
            token.primaryLanguage = dbUser.primaryLanguage ?? null
            token.role = resolveUserRole(dbUser.role, dbUser.email)
            token.otpVerified = false
          }
        } else if (token.id) {
          const dbUser = await prisma.user.findUnique({
            where: { id: token.id as string },
            select: { email: true, language: true, primaryLanguage: true, role: true },
          })
          if (dbUser) {
            if (!token.language) token.language = dbUser.language || 'en'
            token.primaryLanguage = dbUser.primaryLanguage ?? null
            token.role = resolveUserRole(dbUser.role, dbUser.email)
          }
        }

        // Session update after Google OTP verification on /verify-otp
        if (
          trigger === 'update' &&
          session &&
          typeof session === 'object' &&
          'otpProof' in session &&
          typeof session.otpProof === 'string' &&
          token.id
        ) {
          const ok = await consumeOtpProof(token.id as string, session.otpProof)
          if (ok) {
            token.otpVerified = true
          }
        }
      } catch (err) {
        logger.error('AUTH', 'Error in JWT callback', err)
      }
      return token
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string
        session.user.language = (token.language as string) || 'en'
        session.user.primaryLanguage = (token.primaryLanguage as string | null) ?? null
        session.user.role = (token.role as 'USER' | 'ADMIN') || resolveUserRole(undefined, session.user.email)
        session.user.otpVerified = Boolean(token.otpVerified)
      }
      return session
    },
  },
}
