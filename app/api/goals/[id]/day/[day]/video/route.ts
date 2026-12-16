import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { Prisma } from '@prisma/client'
import { authOptions } from '@/lib/auth'
import { prisma, ensureDatabaseSchema } from '@/lib/prisma'
import { searchDualYouTube, searchYouTube, type DualVideoResult, type VideoResult } from '@/lib/scrape'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'
export const maxDuration = 60

function parseStoredVideo(raw: unknown): { global: VideoResult | null; localized: VideoResult | null } {
  if (!raw || typeof raw !== 'object') return { global: null, localized: null }
  const obj = raw as Record<string, unknown>
  if ('global' in obj || 'localized' in obj) {
    return {
      global: (obj.global as VideoResult | null | undefined) ?? null,
      localized: (obj.localized as VideoResult | null | undefined) ?? null,
    }
  }
  if (typeof obj.videoId === 'string') {
    return { global: raw as VideoResult, localized: null }
  }
  return { global: null, localized: null }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; day: string }> }
) {
  try {
    await ensureDatabaseSchema()
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { id, day: dayStr } = await params
    const day = parseInt(dayStr, 10)
    if (!Number.isInteger(day) || day < 1) {
      return NextResponse.json({ error: 'Invalid day' }, { status: 400 })
    }

    const goal = await prisma.goal.findFirst({
      where: { id, userId: session.user.id },
      select: { id: true, title: true, category: true, language: true },
    })
    if (!goal) return NextResponse.json({ error: 'Goal not found' }, { status: 404 })

    let reqLang: string | undefined
    let reqType: 'global' | 'localized' | 'both' = 'both'
    try {
      const body = await req.json()
      if (body?.language && typeof body.language === 'string') {
        reqLang = body.language
      }
      if (body?.type === 'global' || body?.type === 'localized' || body?.type === 'both') {
        reqType = body.type
      }
    } catch {
      // no json body
    }

    const task = await prisma.task.findFirst({ where: { goalId: id, day } })
    const topic = task?.title || `${goal.title} — day ${day}`
    const description = task?.description || ''
    const effectiveLanguage = reqLang || goal.language || session.user.language || 'en'
    const phase = task?.phase ?? undefined

    logger.info('VIDEO_REVERIFY', 'Re-verifying dual video with AI', { goalId: id, day, topic, language: effectiveLanguage, type: reqType })

    const existingContent = await prisma.dayContent.findUnique({
      where: { goalId_day: { goalId: id, day } },
      select: { video: true },
    })
    const { global: existingGlobal, localized: existingLocalized } = parseStoredVideo(existingContent?.video)

    let video: DualVideoResult | null = null
    let localizedNotFound = false

    if (reqType === 'localized' && effectiveLanguage !== 'en') {
      const localizedVid = await searchYouTube(topic, {
        goalTitle: goal.title,
        phase,
        category: goal.category,
        description,
        language: effectiveLanguage,
        strictLanguage: true,
      })

      // Always ensure we have the best global/fallback video if no video was found in the requested language
      const globalVid =
        existingGlobal ??
        (await searchYouTube(topic, {
          goalTitle: goal.title,
          phase,
          category: goal.category,
          description,
          language: 'en',
          strictLanguage: false,
        }))

      localizedNotFound = !localizedVid
      const primary = localizedVid || globalVid
      if (primary) {
        video = {
          global: globalVid,
          localized: localizedVid,
          activeType: localizedVid ? 'localized' : 'global',
          title: primary.title,
          url: primary.url,
          videoId: primary.videoId,
          thumbnail: primary.thumbnail,
          channel: primary.channel,
        }
      }
    } else if (reqType === 'global' || (reqType === 'localized' && effectiveLanguage === 'en')) {
      const globalVid = await searchYouTube(topic, {
        goalTitle: goal.title,
        phase,
        category: goal.category,
        description,
        language: 'en',
        strictLanguage: false,
      })
      const localizedVid = effectiveLanguage === 'en' ? null : existingLocalized
      const primary = globalVid || localizedVid
      if (primary) {
        video = {
          global: globalVid,
          localized: localizedVid,
          activeType: 'global',
          title: primary.title,
          url: primary.url,
          videoId: primary.videoId,
          thumbnail: primary.thumbnail,
          channel: primary.channel,
        }
      }
    } else {
      video = await searchDualYouTube(topic, {
        goalTitle: goal.title,
        phase,
        category: goal.category,
        description,
        language: effectiveLanguage,
      })
      localizedNotFound = effectiveLanguage !== 'en' && !video?.localized
    }

    const videoJson: Prisma.InputJsonValue | typeof Prisma.JsonNull = video
      ? (video as unknown as Prisma.InputJsonValue)
      : Prisma.JsonNull

    await prisma.dayContent.upsert({
      where: { goalId_day: { goalId: id, day } },
      create: { goalId: id, day, video: videoJson, docs: Prisma.JsonNull, text: Prisma.JsonNull },
      update: { video: videoJson },
    })

    return NextResponse.json({ video, localizedNotFound })
  } catch (error) {
    logger.error('VIDEO_REVERIFY', 'Failed to re-verify video', error)
    return NextResponse.json({ error: 'Failed to re-verify video' }, { status: 500 })
  }
}
