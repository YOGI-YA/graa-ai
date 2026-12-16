import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, ensureDatabaseSchema } from '@/lib/prisma'
import { getTaskCompletionDatesMap } from '@/lib/roadmapAccess'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'
export const maxDuration = 30

function toUtcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/**
 * GET /api/performance — Aggregated cross-goal performance analytics for the current user.
 * Uses strictly real completion timestamps, quiz scores, and milestone/task progress (zero synthetic defaults).
 */
export async function GET() {
  try {
    await ensureDatabaseSchema()
    const session = await getServerSession(authOptions)
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const userId = session.user.id

    const [goals, completionDateMap] = await Promise.all([
      prisma.goal.findMany({
        where: { userId },
        include: {
          milestones: { orderBy: { order: 'asc' } },
          tasks: { orderBy: [{ day: 'asc' }] },
          quizAttempts: {
            where: { userId },
            orderBy: { createdAt: 'desc' },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      getTaskCompletionDatesMap(userId),
    ])

    if (goals.length === 0) {
      return NextResponse.json({
        totalGoals: 0,
        activeGoals: 0,
        completedGoals: 0,
        totalDays: 0,
        completedDays: 0,
        overallProgressPct: 0,
        overallMasteryScore: 0,
        overallGrade: 'N/A',
        avgQuizAccuracy: 0,
        totalQuizzesTaken: 0,
        firstAttemptRate: 0,
        streakDays: 0,
        longestStreak: 0,
        learningVelocity: 0,
        subjectBreakdown: [],
        radarMetrics: [],
        goalSummaries: [],
        weeklyActivity: [],
      })
    }

    let totalDays = 0
    let completedDays = 0
    let totalQuizScore = 0
    let totalQuizMax = 0
    let totalQuizzesTaken = 0
    let firstAttemptPassCount = 0
    const activeGoals = goals.filter(g => g.status === 'ACTIVE').length
    const completedGoals = goals.filter(g => g.status === 'COMPLETED').length

    const subjectMap = new Map<string, {
      category: string
      totalDays: number
      completedDays: number
      quizScore: number
      quizMax: number
      goalCount: number
    }>()

    const goalSummaries: {
      id: string
      title: string
      category: string
      totalDays: number
      completedDays: number
      progressPct: number
      quizAccuracy: number
      masteryScore: number
      grade: string
      status: string
    }[] = []

    // Real activity dates (from Task.completedAt and QuizAttempt.createdAt — never Task.createdAt)
    const activityDates = new Set<string>()
    const completedDayDates: Date[] = []

    for (const goal of goals) {
      const tasks = goal.tasks || []
      const usingMilestonesOnly = tasks.length === 0
      const gTotalDays = usingMilestonesOnly ? goal.milestones.length : tasks.length
      const gCompletedDays = usingMilestonesOnly
        ? goal.milestones.filter(m => m.status === 'COMPLETED').length
        : tasks.filter(t => t.completed).length

      totalDays += gTotalDays
      completedDays += gCompletedDays

      // Latest quiz attempt per day + earliest passing/attempt timestamp per day
      const dayQuizMap = new Map<number, { score: number; total: number; passed: boolean; count: number; latestAt: Date }>()
      for (const attempt of goal.quizAttempts || []) {
        activityDates.add(toUtcDateKey(new Date(attempt.createdAt)))
        if (!dayQuizMap.has(attempt.day)) {
          dayQuizMap.set(attempt.day, {
            score: attempt.score,
            total: attempt.total,
            passed: attempt.passed,
            count: 1,
            latestAt: new Date(attempt.createdAt),
          })
        } else {
          dayQuizMap.get(attempt.day)!.count += 1
        }
      }

      let gQuizScore = 0
      let gQuizMax = 0
      for (const [, q] of dayQuizMap) {
        gQuizScore += q.score
        gQuizMax += q.total
        totalQuizzesTaken += 1
        if (q.passed && q.count === 1) firstAttemptPassCount += 1
      }

      totalQuizScore += gQuizScore
      totalQuizMax += gQuizMax

      const gQuizAccuracy = gQuizMax > 0 ? Math.round((gQuizScore / gQuizMax) * 100) : 0
      const gProgressPct = gTotalDays > 0 ? Math.round((gCompletedDays / gTotalDays) * 100) : 0
      const gMasteryScore = gQuizMax > 0 ? Math.round(gProgressPct * 0.5 + gQuizAccuracy * 0.5) : gProgressPct

      let gGrade = 'N/A'
      if (gCompletedDays > 0 || gQuizMax > 0) {
        gGrade = gMasteryScore >= 92 ? 'A+' : gMasteryScore >= 85 ? 'A' : gMasteryScore >= 78 ? 'B+' :
          gMasteryScore >= 70 ? 'B' : gMasteryScore >= 60 ? 'C+' : gMasteryScore >= 50 ? 'C' : 'In Progress'
      }

      goalSummaries.push({
        id: goal.id,
        title: goal.title,
        category: goal.category,
        totalDays: gTotalDays,
        completedDays: gCompletedDays,
        progressPct: gProgressPct,
        quizAccuracy: gQuizAccuracy,
        masteryScore: gMasteryScore,
        grade: gGrade,
        status: goal.status,
      })

      const cat = goal.category || 'Other'
      if (!subjectMap.has(cat)) {
        subjectMap.set(cat, { category: cat, totalDays: 0, completedDays: 0, quizScore: 0, quizMax: 0, goalCount: 0 })
      }
      const sub = subjectMap.get(cat)!
      sub.totalDays += gTotalDays
      sub.completedDays += gCompletedDays
      sub.quizScore += gQuizScore
      sub.quizMax += gQuizMax
      sub.goalCount += 1

      // Record real task completion dates (preferring Task.completedAt, falling back to that day's quiz timestamp)
      for (const task of tasks) {
        if (task.completed) {
          const realCompletedAt = completionDateMap.get(task.id) ?? dayQuizMap.get(task.day)?.latestAt ?? null
          if (realCompletedAt) {
            activityDates.add(toUtcDateKey(realCompletedAt))
            completedDayDates.push(realCompletedAt)
          }
        }
      }
    }

    // Calculate streaks from real activityDates (sorted ascending YYYY-MM-DD)
    const sortedDates = [...activityDates].sort()
    let currentStreak = 0
    let longestStreak = 0
    let tempStreak = 0

    for (let i = 0; i < sortedDates.length; i++) {
      if (i === 0) {
        tempStreak = 1
      } else {
        const prevMs = Date.parse(`${sortedDates[i - 1]}T00:00:00Z`)
        const currMs = Date.parse(`${sortedDates[i]}T00:00:00Z`)
        const diffDays = Math.round((currMs - prevMs) / (1000 * 60 * 60 * 24))
        tempStreak = diffDays === 1 ? tempStreak + 1 : 1
      }
      longestStreak = Math.max(longestStreak, tempStreak)
    }

    const todayKey = toUtcDateKey(new Date())
    const todayMs = Date.parse(`${todayKey}T00:00:00Z`)
    for (let i = sortedDates.length - 1; i >= 0; i--) {
      const dateMs = Date.parse(`${sortedDates[i]}T00:00:00Z`)
      if (i === sortedDates.length - 1) {
        const diff = Math.round((todayMs - dateMs) / (1000 * 60 * 60 * 24))
        if (diff > 1) break
        currentStreak = 1
      } else {
        const nextMs = Date.parse(`${sortedDates[i + 1]}T00:00:00Z`)
        const diff = Math.round((nextMs - dateMs) / (1000 * 60 * 60 * 24))
        if (diff !== 1) break
        currentStreak += 1
      }
    }

    // Strictly real overall metrics (no fabricated 85% / 80% defaults)
    const overallProgressPct = totalDays > 0 ? Math.round((completedDays / totalDays) * 100) : 0
    const avgQuizAccuracy = totalQuizMax > 0 ? Math.round((totalQuizScore / totalQuizMax) * 100) : 0
    const firstAttemptRate = totalQuizzesTaken > 0 ? Math.round((firstAttemptPassCount / totalQuizzesTaken) * 100) : 0
    const learningVelocity = goals.length > 0
      ? Math.round((completedDays / goals.length) * 10) / 10
      : 0

    const subjectBreakdown = [...subjectMap.values()].map(s => ({
      category: s.category,
      goalCount: s.goalCount,
      totalDays: s.totalDays,
      completedDays: s.completedDays,
      progressPct: s.totalDays > 0 ? Math.round((s.completedDays / s.totalDays) * 100) : 0,
      quizAccuracy: s.quizMax > 0 ? Math.round((s.quizScore / s.quizMax) * 100) : 0,
    }))

    const avgModuleMastery = goalSummaries.length > 0
      ? Math.round(goalSummaries.reduce((a, g) => a + g.masteryScore, 0) / goalSummaries.length)
      : 0
    const consistencyScore = Math.min(100, currentStreak * 15)

    // 5-Dimension Radar Mastery (strictly 0-100, no artificial floor)
    const radarMetrics = [
      { subject: 'Knowledge Retention', score: avgQuizAccuracy, fullMark: 100 },
      { subject: 'Practical Execution', score: overallProgressPct, fullMark: 100 },
      { subject: 'Learning Consistency', score: consistencyScore, fullMark: 100 },
      { subject: 'First-Attempt Precision', score: firstAttemptRate, fullMark: 100 },
      { subject: 'Cross-Subject Mastery', score: avgModuleMastery, fullMark: 100 },
    ]

    const overallMasteryScore = Math.round(radarMetrics.reduce((a, r) => a + r.score, 0) / radarMetrics.length)
    let overallGrade = 'N/A'
    if (completedDays > 0 || totalQuizzesTaken > 0) {
      overallGrade = overallMasteryScore >= 92 ? 'A+' : overallMasteryScore >= 85 ? 'A' :
        overallMasteryScore >= 78 ? 'B+' : overallMasteryScore >= 70 ? 'B' :
        overallMasteryScore >= 60 ? 'C+' : overallMasteryScore >= 50 ? 'C' : 'Getting Started'
    }

    // Weekly activity (last 12 weeks) counting real completed lessons on their real completion dates
    const today = new Date()
    const weeklyActivity: { week: string; completedDays: number }[] = []
    for (let w = 11; w >= 0; w--) {
      const weekStart = new Date(today)
      weekStart.setDate(weekStart.getDate() - (w * 7 + weekStart.getDay()))
      weekStart.setHours(0, 0, 0, 0)
      const weekEnd = new Date(weekStart)
      weekEnd.setDate(weekEnd.getDate() + 6)
      weekEnd.setHours(23, 59, 59, 999)

      let count = 0
      for (const d of completedDayDates) {
        if (d >= weekStart && d <= weekEnd) count++
      }

      const label = `${weekStart.getMonth() + 1}/${weekStart.getDate()}`
      weeklyActivity.push({ week: label, completedDays: count })
    }

    logger.info('PERFORMANCE', 'Generated overall performance analytics', {
      userId,
      totalGoals: goals.length,
      overallMasteryScore,
      overallGrade,
    })

    return NextResponse.json({
      totalGoals: goals.length,
      activeGoals,
      completedGoals,
      totalDays,
      completedDays,
      overallProgressPct,
      overallMasteryScore,
      overallGrade,
      avgQuizAccuracy,
      totalQuizzesTaken,
      firstAttemptRate,
      streakDays: currentStreak,
      longestStreak,
      learningVelocity,
      subjectBreakdown,
      radarMetrics,
      goalSummaries,
      weeklyActivity,
    })
  } catch (error) {
    logger.error('PERFORMANCE', 'Failed to generate performance analytics', error)
    return NextResponse.json({ error: 'Failed to generate performance analytics' }, { status: 500 })
  }
}
