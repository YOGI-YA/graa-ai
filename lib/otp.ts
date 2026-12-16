import crypto from 'crypto'
import { prisma, ensureDatabaseSchema } from './prisma'
import { sendLoginOtpEmail } from './mailer'
import { logger } from './logger'

export const MAX_OTP_ATTEMPTS = 3
export const OTP_LOCK_DURATION_MS = 60 * 60 * 1000 // 1 hour
export const OTP_TTL_MS = 10 * 60 * 1000 // 10 minutes
export const PROOF_TTL_MS = 2 * 60 * 1000 // 2 minutes

export class OtpLockError extends Error {
  lockedUntil: Date
  remainingMinutes: number
  constructor(message: string, lockedUntil: Date) {
    super(message)
    this.name = 'OtpLockError'
    this.lockedUntil = lockedUntil
    this.remainingMinutes = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60000))
  }
}

export class OtpValidationError extends Error {
  attemptsRemaining?: number
  constructor(message: string, attemptsRemaining?: number) {
    super(message)
    this.name = 'OtpValidationError'
    this.attemptsRemaining = attemptsRemaining
  }
}

interface LoginOtpRow {
  id: string
  userId: string
  otpHash: string | null
  expiresAt: Date | null
  attempts: number
  lockedUntil: Date | null
  proofHash: string | null
  proofExpiresAt: Date | null
}

function getHmacSecret(): string {
  return process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET || 'graa-ai-dev-otp-fallback-secret-key'
}

function hashValue(userId: string, value: string): string {
  return crypto
    .createHmac('sha256', getHmacSecret())
    .update(`${userId}:${value}`)
    .digest('hex')
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex')
  const bufB = Buffer.from(b, 'hex')
  if (bufA.length !== bufB.length || bufA.length === 0) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

async function getLoginOtpRow(userId: string): Promise<LoginOtpRow | null> {
  const rows = await prisma.$queryRawUnsafe<LoginOtpRow[]>(
    `SELECT "id", "userId", "otpHash", "expiresAt", "attempts", "lockedUntil", "proofHash", "proofExpiresAt"
     FROM "LoginOtp"
     WHERE "userId" = $1
     LIMIT 1`,
    userId
  )
  return rows[0] ?? null
}

export async function getOtpLockStatus(userId: string): Promise<{ locked: boolean; lockedUntil: Date | null; remainingMinutes: number; attempts: number }> {
  await ensureDatabaseSchema()
  const row = await getLoginOtpRow(userId)
  if (!row) return { locked: false, lockedUntil: null, remainingMinutes: 0, attempts: 0 }

  if (row.lockedUntil) {
    const lockedUntil = new Date(row.lockedUntil)
    if (lockedUntil.getTime() > Date.now()) {
      const remainingMinutes = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60000))
      return { locked: true, lockedUntil, remainingMinutes, attempts: row.attempts }
    }
    // 1-hour lock expired -> reset attempts & lock
    await prisma.$executeRawUnsafe(
      `UPDATE "LoginOtp" SET "attempts" = 0, "lockedUntil" = NULL, "updatedAt" = NOW() WHERE "userId" = $1`,
      userId
    )
    return { locked: false, lockedUntil: null, remainingMinutes: 0, attempts: 0 }
  }

  return { locked: false, lockedUntil: null, remainingMinutes: 0, attempts: row.attempts || 0 }
}

/**
 * Generates and emails a fresh 6-digit login OTP.
 * Enforces the 1-hour lockout if the user has already failed 3 attempts.
 * Preserves existing attempt count across resends so resending cannot bypass the 3-attempt limit.
 */
export async function issueLoginOtp(userId: string, email: string, name?: string | null) {
  await ensureDatabaseSchema()
  const lockStatus = await getOtpLockStatus(userId)
  if (lockStatus.locked && lockStatus.lockedUntil) {
    throw new OtpLockError(
      `Account is locked for 1 hour after 3 failed OTP attempts. Please try again in ${lockStatus.remainingMinutes} minute(s).`,
      lockStatus.lockedUntil
    )
  }

  const otp = crypto.randomInt(100000, 1000000).toString()
  const otpHash = hashValue(userId, otp)
  const expiresAt = new Date(Date.now() + OTP_TTL_MS)

  await sendLoginOtpEmail({ to: email, name, otp, expiresMinutes: 10 })

  const existing = await getLoginOtpRow(userId)
  if (existing) {
    await prisma.$executeRawUnsafe(
      `UPDATE "LoginOtp"
       SET "otpHash" = $1, "expiresAt" = $2, "lockedUntil" = NULL, "updatedAt" = NOW()
       WHERE "userId" = $3`,
      otpHash,
      expiresAt,
      userId
    )
  } else {
    await prisma.$executeRawUnsafe(
      `INSERT INTO "LoginOtp" ("id", "userId", "otpHash", "expiresAt", "attempts", "updatedAt")
       VALUES ($1, $2, $3, $4, 0, NOW())`,
      crypto.randomUUID(),
      userId,
      otpHash,
      expiresAt
    )
  }

  const attemptsRemaining = Math.max(1, MAX_OTP_ATTEMPTS - lockStatus.attempts)
  logger.info('OTP', 'Issued login OTP email', { userId, email, attemptsRemaining })
  return { expiresAt, attemptsRemaining }
}

/**
 * Validates a 6-digit OTP against the stored hash.
 * Increments attempts on failure and locks the account for 1 hour after 3 failed attempts.
 */
export async function verifyLoginOtp(
  userId: string,
  rawOtp: string,
  options: { issueProof?: boolean } = {}
): Promise<{ verified: true; proof: string | null }> {
  await ensureDatabaseSchema()
  const lockStatus = await getOtpLockStatus(userId)
  if (lockStatus.locked && lockStatus.lockedUntil) {
    throw new OtpLockError(
      `Account is locked for 1 hour after 3 failed OTP attempts. Please try again in ${lockStatus.remainingMinutes} minute(s).`,
      lockStatus.lockedUntil
    )
  }

  const cleanOtp = rawOtp.replace(/\s+/g, '').trim()
  if (!/^\d{6}$/.test(cleanOtp)) {
    throw new OtpValidationError('Please enter the 6-digit verification code sent to your email.')
  }

  const row = await getLoginOtpRow(userId)
  if (!row || !row.otpHash || !row.expiresAt) {
    throw new OtpValidationError('No active verification code found. Please request a new OTP.')
  }

  if (new Date(row.expiresAt).getTime() <= Date.now()) {
    throw new OtpValidationError('Verification code expired. Please request a new OTP.')
  }

  const expectedHash = hashValue(userId, cleanOtp)
  const valid = safeEqualHex(expectedHash, row.otpHash)

  if (!valid) {
    const nextAttempts = (row.attempts || 0) + 1
    if (nextAttempts >= MAX_OTP_ATTEMPTS) {
      const lockedUntil = new Date(Date.now() + OTP_LOCK_DURATION_MS)
      await prisma.$executeRawUnsafe(
        `UPDATE "LoginOtp"
         SET "attempts" = $1, "lockedUntil" = $2, "otpHash" = NULL, "expiresAt" = NULL, "updatedAt" = NOW()
         WHERE "userId" = $3`,
        nextAttempts,
        lockedUntil,
        userId
      )
      logger.warn('OTP', 'User locked for 1 hour after 3 failed OTP attempts', { userId, lockedUntil })
      throw new OtpLockError(
        'Maximum 3 OTP attempts exceeded. Your account is locked for 1 hour.',
        lockedUntil
      )
    }

    await prisma.$executeRawUnsafe(
      `UPDATE "LoginOtp" SET "attempts" = $1, "updatedAt" = NOW() WHERE "userId" = $2`,
      nextAttempts,
      userId
    )
    const remaining = MAX_OTP_ATTEMPTS - nextAttempts
    logger.warn('OTP', 'Invalid OTP entered', { userId, attempts: nextAttempts, remaining })
    throw new OtpValidationError(
      `Invalid OTP code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before a 1-hour lock.`,
      remaining
    )
  }

  // Success: clear OTP & lock counters
  const proof = options.issueProof ? crypto.randomBytes(24).toString('hex') : null
  const proofHash = proof ? hashValue(userId, proof) : null
  const proofExpiresAt = proof ? new Date(Date.now() + PROOF_TTL_MS) : null

  await prisma.$executeRawUnsafe(
    `UPDATE "LoginOtp"
     SET "otpHash" = NULL, "expiresAt" = NULL, "attempts" = 0, "lockedUntil" = NULL, "proofHash" = $1, "proofExpiresAt" = $2, "updatedAt" = NOW()
     WHERE "userId" = $3`,
    proofHash,
    proofExpiresAt,
    userId
  )

  logger.info('OTP', 'Login OTP verified successfully', { userId })
  return { verified: true, proof }
}

/**
 * Consumes a single-use server proof token (used to upgrade Google OAuth JWT after OTP verification).
 */
export async function consumeOtpProof(userId: string, proof: string): Promise<boolean> {
  if (!proof || typeof proof !== 'string') return false
  await ensureDatabaseSchema()
  const row = await getLoginOtpRow(userId)
  if (!row || !row.proofHash || !row.proofExpiresAt) return false
  if (new Date(row.proofExpiresAt).getTime() <= Date.now()) return false

  const candidateHash = hashValue(userId, proof)
  if (!safeEqualHex(candidateHash, row.proofHash)) return false

  await prisma.$executeRawUnsafe(
    `UPDATE "LoginOtp" SET "proofHash" = NULL, "proofExpiresAt" = NULL, "updatedAt" = NOW() WHERE "userId" = $1`,
    userId
  )
  return true
}
