'use client'
import { useState } from 'react'
import Link from 'next/link'
import { X, Lock, ArrowRight, Clock, Send, Loader2, CheckCircle2, AlertCircle } from 'lucide-react'
import { notify } from '@/components/Toast'

export interface UnfinishedGoalSummary {
  id: string
  title: string
  status: string
  progressPct: number
}

export interface RoadmapRequestSummary {
  id: string
  requestedTitle?: string | null
  reason: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'USED'
  adminNote?: string | null
  createdAt: string
}

export interface RoadmapAccessState {
  canCreate: boolean
  hasUnfinishedGoal: boolean
  unfinishedGoals: UnfinishedGoalSummary[]
  approvedRequest: RoadmapRequestSummary | null
  pendingRequest: RoadmapRequestSummary | null
  latestRequest: RoadmapRequestSummary | null
}

export default function RoadmapLockModal({
  access,
  onClose,
  onSubmitted,
}: {
  access: RoadmapAccessState
  onClose: () => void
  onSubmitted: () => void
}) {
  const [requestedTitle, setRequestedTitle] = useState('')
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setError('')

    try {
      const res = await fetch('/api/roadmap-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestedTitle, reason }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to submit request')

      notify('Request sent to admin for review', 'success')
      onSubmitted()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit request')
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <div className="glass-strong scale-in rounded-3xl w-full max-w-lg max-h-[90vh] overflow-y-auto border border-white/12">
        <div className="flex items-center justify-between p-6 border-b border-white/8">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-orange-500/15 border border-orange-500/25 flex items-center justify-center">
              <Lock size={17} className="text-orange-400" />
            </div>
            <div>
              <h2 className="font-semibold text-sm text-white">Finish Current Roadmap First</h2>
              <p className="text-xs text-white/45">Complete your active roadmap or request admin approval</p>
            </div>
          </div>
          <button onClick={onClose} className="text-white/40 hover:text-white transition-colors">
            <X size={18} />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Unfinished Goals */}
          <div className="space-y-2.5">
            <p className="text-xs font-medium text-white/60">Your unfinished roadmap{access.unfinishedGoals.length > 1 ? 's' : ''}:</p>
            {access.unfinishedGoals.map(g => (
              <div key={g.id} className="rounded-2xl bg-white/[0.04] border border-white/10 p-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-white truncate">{g.title}</div>
                  <div className="flex items-center gap-2 mt-1.5">
                    <div className="h-1.5 flex-1 bg-white/10 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-amber-400 to-orange-500 rounded-full"
                        style={{ width: `${g.progressPct}%` }}
                      />
                    </div>
                    <span className="text-[11px] text-white/55 font-medium">{g.progressPct}%</span>
                  </div>
                </div>
                <Link
                  href={`/goals/${g.id}`}
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-xl bg-orange-500/15 hover:bg-orange-500/25 text-orange-300 border border-orange-500/25 text-xs font-medium flex items-center gap-1 flex-shrink-0 transition-colors"
                >
                  Continue <ArrowRight size={12} />
                </Link>
              </div>
            ))}
          </div>

          <div className="h-px bg-white/8" />

          {/* Pending Request */}
          {access.pendingRequest ? (
            <div className="rounded-2xl bg-amber-500/10 border border-amber-500/25 p-4 space-y-2">
              <div className="flex items-center gap-2 text-amber-300 text-xs font-semibold">
                <Clock size={14} />
                <span>Request Pending Admin Approval</span>
              </div>
              {access.pendingRequest.requestedTitle && (
                <p className="text-xs text-white/80 font-medium">
                  Requested Roadmap: {access.pendingRequest.requestedTitle}
                </p>
              )}
              <p className="text-xs text-white/60 leading-relaxed">{access.pendingRequest.reason}</p>
              <p className="text-[11px] text-white/40">
                Submitted {new Date(access.pendingRequest.createdAt).toLocaleString()}. Once approved by an admin, you can create another roadmap.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {access.latestRequest?.status === 'REJECTED' && (
                <div className="rounded-2xl bg-rose-500/10 border border-rose-500/20 p-3.5 space-y-1">
                  <div className="flex items-center gap-1.5 text-rose-300 text-xs font-semibold">
                    <AlertCircle size={13} />
                    <span>Previous Request Declined</span>
                  </div>
                  {access.latestRequest.adminNote && (
                    <p className="text-xs text-white/70">Admin note: {access.latestRequest.adminNote}</p>
                  )}
                </div>
              )}

              <div>
                <h3 className="text-xs font-semibold text-white/80 mb-1">Need another roadmap right now?</h3>
                <p className="text-xs text-white/45">
                  Send a request to the admin. Once approved, you&apos;ll unlock 1 additional roadmap slot.
                </p>
              </div>

              <div>
                <label className="block text-xs text-white/60 mb-1.5">Roadmap Topic / Title (optional)</label>
                <input
                  value={requestedTitle}
                  onChange={e => setRequestedTitle(e.target.value)}
                  placeholder="e.g. System Design Interview Prep"
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-white/25 focus:outline-none focus:border-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs text-white/60 mb-1.5">Reason for Request *</label>
                <textarea
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  rows={3}
                  required
                  minLength={5}
                  placeholder="Explain why you need to start another roadmap before finishing your current one..."
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-white/25 focus:outline-none focus:border-orange-500 resize-none"
                />
              </div>

              {error && <p className="text-rose-300 text-xs">{error}</p>}

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl text-xs text-white/60 hover:text-white hover:bg-white/5 transition-colors"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={submitting || reason.trim().length < 5}
                  className="btn-primary px-4 py-2 text-xs flex items-center gap-1.5 disabled:opacity-50"
                >
                  {submitting ? <Loader2 size={14} className="animate-spin" /> : <Send size={13} />}
                  {submitting ? 'Sending...' : 'Request Admin Approval'}
                </button>
              </div>
            </form>
          )}

          {access.approvedRequest && (
            <div className="rounded-2xl bg-emerald-500/10 border border-emerald-500/25 p-3.5 flex items-center gap-2 text-emerald-300 text-xs">
              <CheckCircle2 size={15} />
              <span>Your request has been approved! You can now start another roadmap.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
