import { PrismaClient } from '@prisma/client'
import fs from 'fs'
import path from 'path'
import { logger } from './logger'

function getDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  for (const file of ['.env.local', '.env']) {
    try {
      const p = path.resolve(process.cwd(), file)
      if (fs.existsSync(p)) {
        const content = fs.readFileSync(p, 'utf-8')
        const match = content.match(/^DATABASE_URL=["']?([^"'\r\n]+)["']?/m)
        if (match && match[1]) {
          process.env.DATABASE_URL = match[1]
          return match[1]
        }
      }
    } catch {}
  }
  return undefined
}

const dbUrl = getDatabaseUrl()

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
  schemaEnsured: boolean | undefined
}

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    datasources: dbUrl ? { db: { url: dbUrl } } : undefined,
  })

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma

let schemaPromise: Promise<void> | null = null

export function ensureDatabaseSchema(): Promise<void> {
  if (globalForPrisma.schemaEnsured) return Promise.resolve()
  if (schemaPromise) return schemaPromise

  schemaPromise = (async () => {
    try {
      // Safely ensure new columns and tables exist in PostgreSQL without breaking existing tables
      await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "language" TEXT DEFAULT 'en';`)
      await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "learningStyle" TEXT;`)
      await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "primaryLanguage" TEXT;`)
      await prisma.$executeRawUnsafe(`
        DO $$ BEGIN
          CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');
        EXCEPTION
          WHEN duplicate_object THEN NULL;
        END $$;
      `)
      await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "role" "UserRole" NOT NULL DEFAULT 'USER';`)
      await prisma.$executeRawUnsafe(`ALTER TABLE "Goal" ADD COLUMN IF NOT EXISTS "language" TEXT DEFAULT 'en';`)
      await prisma.$executeRawUnsafe(`ALTER TABLE "Task" ADD COLUMN IF NOT EXISTS "completedAt" TIMESTAMP(3);`)
      await prisma.$executeRawUnsafe(`
        UPDATE "User"
        SET "primaryLanguage" = "language"
        WHERE "primaryLanguage" IS NULL AND "language" IS NOT NULL AND "language" <> 'en';
      `)
      await prisma.$executeRawUnsafe(`
        DO $$ BEGIN
          CREATE TYPE "RoadmapRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'USED');
        EXCEPTION
          WHEN duplicate_object THEN NULL;
        END $$;
      `)
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "RoadmapRequest" (
          "id" TEXT NOT NULL,
          "userId" TEXT NOT NULL,
          "requestedTitle" TEXT,
          "reason" TEXT NOT NULL,
          "status" "RoadmapRequestStatus" NOT NULL DEFAULT 'PENDING',
          "adminNote" TEXT,
          "reviewedBy" TEXT,
          "reviewedAt" TIMESTAMP(3),
          "usedGoalId" TEXT,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "RoadmapRequest_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "RoadmapRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
        );
      `)
      await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RoadmapRequest_userId_status_idx" ON "RoadmapRequest"("userId", "status");`)
      await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "RoadmapRequest_status_createdAt_idx" ON "RoadmapRequest"("status", "createdAt");`)
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "LoginOtp" (
          "id" TEXT NOT NULL,
          "userId" TEXT NOT NULL,
          "otpHash" TEXT,
          "expiresAt" TIMESTAMP(3),
          "attempts" INTEGER NOT NULL DEFAULT 0,
          "lockedUntil" TIMESTAMP(3),
          "proofHash" TEXT,
          "proofExpiresAt" TIMESTAMP(3),
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "LoginOtp_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "LoginOtp_userId_key" UNIQUE ("userId"),
          CONSTRAINT "LoginOtp_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
        );
      `)
      globalForPrisma.schemaEnsured = true
      logger.info('DB', 'Database schema successfully verified and patched.')
    } catch (err) {
      // Don't crash if table does not exist yet (e.g. before initial migration)
      logger.warn('DB', 'Schema patch skipped or pending initial migration.', { err: String(err) })
    }
  })()

  return schemaPromise
}
