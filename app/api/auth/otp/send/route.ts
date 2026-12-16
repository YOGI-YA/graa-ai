import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import bcrypt from 'bcryptjs'
import { authOptions } from '@/lib/auth'
import { prisma, ensureDatabaseSchema } from '@/lib/prisma'
import { issueLoginOtp, OtpLockError } from '@/lib/otp'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'

export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSchema()
    const body = await req.json().catch(() => ({}))
    const rawEmail = typeof body.email === 'string' ? body.email.toLowerCase().trim() : ''
    const password = typeof body.password === 'string' ? body.password : ''

    let userId: string | null = null
    let userEmail: string | null = null
    let userName: string | null = null

    if (rawEmail && password) {
      const user = await prisma.user.findUnique({
        where: { email: rawEmail },
        select: { id: true, email: true, name: true, password: true },
      })
      if (!user || !user.password) {
        return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 })
      }
      const valid = await bcrypt.compare(password, user.password)
      if (!valid) {
        return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 })
      }
      userId = user.id
      userEmail = user.email
      userName = user.name
    } else {
      // Allow authenticated Google OAuth users awaiting OTP verification to request/resend their code
      const session = await getServerSession(authOptions)
      if (!session?.user?.id || !session.user.email) {
        return NextResponse.json({ error: 'Email and password are required' }, { status: 400 })
      }
      userId = session.user.id
      userEmail = session.user.email
      userName = session.user.name || null
    }

    const result = await issueLoginOtp(userId, userEmail, userName)
    return NextResponse.json({
      sent: true,
      email: userEmail,
      expiresAt: result.expiresAt.toISOString(),
      attemptsRemaining: result.attemptsRemaining,
    })
  } catch (err) {
    if (err instanceof OtpLockError) {
      return NextResponse.json(
        {
          error: err.message,
          locked: true,
          lockedUntil: err.lockedUntil.toISOString(),
          remainingMinutes: err.remainingMinutes,
        },
        { status: 423 }
      )
    }
    logger.error('OTP_SEND', 'Failed to issue login OTP', err)
    const message = err instanceof Error ? err.message : 'Unable to send OTP email right now.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
