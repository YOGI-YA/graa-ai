'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import { ShieldCheck, Loader2, CheckCircle2, XCircle, Clock, User, BookOpen, RefreshCw } from 'lucide-react'
import AppNav from '@/components/AppNav'
import { notify } from '@/components/Toast'

interface AdminRequestItem {
  id: string
  userId: string
  requestedTitle: string | null
  reason: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'USED'
  adminNote: string | null
  reviewedBy: string | null
  reviewedAt: string | null
  createdAt: string
  user: {
    id: string
    name: string
    email: string
    language: string
    primaryLanguage: string | null
    totalGoals: number
    unfinishedGoals: Array<{
      id: string
      title: string
      status: string
      progressPct: number
    }>
  }
}

const STATUS_BADGE: Record<string, string> = {
  PENDING: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
  APPROVED: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
  REJECTED: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
  USED: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30',
}

export default function AdminPage() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const [requests, setRequests] = useState<AdminRequestItem[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>('PENDING')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [processingId, setProcessingId] = useState<string | null>(null)
  const [error, setError] = useState('')

  const isAdmin = session?.user?.role === 'ADMIN'

  useEffect(() => {
    if (status === 'unauthenticated') router.push('/login')
    else if (status === 'authenticated' && !isAdmin) router.push('/dashboard')
  }, [status, isAdmin, router])

  const loadRequests = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/digital/icfai/admin/roadmap-requests')
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to load requests')
      setRequests(data.requests || [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load requests')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (status !== 'authenticated' || !isAdmin) return
    let active = true
    fetch('/api/digital/icfai/admin/roadmap-requests')
      .then(async res => {
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Failed to load requests')
        if (active) setRequests(data.requests || [])
      })
      .catch(err => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load requests')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [status, isAdmin])

  const handleAction = async (requestId: string, action: 'APPROVE' | 'REJECT') => {
    setProcessingId(requestId)
    try {
      const res = await fetch('/api/digital/icfai/admin/roadmap-requests', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId,
          action,
          adminNote: notes[requestId] || '',
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to update request')

      notify(action === 'APPROVE' ? 'Request approved' : 'Request rejected', 'success')
      await loadRequests()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Action failed', 'error')
    } finally {
      setProcessingId(null)
    }
  }

  const counts = useMemo(() => ({
    PENDING: requests.filter(r => r.status === 'PENDING').length,
    APPROVED: requests.filter(r => r.status === 'APPROVED' || r.status === 'USED').length,
    REJECTED: requests.filter(r => r.status === 'REJECTED').length,
    ALL: requests.length,
  }), [requests])

  const filtered = useMemo(() => {
    if (filter === 'ALL') return requests
    if (filter === 'APPROVED') return requests.filter(r => r.status === 'APPROVED' || r.status === 'USED')
    return requests.filter(r => r.status === filter)
  }, [requests, filter])

  const firstName = session?.user?.name?.split(' ')[0] ?? ''

  if (status === 'loading' || (status === 'authenticated' && !isAdmin)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="animate-spin text-orange-400" size={32} />
      </div>
    )
  }

  return (
    <div className="min-h-screen text-white">
      <AppNav firstName={firstName} />
      <main className="max-w-5xl mx-auto px-4 sm:px-8 py-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
          <div>
            <div className="inline-flex items-center gap-1.5 eyebrow text-orange-400 mb-2">
              <ShieldCheck size={13} /> Admin Console
            </div>
            <h1 className="display text-3xl sm:text-4xl">Roadmap Approval Requests</h1>
            <p className="text-white/50 text-sm mt-1">
              Review learner requests to start an additional roadmap before completing their current one.
            </p>
          </div>
          <button
            onClick={loadRequests}
            disabled={loading}
            className="btn-ghost px-4 py-2 text-xs flex items-center gap-2 self-start sm:self-auto"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>

        {/* Filter Tabs */}
        <div className="flex items-center gap-2 mb-6 flex-wrap">
          {(['PENDING', 'APPROVED', 'REJECTED', 'ALL'] as const).map(tab => (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-medium border transition-all ${
                filter === tab
                  ? 'bg-orange-500/20 text-orange-200 border-orange-500/40'
                  : 'bg-white/[0.03] text-white/55 border-white/10 hover:text-white'
              }`}
            >
              {tab === 'PENDING' ? 'Pending' : tab === 'APPROVED' ? 'Approved / Used' : tab === 'REJECTED' ? 'Rejected' : 'All'} ({counts[tab]})
            </button>
          ))}
        </div>

        {error && (
          <div className="glass rounded-2xl p-4 text-rose-300 text-xs mb-6 border border-rose-500/20">
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="animate-spin text-orange-400" size={28} />
          </div>
        ) : filtered.length === 0 ? (
          <div className="glass rounded-3xl p-12 text-center">
            <Clock size={26} className="text-white/25 mx-auto mb-3" />
            <h2 className="text-lg font-semibold">No {filter === 'ALL' ? '' : filter.toLowerCase()} requests</h2>
            <p className="text-white/45 text-xs mt-1">Learner roadmap requests will appear here when submitted.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {filtered.map(req => (
              <div key={req.id} className="glass rounded-2xl p-5 sm:p-6 border border-white/10 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-orange-500/15 border border-orange-500/25 flex items-center justify-center flex-shrink-0">
                      <User size={16} className="text-orange-400" />
                    </div>
                    <div>
                      <div className="font-semibold text-sm text-white">{req.user.name}</div>
                      <div className="text-xs text-white/45">{req.user.email}</div>
                      <div className="text-[11px] text-white/35 mt-0.5">
                        Requested {new Date(req.createdAt).toLocaleString()}
                      </div>
                    </div>
                  </div>
                  <span className={`text-[11px] px-2.5 py-0.5 rounded-full border font-medium self-start ${STATUS_BADGE[req.status] || ''}`}>
                    {req.status}
                  </span>
                </div>

                {req.requestedTitle && (
                  <div className="text-xs text-orange-200 bg-orange-500/10 border border-orange-500/20 rounded-xl px-3.5 py-2">
                    <span className="text-white/50">Requested Roadmap: </span>
                    <span className="font-semibold">{req.requestedTitle}</span>
                  </div>
                )}

                <div className="text-sm text-white/80 bg-white/[0.03] border border-white/8 rounded-xl p-3.5 leading-relaxed">
                  {req.reason}
                </div>

                {req.user.unfinishedGoals.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-white/45 flex items-center gap-1.5">
                      <BookOpen size={12} /> Active unfinished roadmap(s):
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {req.user.unfinishedGoals.map(g => (
                        <div key={g.id} className="rounded-xl bg-black/30 border border-white/8 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                          <span className="truncate text-white/75">{g.title}</span>
                          <span className="text-orange-300 font-medium flex-shrink-0">{g.progressPct}%</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {req.status === 'PENDING' ? (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-2 border-t border-white/8">
                    <input
                      value={notes[req.id] || ''}
                      onChange={e => setNotes(prev => ({ ...prev, [req.id]: e.target.value }))}
                      placeholder="Optional admin note..."
                      className="flex-1 bg-white/5 border border-white/10 rounded-xl px-3.5 py-2 text-xs text-white placeholder-white/30 focus:outline-none focus:border-orange-500"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleAction(req.id, 'REJECT')}
                        disabled={processingId === req.id}
                        className="px-4 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/30 text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <XCircle size={14} /> Reject
                      </button>
                      <button
                        onClick={() => handleAction(req.id, 'APPROVE')}
                        disabled={processingId === req.id}
                        className="px-4 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/35 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {processingId === req.id ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                        Approve
                      </button>
                    </div>
                  </div>
                ) : (
                  req.adminNote && (
                    <div className="text-xs text-white/55 pt-2 border-t border-white/8">
                      Admin note: <span className="text-white/80">{req.adminNote}</span>
                    </div>
                  )
                )}
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  )
}
