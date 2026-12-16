import { DefaultSession } from 'next-auth'

declare module 'next-auth' {
  interface Session {
    user: {
      id: string
      language?: string
      primaryLanguage?: string | null
      role?: 'USER' | 'ADMIN'
    } & DefaultSession['user']
  }
}
