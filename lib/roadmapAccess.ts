import { prisma } from './prisma'

export interface GoalCompletionShape {
  id: string
  title: string
  status: string
  tasks: { completed: boolean }[]
  milestones: { status: string }[]
}

/**
 * A goal/roadmap is considered finished when:
 * - its status is COMPLETED, OR
 * - it has tasks and every task is completed, OR
 * - it has no tasks, has milestones, and every milestone is COMPLETED.
 * Abandoned goals do not block new roadmaps either.
 */
export function isGoalFinished(goal: GoalCompletionShape): boolean {
  if (goal.status === 'COMPLETED' || goal.status === 'ABANDONED') return true
  if (goal.tasks.length > 0) {
    return goal.tasks.every(t => t.completed)
  }
  if (goal.milestones.length > 0) {
    return goal.milestones.every(m => m.status === 'COMPLETED')
  }
  return false
}

export function getGoalProgressPct(goal: GoalCompletionShape): number {
  if (goal.tasks.length > 0) {
    const done = goal.tasks.filter(t => t.completed).length
    return Math.round((done / goal.tasks.length) * 100)
  }
  if (goal.milestones.length > 0) {
    const done = goal.milestones.filter(m => m.status === 'COMPLETED').length
    return Math.round((done / goal.milestones.length) * 100)
  }
  return goal.status === 'COMPLETED' ? 100 : 0
}

/**
 * Keep Goal.status synchronized with underlying task/milestone completion
 * so completion checks and dashboards stay accurate.
 */
export async function syncGoalCompletionStatus(goalId: string): Promise<boolean> {
  const goal = await prisma.goal.findUnique({
    where: { id: goalId },
    select: {
      id: true,
      title: true,
      status: true,
      tasks: { select: { completed: true } },
      milestones: { select: { status: true } },
    },
  })
  if (!goal) return false

  const finished =
    goal.tasks.length > 0
      ? goal.tasks.every(t => t.completed)
      : goal.milestones.length > 0
      ? goal.milestones.every(m => m.status === 'COMPLETED')
      : goal.status === 'COMPLETED'

  if (finished && goal.status !== 'COMPLETED') {
    await prisma.goal.update({ where: { id: goalId }, data: { status: 'COMPLETED' } })
  } else if (!finished && goal.status === 'COMPLETED') {
    await prisma.goal.update({ where: { id: goalId }, data: { status: 'ACTIVE' } })
  }

  return finished
}

export async function getUserRoadmapAccess(userId: string) {
  const [goals, requests] = await Promise.all([
    prisma.goal.findMany({
      where: { userId },
      select: {
        id: true,
        title: true,
        status: true,
        tasks: { select: { completed: true } },
        milestones: { select: { status: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.roadmapRequest.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
  ])

  const unfinishedGoals = goals
    .filter(g => !isGoalFinished(g))
    .map(g => ({
      id: g.id,
      title: g.title,
      status: g.status,
      progressPct: getGoalProgressPct(g),
    }))

  const approvedRequest = requests.find(r => r.status === 'APPROVED') ?? null
  const pendingRequest = requests.find(r => r.status === 'PENDING') ?? null
  const latestRequest = requests[0] ?? null

  const canCreate = unfinishedGoals.length === 0 || Boolean(approvedRequest)

  return {
    canCreate,
    hasUnfinishedGoal: unfinishedGoals.length > 0,
    unfinishedGoals,
    approvedRequest,
    pendingRequest,
    latestRequest,
    requests,
  }
}

export async function consumeApprovedRoadmapRequest(userId: string, goalId: string) {
  const approved = await prisma.roadmapRequest.findFirst({
    where: { userId, status: 'APPROVED' },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  })
  if (!approved) return null
  return prisma.roadmapRequest.update({
    where: { id: approved.id },
    data: { status: 'USED', usedGoalId: goalId },
  })
}

export async function setTaskCompletionTimestamp(goalId: string, day: number, completed: boolean) {
  try {
    await prisma.$executeRawUnsafe(
      `UPDATE "Task" SET "completedAt" = $1 WHERE "goalId" = $2 AND "day" = $3`,
      completed ? new Date() : null,
      goalId,
      day
    )
  } catch {
    // Column may not exist if schema patch hasn't completed yet
  }
}

export async function getTaskCompletionDatesMap(userId: string): Promise<Map<string, Date>> {
  const map = new Map<string, Date>()
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ id: string; completedAt: Date | null }>>(
      `SELECT t."id", t."completedAt"
       FROM "Task" t
       JOIN "Goal" g ON g."id" = t."goalId"
       WHERE g."userId" = $1 AND t."completed" = true AND t."completedAt" IS NOT NULL`,
      userId
    )
    for (const r of rows) {
      if (r.completedAt) map.set(r.id, new Date(r.completedAt))
    }
  } catch {
    // Safe fallback if completedAt column isn't created yet
  }
  return map
}
