import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { OtpLockError, OtpValidationError, verifyLoginOtp } from '@/lib/otp'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await req.json().catch(() => ({}))
    const otp = typeof body.otp === 'string' ? body.otp : ''

    const result = await verifyLoginOtp(session.user.id, otp, { issueProof: true })
    return NextResponse.json({ verified: true, proof: result.proof })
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
    if (err instanceof OtpValidationError) {
      return NextResponse.json(
        {
          error: err.message,
          attemptsRemaining: err.attemptsRemaining,
        },
        { status: 400 }
      )
    }
    logger.error('OTP_VERIFY', 'Failed to verify login OTP', err)
    return NextResponse.json({ error: 'Failed to verify OTP' }, { status: 500 })
  }
}
