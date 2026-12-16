import type { Session } from 'next-auth'

/**
 * Resolve whether an email is configured as an application admin via ADMIN_EMAILS.
 * Supports comma-separated emails in process.env.ADMIN_EMAILS.
 */
export function isAdminEmail(email?: string | null): boolean {
  if (!email) return false
  const raw = process.env.ADMIN_EMAILS || ''
  if (!raw.trim()) return false
  const normalized = email.toLowerCase().trim()
  return raw
    .split(',')
    .map(e => e.toLowerCase().trim())
    .filter(Boolean)
    .includes(normalized)
}

export function resolveUserRole(role?: string | null, email?: string | null): 'USER' | 'ADMIN' {
  if (role === 'ADMIN' || isAdminEmail(email)) return 'ADMIN'
  return 'USER'
}

export function isAdminSession(session: Session | null | undefined): boolean {
  if (!session?.user) return false
  return resolveUserRole(session.user.role, session.user.email) === 'ADMIN'
}
