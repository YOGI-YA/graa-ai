'use client'
import React, { createContext, useContext, useEffect, useState, useTransition, useCallback, useMemo, useRef } from 'react'
import { getLanguage, getAllowedLanguages, isLanguageAllowed, LanguageInfo, DEFAULT_LANGUAGE } from '@/lib/languages'
import { translate } from '@/lib/i18n'
import { useSession } from 'next-auth/react'
import FirstTimeLanguageModal from '@/components/FirstTimeLanguageModal'

interface LanguageContextType {
  language: string
  primaryLanguage: string | null
  allowedLanguages: LanguageInfo[]
  setLanguage: (code: string) => void
  setPrimaryLanguage: (code: string) => void
  currentLang: LanguageInfo
  isRTL: boolean
  dir: 'ltr' | 'rtl'
  t: (key: string, params?: Record<string, string | number>) => string
  isLanguageModalOpen: boolean
  openLanguageModal: () => void
  closeLanguageModal: () => void
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined)

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession()
  const [language, setLanguageState] = useState<string>(DEFAULT_LANGUAGE)
  const [primaryLanguage, setPrimaryLanguageState] = useState<string | null>(null)
  const [isLanguageModalOpen, setIsLanguageModalOpen] = useState(false)
  const [, startTransition] = useTransition()
  const syncedUserIdRef = useRef<string | null>(null)

  // Initialize from storage on mount & check for first-time prompt
  useEffect(() => {
    try {
      const stored = localStorage.getItem('graa_lang')
      const storedPrimary = localStorage.getItem('graa_primary_lang')
      const prompted = localStorage.getItem('graa_language_prompted')

      if (storedPrimary) {
        const cleanPrimary = getLanguage(storedPrimary).code
        setPrimaryLanguageState(cleanPrimary)
        const active = stored && isLanguageAllowed(stored, cleanPrimary) ? getLanguage(stored).code : cleanPrimary
        setLanguageState(active)
      } else if (stored) {
        setLanguageState(getLanguage(stored).code)
      }

      if (!prompted && !stored && !storedPrimary) {
        setIsLanguageModalOpen(true)
      }
    } catch {}
  }, [])

  // Sync with authenticated user's session & DB primaryLanguage
  useEffect(() => {
    if (status !== 'authenticated' || !session?.user?.id) return
    if (syncedUserIdRef.current === session.user.id) return
    syncedUserIdRef.current = session.user.id

    const dbPrimary = session.user.primaryLanguage ?? null
    const dbLang = session.user.language || DEFAULT_LANGUAGE

    if (dbPrimary) {
      const cleanPrimary = getLanguage(dbPrimary).code
      const activeLang = isLanguageAllowed(dbLang, cleanPrimary) ? getLanguage(dbLang).code : cleanPrimary
      setPrimaryLanguageState(cleanPrimary)
      setLanguageState(activeLang)
      try {
        localStorage.setItem('graa_primary_lang', cleanPrimary)
        localStorage.setItem('graa_lang', activeLang)
        localStorage.setItem('graa_language_prompted', 'true')
        document.cookie = `graa_lang=${encodeURIComponent(activeLang)}; path=/; max-age=31536000; SameSite=Lax`
      } catch {}
      return
    }

    // Account has no primaryLanguage stored yet: adopt browser choice if already picked, or prompt user
    try {
      const storedPrimary = localStorage.getItem('graa_primary_lang')
      const storedLang = localStorage.getItem('graa_lang')
      const candidate = storedPrimary || (dbLang !== 'en' ? dbLang : null) || (storedLang && storedLang !== 'en' ? storedLang : null)

      if (candidate) {
        const cleanPrimary = getLanguage(candidate).code
        const activeLang = storedLang && isLanguageAllowed(storedLang, cleanPrimary) ? getLanguage(storedLang).code : cleanPrimary
        setPrimaryLanguageState(cleanPrimary)
        setLanguageState(activeLang)
        localStorage.setItem('graa_primary_lang', cleanPrimary)
        localStorage.setItem('graa_lang', activeLang)
        localStorage.setItem('graa_language_prompted', 'true')
        document.cookie = `graa_lang=${encodeURIComponent(activeLang)}; path=/; max-age=31536000; SameSite=Lax`
        fetch('/api/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ primaryLanguage: cleanPrimary, language: activeLang }),
        }).catch(() => {})
      } else {
        setIsLanguageModalOpen(true)
      }
    } catch {}
  }, [session, status])

  const setPrimaryLanguage = useCallback((code: string) => {
    const langObj = getLanguage(code)
    const cleanCode = langObj.code

    startTransition(() => {
      setPrimaryLanguageState(cleanCode)
      setLanguageState(cleanCode)
    })

    try {
      localStorage.setItem('graa_primary_lang', cleanCode)
      localStorage.setItem('graa_lang', cleanCode)
      localStorage.setItem('graa_language_prompted', 'true')
      document.cookie = `graa_lang=${encodeURIComponent(cleanCode)}; path=/; max-age=31536000; SameSite=Lax`
      document.documentElement.dir = langObj.dir
      document.documentElement.lang = cleanCode

      if (session?.user) {
        fetch('/api/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ primaryLanguage: cleanCode, language: cleanCode }),
        }).catch(() => {})
      }
    } catch {}
  }, [session])

  const setLanguage = useCallback((code: string) => {
    const requested = getLanguage(code).code
    const cleanCode = primaryLanguage && !isLanguageAllowed(requested, primaryLanguage)
      ? getLanguage(primaryLanguage).code
      : requested
    const langObj = getLanguage(cleanCode)

    startTransition(() => {
      setLanguageState(cleanCode)
    })

    try {
      localStorage.setItem('graa_lang', cleanCode)
      localStorage.setItem('graa_language_prompted', 'true')
      document.cookie = `graa_lang=${encodeURIComponent(cleanCode)}; path=/; max-age=31536000; SameSite=Lax`
      document.documentElement.dir = langObj.dir
      document.documentElement.lang = cleanCode

      if (session?.user) {
        fetch('/api/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ language: cleanCode }),
        }).catch(() => {})
      }
    } catch {}
  }, [primaryLanguage, session])

  const openLanguageModal = useCallback(() => {
    setIsLanguageModalOpen(true)
  }, [])

  const closeLanguageModal = useCallback(() => {
    try {
      localStorage.setItem('graa_language_prompted', 'true')
    } catch {}
    setIsLanguageModalOpen(false)
  }, [])

  useEffect(() => {
    const langObj = getLanguage(language)
    document.documentElement.dir = langObj.dir
    document.documentElement.lang = langObj.code
  }, [language])

  const allowedLanguages = useMemo(() => getAllowedLanguages(primaryLanguage), [primaryLanguage])
  const currentLang = getLanguage(language)
  const isRTL = currentLang.dir === 'rtl'

  const t = useCallback(
    (key: string, params?: Record<string, string | number>) => {
      return translate(language, key, params)
    },
    [language]
  )

  return (
    <LanguageContext.Provider
      value={{
        language,
        primaryLanguage,
        allowedLanguages,
        setLanguage,
        setPrimaryLanguage,
        currentLang,
        isRTL,
        dir: currentLang.dir,
        t,
        isLanguageModalOpen,
        openLanguageModal,
        closeLanguageModal,
      }}
    >
      {children}
      <FirstTimeLanguageModal
        isOpen={isLanguageModalOpen}
        onClose={closeLanguageModal}
      />
    </LanguageContext.Provider>
  )
}

export function useTranslation() {
  const context = useContext(LanguageContext)
  if (!context) {
    const fallbackLang = getLanguage(DEFAULT_LANGUAGE)
    return {
      language: DEFAULT_LANGUAGE,
      primaryLanguage: null,
      allowedLanguages: getAllowedLanguages(null),
      setLanguage: () => {},
      setPrimaryLanguage: () => {},
      currentLang: fallbackLang,
      isRTL: false,
      dir: 'ltr' as const,
      t: (key: string, params?: Record<string, string | number>) => translate(DEFAULT_LANGUAGE, key, params),
      isLanguageModalOpen: false,
      openLanguageModal: () => {},
      closeLanguageModal: () => {},
    }
  }
  return context
}
