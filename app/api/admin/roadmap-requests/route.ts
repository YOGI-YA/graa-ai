import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, ensureDatabaseSchema } from '@/lib/prisma'
import { isAdminSession } from '@/lib/admin'
import { getGoalProgressPct, isGoalFinished } from '@/lib/roadmapAccess'
import { logger } from '@/lib/logger'

export async function GET() {
  try {
    await ensureDatabaseSchema()
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!isAdminSession(session)) return NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 })

    const rawRequests = await prisma.roadmapRequest.findMany({
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            language: true,
            primaryLanguage: true,
            goals: {
              select: {
                id: true,
                title: true,
                status: true,
                tasks: { select: { completed: true } },
                milestones: { select: { status: true } },
              },
              orderBy: { createdAt: 'desc' },
            },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }],
    })

    const requests = rawRequests.map(req => ({
      id: req.id,
      userId: req.userId,
      requestedTitle: req.requestedTitle,
      reason: req.reason,
      status: req.status,
      adminNote: req.adminNote,
      reviewedBy: req.reviewedBy,
      reviewedAt: req.reviewedAt,
      usedGoalId: req.usedGoalId,
      createdAt: req.createdAt,
      user: {
        id: req.user.id,
        name: req.user.name,
        email: req.user.email,
        language: req.user.language,
        primaryLanguage: req.user.primaryLanguage,
        totalGoals: req.user.goals.length,
        unfinishedGoals: req.user.goals
          .filter(g => !isGoalFinished(g))
          .map(g => ({
            id: g.id,
            title: g.title,
            status: g.status,
            progressPct: getGoalProgressPct(g),
          })),
      },
    }))

    return NextResponse.json({ requests })
  } catch (error) {
    logger.error('ADMIN_ROADMAP_REQUESTS', 'Failed to list roadmap requests', error)
    return NextResponse.json({ error: 'Failed to load admin requests' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    await ensureDatabaseSchema()
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!isAdminSession(session)) return NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 })

    const body = await req.json()
    const requestId = typeof body.requestId === 'string' ? body.requestId : ''
    const action = body.action === 'APPROVE' || body.action === 'REJECT' ? body.action : null
    const adminNote = typeof body.adminNote === 'string' ? body.adminNote.trim().slice(0, 500) : null

    if (!requestId || !action) {
      return NextResponse.json({ error: 'requestId and valid action (APPROVE or REJECT) are required' }, { status: 400 })
    }

    const existing = await prisma.roadmapRequest.findUnique({ where: { id: requestId } })
    if (!existing) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
    if (existing.status !== 'PENDING') {
      return NextResponse.json({ error: `Request is already ${existing.status.toLowerCase()}` }, { status: 400 })
    }

    const updated = await prisma.roadmapRequest.update({
      where: { id: requestId },
      data: {
        status: action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        adminNote: adminNote || null,
        reviewedBy: session.user.email || session.user.id,
        reviewedAt: new Date(),
      },
    })

    logger.info('ADMIN_ROADMAP_REQUESTS', `Request ${action.toLowerCase()}d by admin`, {
      requestId,
      admin: session.user.email,
      userId: existing.userId,
    })

    return NextResponse.json({ request: updated })
  } catch (error) {
    logger.error('ADMIN_ROADMAP_REQUESTS', 'Failed to update roadmap request', error)
    return NextResponse.json({ error: 'Failed to update request' }, { status: 500 })
  }
}
