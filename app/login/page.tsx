'use client'
import { useState } from 'react'
import { signIn } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Loader2, MailCheck, ShieldAlert, ArrowLeft, RefreshCw } from 'lucide-react'
import AuthShell from '@/components/AuthShell'
import GoogleButton from '@/components/GoogleButton'
import { useTranslation } from '@/lib/LanguageContext'

export default function LoginPage() {
  const { t } = useTranslation()
  const [step, setStep] = useState<'credentials' | 'otp'>('credentials')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [otp, setOtp] = useState('')
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [locked, setLocked] = useState(false)
  const [loading, setLoading] = useState(false)
  const [resending, setResending] = useState(false)
  const router = useRouter()

  async function requestOtp(isResend = false) {
    if (isResend) setResending(true)
    else setLoading(true)
    setError('')
    setInfo('')

    try {
      const res = await fetch('/api/auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const data = await res.json()
      if (!res.ok) {
        if (res.status === 423 || data.locked) setLocked(true)
        setError(data.error || 'Could not send verification code')
        return
      }
      setLocked(false)
      setStep('otp')
      setOtp('')
      setInfo(
        isResend
          ? `A fresh 6-digit code was sent to ${email}.`
          : `We sent a 6-digit verification code to ${email}.`
      )
    } catch {
      setError('Network error while sending verification code.')
    } finally {
      setLoading(false)
      setResending(false)
    }
  }

  async function handleCredentialsSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (loading) return
    await requestOtp(false)
  }

  async function handleOtpSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (loading || locked) return
    setLoading(true)
    setError('')
    setInfo('')

    const res = await signIn('credentials', {
      email,
      password,
      otp: otp.trim(),
      redirect: false,
    })

    if (res?.ok) {
      router.push('/dashboard')
    } else {
      const msg = res?.error || 'Invalid verification code'
      if (/locked/i.test(msg)) setLocked(true)
      setError(msg)
      setLoading(false)
    }
  }

  return (
    <AuthShell
      title={step === 'otp' ? 'Verify your email' : (t('auth.loginTitle') || 'Welcome back')}
      subtitle={
        step === 'otp'
          ? 'Enter the one-time security code sent to your inbox.'
          : (t('auth.loginSubtitle') || 'Sign in to continue your learning journey.')
      }
    >
      {step === 'credentials' ? (
        <>
          <GoogleButton label={t('auth.googleBtn') || 'Continue with Google'} />
          <div className="flex items-center gap-3 my-4">
            <div className="h-px flex-1 bg-white/10" />
            <span className="eyebrow text-white/30">or</span>
            <div className="h-px flex-1 bg-white/10" />
          </div>
          <form onSubmit={handleCredentialsSubmit} className="space-y-3">
            <input
              type="email"
              value={email}
              onChange={e => { setEmail(e.target.value); setLocked(false) }}
              className="field px-4 py-2.5 text-sm"
              placeholder={t('auth.email') || 'Email address'}
              required
            />
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              className="field px-4 py-2.5 text-sm"
              placeholder={t('auth.password') || 'Password'}
              required
            />
            {error && (
              <div className={`text-xs rounded-lg px-3 py-2 flex items-start gap-2 border ${
                locked
                  ? 'text-amber-200 bg-amber-500/10 border-amber-500/25'
                  : 'text-rose-300 bg-rose-500/10 border-rose-500/20'
              }`}>
                <ShieldAlert size={14} className="flex-shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
            <button type="submit" disabled={loading || locked} className="btn-primary w-full py-2.5 flex items-center justify-center gap-2 text-sm disabled:opacity-50">
              {loading ? <><Loader2 size={15} className="animate-spin" /> Sending OTP…</> : 'Continue & Send Email OTP'}
            </button>
          </form>
        </>
      ) : (
        <form onSubmit={handleOtpSubmit} className="space-y-4">
          <div className="rounded-xl bg-orange-500/10 border border-orange-500/20 px-3.5 py-2.5 text-xs text-orange-200 flex items-start gap-2.5">
            <MailCheck size={15} className="text-orange-400 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-medium">{info || `Verification code sent to ${email}`}</p>
              <p className="text-white/55 mt-0.5">Expires in 10 minutes. Max 3 attempts before a 1-hour lock.</p>
            </div>
          </div>

          <div>
            <label className="block text-xs text-white/60 mb-1.5">6-Digit Email OTP</label>
            <input
              type="text"
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              autoFocus
              value={otp}
              onChange={e => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className="field px-4 py-3 text-center text-xl tracking-[0.35em] font-mono"
              placeholder="••••••"
              disabled={locked}
              required
            />
          </div>

          {error && (
            <div className={`text-xs rounded-lg px-3 py-2 flex items-start gap-2 border ${
              locked
                ? 'text-amber-200 bg-amber-500/10 border-amber-500/25'
                : 'text-rose-300 bg-rose-500/10 border-rose-500/20'
            }`}>
              <ShieldAlert size={14} className="flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading || locked || otp.length !== 6}
            className="btn-primary w-full py-2.5 flex items-center justify-center gap-2 text-sm disabled:opacity-50"
          >
            {loading ? <><Loader2 size={15} className="animate-spin" /> Verifying…</> : 'Verify OTP & Sign In'}
          </button>

          <div className="flex items-center justify-between text-xs pt-1">
            <button
              type="button"
              onClick={() => { setStep('credentials'); setError(''); setInfo(''); setOtp('') }}
              className="text-white/50 hover:text-white flex items-center gap-1 transition-colors"
            >
              <ArrowLeft size={13} /> Change email
            </button>
            <button
              type="button"
              onClick={() => requestOtp(true)}
              disabled={resending || locked}
              className="text-orange-400 hover:text-orange-300 flex items-center gap-1 transition-colors disabled:opacity-40"
            >
              <RefreshCw size={12} className={resending ? 'animate-spin' : ''} />
              {resending ? 'Sending…' : 'Resend OTP'}
            </button>
          </div>
        </form>
      )}

      <p className="text-center text-white/45 text-sm mt-6">
        {t('auth.noAccount') || "Don't have an account?"}{' '}
        <Link href="/register" className="text-orange-400 hover:text-orange-300 font-semibold">{t('auth.signUpLink') || 'Sign up free'}</Link>
      </p>
    </AuthShell>
  )
}
