import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, ensureDatabaseSchema } from '@/lib/prisma'
import { getLanguage, isLanguageAllowed } from '@/lib/languages'
import { resolveUserRole } from '@/lib/admin'
import { logger } from '@/lib/logger'

export async function GET() {
  try {
    await ensureDatabaseSchema()
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: {
        name: true,
        email: true,
        image: true,
        learningStyle: true,
        language: true,
        primaryLanguage: true,
        role: true,
        createdAt: true,
        _count: { select: { goals: true } },
      },
    })
    if (!user) return NextResponse.json({ error: 'User profile not found' }, { status: 404 })

    const completedDays = await prisma.task.count({
      where: { completed: true, goal: { userId: session.user.id } },
    })

    return NextResponse.json({
      ...user,
      role: resolveUserRole(user.role, user.email),
      completedDays,
    })
  } catch (error) {
    logger.error('PROFILE', 'Failed to fetch user profile', error)
    return NextResponse.json({ error: 'Unable to load profile' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    await ensureDatabaseSchema()
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const existing = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { primaryLanguage: true, language: true },
    })
    if (!existing) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const body = await req.json()
    const data: { name?: string; learningStyle?: string | null; language?: string; primaryLanguage?: string } = {}
    if (typeof body.name === 'string' && body.name.trim()) data.name = body.name.trim()
    if (typeof body.learningStyle === 'string') data.learningStyle = body.learningStyle || null

    let effectivePrimary = existing.primaryLanguage
    if (!effectivePrimary && typeof body.primaryLanguage === 'string' && body.primaryLanguage.trim()) {
      effectivePrimary = getLanguage(body.primaryLanguage.trim()).code
      data.primaryLanguage = effectivePrimary
    }

    if (typeof body.language === 'string' && body.language.trim()) {
      const requested = getLanguage(body.language.trim()).code
      if (effectivePrimary && !isLanguageAllowed(requested, effectivePrimary)) {
        return NextResponse.json(
          { error: 'Only your starting language and English are available.' },
          { status: 400 }
        )
      }
      data.language = requested
    }

    const user = await prisma.user.update({
      where: { id: session.user.id },
      data,
      select: { name: true, email: true, learningStyle: true, language: true, primaryLanguage: true, image: true },
    })

    logger.info('PROFILE', 'User profile updated', { userId: session.user.id })
    return NextResponse.json(user)
  } catch (error) {
    logger.error('PROFILE', 'Failed to update user profile', error)
    return NextResponse.json({ error: 'Failed to update preferences' }, { status: 500 })
  }
}
