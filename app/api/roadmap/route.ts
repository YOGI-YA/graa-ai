import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, ensureDatabaseSchema } from '@/lib/prisma'
import { generateRoadmapDraft } from '@/lib/groq'
import { getLanguage, isLanguageAllowed } from '@/lib/languages'
import { getUserRoadmapAccess } from '@/lib/roadmapAccess'
import { logger } from '@/lib/logger'

async function getUserPrefs(userId: string): Promise<{ learningStyle?: string; primaryLanguage?: string | null }> {
  try {
    await ensureDatabaseSchema()
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { learningStyle: true, primaryLanguage: true },
    })
    return { learningStyle: user?.learningStyle || undefined, primaryLanguage: user?.primaryLanguage ?? null }
  } catch {
    logger.warn('ROADMAP', 'Failed to load user preferences for roadmap draft', { userId })
    return {}
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSchema()
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const access = await getUserRoadmapAccess(session.user.id)
    if (!access.canCreate) {
      return NextResponse.json(
        {
          error: 'Please finish your current roadmap before starting another, or send a request to the admin.',
          code: 'ROADMAP_LOCKED',
          unfinishedGoals: access.unfinishedGoals,
          pendingRequest: access.pendingRequest,
        },
        { status: 403 }
      )
    }

    const { prompt, roadmap, durationDays, skillLevel, model, language } = await req.json()
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return NextResponse.json({ error: 'Prompt is required' }, { status: 400 })
    }

    const { learningStyle, primaryLanguage } = await getUserPrefs(session.user.id)
    const rawLang = getLanguage(language || req.cookies.get('graa_lang')?.value || session.user.language || 'en').code
    const targetLanguage =
      primaryLanguage && !isLanguageAllowed(rawLang, primaryLanguage)
        ? getLanguage(primaryLanguage).code
        : rawLang

    const draft = await generateRoadmapDraft(prompt.trim(), roadmap, learningStyle, {
      durationDays: Number.isFinite(durationDays) ? Number(durationDays) : null,
      skillLevel: typeof skillLevel === 'string' ? skillLevel : null,
      model: typeof model === 'string' ? model : undefined,
      language: targetLanguage,
    })

    logger.info('ROADMAP', 'Roadmap draft generated successfully', { userId: session.user.id, language: targetLanguage })
    return NextResponse.json({ roadmap: draft })
  } catch (error) {
    logger.error('ROADMAP', 'Failed to generate roadmap draft', error)
    return NextResponse.json({ error: 'Unable to generate roadmap right now. Please try again.' }, { status: 500 })
  }
}
