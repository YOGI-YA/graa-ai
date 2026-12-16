'use client'
import { useState, useEffect, useCallback, useMemo } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Plus, Loader2, Flame, ArrowRight, PlayCircle, BookOpen, UploadCloud, BarChart3, TrendingUp, Lock, CheckCircle2 } from 'lucide-react'
import GoalCard from '@/components/GoalCard'
import NewGoalModal from '@/components/NewGoalModal'
import CurriculumUploadModal from '@/components/CurriculumUploadModal'
import RoadmapLockModal, { type RoadmapAccessState } from '@/components/RoadmapLockModal'
import EmptyRoadmapBuilder from '@/components/EmptyRoadmapBuilder'
import AppNav from '@/components/AppNav'
import type { Goal, Milestone } from '@/types/goal'
import { useTranslation } from '@/lib/LanguageContext'

function greeting() {
  const h = new Date().getHours()
  if (h < 12) return 'Good morning'
  if (h < 18) return 'Good afternoon'
  return 'Good evening'
}

export default function Dashboard() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const { t } = useTranslation()
  const [goals, setGoals] = useState<Goal[]>([])
  const [loading, setLoading] = useState(true)
  const [showNewGoal, setShowNewGoal] = useState(false)
  const [showCurriculumModal, setShowCurriculumModal] = useState(false)
  const [showLockModal, setShowLockModal] = useState(false)
  const [roadmapAccess, setRoadmapAccess] = useState<RoadmapAccessState | null>(null)

  const refreshRoadmapAccess = useCallback(async () => {
    try {
      const res = await fetch('/api/roadmap-requests')
      if (res.ok) {
        const data = await res.json()
        setRoadmapAccess(data)
      }
    } catch {}
  }, [])

  useEffect(() => {
    if (status === 'unauthenticated') router.push('/login')
  }, [status, router])

  useEffect(() => {
    if (status !== 'authenticated') return
    const controller = new AbortController()
    Promise.all([
      fetch('/api/goals', { signal: controller.signal }).then(async res => {
        if (res.ok) setGoals(await res.json())
      }),
      fetch('/api/roadmap-requests', { signal: controller.signal }).then(async res => {
        if (res.ok) setRoadmapAccess(await res.json())
      }),
    ])
      .catch(error => {
        if (!(error instanceof DOMException && error.name === 'AbortError')) console.error('Failed to fetch goals', error)
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [status])

  const firstName = useMemo(() => session?.user?.name?.split(' ')[0] ?? '', [session?.user?.name])

  const stats = useMemo(() => {
    let totalLessons = 0
    let completedLessons = 0
    let completedGoals = 0
    for (const goal of goals) {
      if (goal.status === 'COMPLETED') completedGoals += 1
      const tasks = goal.tasks ?? []
      if (tasks.length > 0) {
        totalLessons += tasks.length
        completedLessons += tasks.reduce((n, t) => (t.completed ? n + 1 : n), 0)
      } else {
        totalLessons += goal.milestones.length
        completedLessons += goal.milestones.reduce((n, m) => (m.status === 'COMPLETED' ? n + 1 : n), 0)
      }
    }
    const overall = totalLessons ? Math.round((completedLessons / totalLessons) * 100) : 0
    return { totalLessons, completedLessons, completedGoals, overall, activeGoals: goals.filter(g => g.status === 'ACTIVE').length }
  }, [goals])

  // The "Continue learning" target: the most recent active goal's next unfinished day.
  const resume = useMemo(() => {
    const goal = goals.find(g => g.status === 'ACTIVE' && (g.tasks?.length ?? 0) > 0) ?? goals.find(g => (g.tasks?.length ?? 0) > 0)
    if (!goal) return null
    const tasks = [...(goal.tasks ?? [])].sort((a, b) => a.day - b.day)
    const next = tasks.find(t => !t.completed) ?? null
    const done = tasks.filter(t => t.completed).length
    return { goal, next, done, total: tasks.length, pct: Math.round((done / tasks.length) * 100) }
  }, [goals])

  const isCreationLocked = Boolean(roadmapAccess && !roadmapAccess.canCreate)

  const openNewGoal = useCallback(() => {
    if (isCreationLocked) setShowLockModal(true)
    else setShowNewGoal(true)
  }, [isCreationLocked])

  const openCurriculumUpload = useCallback(() => {
    if (isCreationLocked) setShowLockModal(true)
    else setShowCurriculumModal(true)
  }, [isCreationLocked])

  const closeNewGoal = useCallback(() => setShowNewGoal(false), [])

  const handleGoalCreated = useCallback((goal: Goal) => {
    setShowNewGoal(false)
    setGoals(prev => [goal, ...prev])
    refreshRoadmapAccess()
  }, [refreshRoadmapAccess])
  // Curriculum uploads navigate directly to the generated roadmap
  const handleCurriculumGoalCreated = useCallback((goal: Goal) => {
    setShowCurriculumModal(false)
    setGoals(prev => [goal, ...prev])
    refreshRoadmapAccess()
    router.push(`/goals/${goal.id}`)
  }, [refreshRoadmapAccess, router])
  const handleGoalDeleted = useCallback((goalId: string) => {
    setGoals(prev => prev.filter(g => g.id !== goalId))
    refreshRoadmapAccess()
  }, [refreshRoadmapAccess])
  const handleMilestoneUpdated = useCallback((goalId: string, milestone: Milestone) => {
    setGoals(prev => prev.map(goal => goal.id !== goalId ? goal : {
      ...goal,
      milestones: goal.milestones.map(item => (item.id === milestone.id ? { ...item, ...milestone } : item)),
    }))
  }, [])

  if (status === 'loading') {
    return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-orange-400" size={32} /></div>
  }

  return (
    <div className="min-h-screen text-white">
      <AppNav firstName={firstName} onNewGoal={goals.length > 0 ? openNewGoal : undefined} />

      {loading ? (
        <div className="flex items-center justify-center py-32"><Loader2 className="animate-spin text-orange-400" size={28} /></div>
      ) : goals.length === 0 ? (
        <EmptyRoadmapBuilder onCreated={handleGoalCreated} />
      ) : (
        <main className="max-w-6xl mx-auto px-4 sm:px-8 py-8">
          {/* Greeting */}
          <div className="mb-8 fade-up">
            <p className="eyebrow text-orange-400">{greeting()}</p>
            <h1 className="display text-3xl sm:text-4xl mt-1.5">{firstName ? `${t('dashboard.greeting')}, ${firstName}` : t('nav.dashboard')}</h1>
          </div>

          {/* Continue learning hero */}
          {resume && (
            <section className="glass-strong rounded-3xl p-6 sm:p-7 mb-8 relative overflow-hidden fade-up" style={{ animationDelay: '60ms' }}>
              <div className="absolute -top-20 -right-10 w-64 h-64 rounded-full pointer-events-none"
                   style={{ background: 'radial-gradient(circle, rgba(255,106,0,0.16), transparent 70%)' }} />
              <div className="relative flex flex-col lg:flex-row lg:items-center gap-6 justify-between">
                <div className="min-w-0">
                  <div className="inline-flex items-center gap-1.5 eyebrow text-orange-400 mb-3">
                    <Flame size={12} /> {resume.next ? t('dashboard.continueLearning') : 'Goal complete'}
                  </div>
                  <h2 className="text-xl sm:text-2xl font-semibold tracking-tight truncate">{resume.goal.title}</h2>
                  {resume.next ? (
                    <p className="text-white/55 text-sm mt-1.5">
                      Next · <span className="text-white/80">{t('dayLearning.day')} {resume.next.day}</span> — {resume.next.title}
                    </p>
                  ) : (
                    <p className="text-white/55 text-sm mt-1.5">You&apos;ve completed every day. Revisit lessons anytime.</p>
                  )}

                  <div className="mt-4 max-w-md">
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-white/45">{resume.done} of {resume.total} days</span>
                      <span className="text-white/70 font-medium">{resume.pct}%</span>
                    </div>
                    <div className="h-2 bg-white/8 rounded-full overflow-hidden">
                      <div className="h-full bg-gradient-to-r from-amber-400 to-orange-500 rounded-full transition-all duration-700" style={{ width: `${resume.pct}%` }} />
                    </div>
                  </div>
                </div>

                <div className="flex-shrink-0 flex flex-col sm:flex-row lg:flex-col gap-2.5">
                  <Link
                    href={resume.next ? `/goals/${resume.goal.id}/day/${resume.next.day}` : `/goals/${resume.goal.id}`}
                    className="btn-primary px-6 py-3 text-sm flex items-center justify-center gap-2 group"
                  >
                    <PlayCircle size={17} />
                    {resume.next ? `${t('dashboard.resumeDay')} ${resume.next.day}` : 'Review roadmap'}
                    <ArrowRight size={16} className="group-hover:translate-x-0.5 transition-transform" />
                  </Link>
                  <div className="flex items-center gap-2">
                    <Link href={`/goals/${resume.goal.id}`} className="btn-ghost px-4 py-3 text-sm flex items-center justify-center gap-2 flex-1">
                      <BookOpen size={16} /> {t('goals.viewRoadmap')}
                    </Link>
                    <Link
                      href={`/goals/${resume.goal.id}/evaluation`}
                      className="px-4 py-3 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-sm flex items-center justify-center gap-2 transition-all"
                    >
                      <BarChart3 size={16} /> Analytics
                    </Link>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Stat strip */}
          <div className="grid grid-cols-3 gap-3 sm:gap-4 mb-10 stagger">
            {[
              { label: t('dashboard.activeGoals'), value: stats.activeGoals },
              { label: t('dashboard.completedDays'), value: `${stats.completedLessons}/${stats.totalLessons}` },
              { label: 'Overall', value: `${stats.overall}%` },
            ].map((s, i) => (
              <div key={s.label} className="glass rounded-2xl p-4 sm:p-5" style={{ ['--i' as string]: i }}>
                <div className="display text-2xl sm:text-4xl">{s.value}</div>
                <div className="eyebrow text-white/40 mt-2">{s.label}</div>
              </div>
            ))}
          </div>

          {/* Goals */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
            <div>
              <h2 className="display text-xl sm:text-2xl">{t('goals.title')}</h2>
              <p className="text-white/40 text-sm mt-1">{goals.length} {goals.length === 1 ? 'goal' : 'goals'} · {stats.completedGoals} completed</p>
            </div>
            <div className="flex items-center gap-2.5 flex-wrap">
              {roadmapAccess?.hasUnfinishedGoal && roadmapAccess.approvedRequest && (
                <span className="px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-xs flex items-center gap-1.5">
                  <CheckCircle2 size={14} /> Extra roadmap approved
                </span>
              )}
              <Link
                href="/dashboard/performance"
                className="px-4 py-2 rounded-xl bg-violet-500/15 hover:bg-violet-500/25 text-violet-300 border border-violet-500/30 text-xs sm:text-sm font-medium flex items-center gap-2 transition-all shadow-md"
              >
                <TrendingUp size={16} /> Performance
              </Link>
              <button
                onClick={openCurriculumUpload}
                className="px-4 py-2 rounded-xl bg-orange-500/15 hover:bg-orange-500/25 text-orange-300 border border-orange-500/30 text-xs sm:text-sm font-medium flex items-center gap-2 transition-all shadow-md"
              >
                {isCreationLocked ? <Lock size={15} /> : <UploadCloud size={16} />} Upload Curriculum
              </button>
              <button onClick={openNewGoal} className="btn-primary px-4 py-2 text-xs sm:text-sm flex items-center gap-2">
                {isCreationLocked ? <Lock size={15} /> : <Plus size={16} />} {isCreationLocked ? 'Request New Roadmap' : t('goals.newGoal')}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 stagger">
            {goals.map(goal => (
              <GoalCard key={goal.id} goal={goal} onDeleted={handleGoalDeleted} onMilestoneUpdated={handleMilestoneUpdated} />
            ))}
          </div>
        </main>
      )}

      {showNewGoal && <NewGoalModal onClose={closeNewGoal} onCreated={handleGoalCreated} />}
      {showCurriculumModal && (
        <CurriculumUploadModal
          onClose={() => setShowCurriculumModal(false)}
          onCreated={handleCurriculumGoalCreated}
        />
      )}
      {showLockModal && roadmapAccess && (
        <RoadmapLockModal
          access={roadmapAccess}
          onClose={() => setShowLockModal(false)}
          onSubmitted={refreshRoadmapAccess}
        />
      )}
    </div>
  )
}
