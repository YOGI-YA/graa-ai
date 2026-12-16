import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, ensureDatabaseSchema } from '@/lib/prisma'
import { getUserRoadmapAccess } from '@/lib/roadmapAccess'
import { logger } from '@/lib/logger'

export async function GET() {
  try {
    await ensureDatabaseSchema()
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const access = await getUserRoadmapAccess(session.user.id)
    return NextResponse.json(access)
  } catch (error) {
    logger.error('ROADMAP_REQUESTS', 'Failed to fetch roadmap access status', error)
    return NextResponse.json({ error: 'Failed to load roadmap request status' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSchema()
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await req.json()
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    const requestedTitle = typeof body.requestedTitle === 'string' ? body.requestedTitle.trim().slice(0, 200) : null

    if (!reason || reason.length < 5) {
      return NextResponse.json({ error: 'Please explain why you want to start another roadmap (at least 5 characters).' }, { status: 400 })
    }

    const access = await getUserRoadmapAccess(session.user.id)
    if (!access.hasUnfinishedGoal) {
      return NextResponse.json({ error: 'Your current roadmaps are finished — you can create a new roadmap directly.' }, { status: 400 })
    }
    if (access.approvedRequest) {
      return NextResponse.json({ error: 'You already have an approved request! You can create your next roadmap now.' }, { status: 400 })
    }
    if (access.pendingRequest) {
      return NextResponse.json(
        { error: 'You already have a pending request waiting for admin review.', request: access.pendingRequest },
        { status: 409 }
      )
    }

    const request = await prisma.roadmapRequest.create({
      data: {
        userId: session.user.id,
        requestedTitle: requestedTitle || null,
        reason: reason.slice(0, 1000),
      },
    })

    logger.info('ROADMAP_REQUESTS', 'Submitted new roadmap request to admin', {
      requestId: request.id,
      userId: session.user.id,
    })
    return NextResponse.json({ request }, { status: 201 })
  } catch (error) {
    logger.error('ROADMAP_REQUESTS', 'Failed to submit roadmap request', error)
    return NextResponse.json({ error: 'Failed to submit request' }, { status: 500 })
  }
}
