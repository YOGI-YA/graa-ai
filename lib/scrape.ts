import axios from 'axios'
import * as cheerio from 'cheerio'
import { getLanguage } from './languages'
import { verifyAndSelectBestVideo, VideoCandidateInfo } from './groq'
import { logger } from './logger'

// 100% free, no API keys: DuckDuckGo HTML for web search, YouTube results page +
// oEmbed for a tutorial video, and a lightweight readability pass for article text.

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

export interface WebResult {
  title: string
  url: string
  snippet: string
  source: string
}

export interface VideoResult {
  title: string
  url: string
  videoId: string
  thumbnail: string
  channel?: string
}

export interface SearchVideoContext {
  goalTitle?: string
  phase?: string
  category?: string
  description?: string
  language?: string
  strictLanguage?: boolean
}

export interface GatherSourcesOptions {
  goalTitle?: string
  phase?: string
  category?: string
  description?: string
  language?: string
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** DuckDuckGo redirects results through /l/?uddg=… — unwrap to the real URL. */
function unwrapDuckUrl(href: string): string {
  try {
    if (href.startsWith('//')) href = `https:${href}`
    const u = new URL(href, 'https://duckduckgo.com')
    const uddg = u.searchParams.get('uddg')
    return uddg ? decodeURIComponent(uddg) : href
  } catch {
    return href
  }
}

export async function searchWeb(query: string, limit = 5): Promise<WebResult[]> {
  try {
    const res = await axios.get('https://html.duckduckgo.com/html/', {
      params: { q: query },
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      timeout: 12000,
    })

    const $ = cheerio.load(res.data as string)
    const results: WebResult[] = []

    $('.result').each((_, el) => {
      if (results.length >= limit) return
      const anchor = $(el).find('a.result__a').first()
      const title = anchor.text().trim()
      const rawHref = anchor.attr('href') || ''
      const url = unwrapDuckUrl(rawHref)
      if (!title || !url || !url.startsWith('http')) return
      const snippet = $(el).find('.result__snippet').first().text().trim()
      results.push({ title, url, snippet, source: hostnameOf(url) })
    })

    return results
  } catch (error) {
    logger.error('SCRAPE_WEB', 'searchWeb failed for query', { query, error: String(error) })
    return []
  }
}

/** Fetch a page and extract clean, readable text (truncated to maxChars). */
export async function fetchReadable(url: string, maxChars = 3500): Promise<string> {
  try {
    const res = await axios.get(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      timeout: 12000,
      maxContentLength: 5_000_000,
      responseType: 'text',
    })

    const $ = cheerio.load(res.data as string)
    $('script, style, nav, header, footer, noscript, iframe, svg, form, aside').remove()

    const main = $('main').text() || $('article').text() || $('body').text()
    const text = main.replace(/\s+/g, ' ').trim()
    return text.slice(0, maxChars)
  } catch (error) {
    logger.warn('SCRAPE_DOC', 'fetchReadable failed for url', { url, error: String(error) })
    return ''
  }
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'and', 'with', 'how', 'your', 'you',
  'learn', 'tutorial', 'guide', 'course', 'day', 'video', 'watch', 'lecture', 'full',
  'का', 'की', 'के', 'में', 'पर', 'और', 'से', 'को', 'है', 'हैं', 'क्या', 'कैसे', 'एक'
])

function extractKeywords(text: string): string[] {
  // Support Unicode letters & numbers across scripts (Devanagari, Tamil, Latin, etc.)
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []
  return words.filter(w => w.length > 2 && !STOPWORDS.has(w))
}

interface RawCandidate {
  videoId: string
  title: string
  durationSec: number
  views: number
  channel?: string
  snippet?: string
}

function parseDuration(text?: string): number {
  if (!text) return 0
  const parts = text.split(':').map(Number)
  if (parts.some(isNaN)) return 0
  return parts.reduce((acc, n) => acc * 60 + n, 0)
}

function cleanTopicForSearch(topic: string): string {
  return topic
    .replace(/^(day|week|module|unit|phase|chapter|lesson)\s*\d+\s*[:\-–—.]\s*/i, '')
    .replace(/[^\p{L}\p{N}\s+#./-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractConciseSubject(goalTitle: string, category: string): string {
  const cleaned = goalTitle
    .replace(/\.(pdf|docx?|txt|md)$/i, '')
    .replace(/\b[A-Z]{2,5}[-_\s]?\d{2,4}[A-Z]?\b/g, ' ')
    .replace(/\b(syllabus|curriculum|roadmap|complete|comprehensive|mastery|course|semester|sem|unit|module|b\.?tech|m\.?tech|bca|mca|bsc|msc|year|part)\b/gi, ' ')
    .replace(/\b\d+\s*(days?|weeks?|months?)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s+#./-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const words = cleaned.split(/\s+/).filter(Boolean).slice(0, 4).join(' ')
  return words || category.trim()
}

function scoreCandidateForRanking(
  c: RawCandidate,
  cleanTopic: string,
  conciseSubject: string
): number {
  const titleLower = c.title.toLowerCase()
  const topicLower = cleanTopic.toLowerCase()
  const combinedText = `${c.title} ${c.snippet || ''}`

  const topicKeywords = extractKeywords(cleanTopic)
  const textKeywords = new Set(extractKeywords(combinedText))
  const overlapCount = topicKeywords.filter(w => textKeywords.has(w)).length
  const topicCoverage = topicKeywords.length > 0 ? overlapCount / topicKeywords.length : 0

  const exactPhraseBonus = topicLower.length >= 4 && titleLower.includes(topicLower) ? 10 : 0

  const subjectKeywords = extractKeywords(conciseSubject)
  const subjectHits = subjectKeywords.filter(w => textKeywords.has(w)).length
  const subjectBonus = subjectKeywords.length > 0 ? (subjectHits / subjectKeywords.length) * 2.0 : 0

  const isOverviewTopic = /\b(overview|introduction|intro|basics|fundamentals|getting started|full course|summary)\b/i.test(cleanTopic)
  const isMegaCompilation = /\b(one shot|oneshot|full course|complete course|complete syllabus|marathon|in 1 video|in one video)\b/i.test(c.title)
  const compilationPenalty = !isOverviewTopic && isMegaCompilation ? -3.0 : 0

  const dur = c.durationSec
  const durationScore =
    dur === 0 ? 0.2
      : dur < 90 ? -6.0
      : dur <= 240 ? 0.5
      : dur <= 2700 ? 1.8
      : dur <= 5400 ? 0.6
      : (!isOverviewTopic ? -2.0 : 0.4)

  const viewBonus = c.views > 0 ? Math.min(1.5, Math.log10(c.views + 1) / 5) : 0

  return exactPhraseBonus + topicCoverage * 6.0 + subjectBonus + durationScore + viewBonus + compilationPenalty
}

function extractRunsText(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const n = node as { simpleText?: string; runs?: Array<{ text?: string }> }
  if (typeof n.simpleText === 'string') return n.simpleText.trim()
  if (Array.isArray(n.runs)) return n.runs.map(r => r?.text || '').join('').trim()
  return ''
}

function collectVideoRenderers(node: unknown, out: RawCandidate[], seen: Set<string>, maxResults: number) {
  if (!node || typeof node !== 'object' || out.length >= maxResults) return
  if (Array.isArray(node)) {
    for (const item of node) {
      if (out.length >= maxResults) break
      collectVideoRenderers(item, out, seen, maxResults)
    }
    return
  }

  const obj = node as Record<string, unknown>
  if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
    const vr = obj.videoRenderer as Record<string, unknown>
    const videoId = typeof vr.videoId === 'string' ? vr.videoId : ''
    const title = extractRunsText(vr.title)
    if (videoId && title && !seen.has(videoId)) {
      const lengthText = extractRunsText(vr.lengthText)
      const durationSec = parseDuration(lengthText)
      const isShort = /#shorts\b/i.test(title) || (durationSec > 0 && durationSec < 60)
      const isLive = !lengthText && /LIVE/i.test(extractRunsText(vr.thumbnailOverlays))
      if (!isShort && !isLive) {
        seen.add(videoId)
        const channel = extractRunsText(vr.ownerText) || extractRunsText(vr.longBylineText) || extractRunsText(vr.shortBylineText) || undefined
        const viewsText = extractRunsText(vr.viewCountText)
        const views = viewsText ? parseInt(viewsText.replace(/[^0-9]/g, ''), 10) || 0 : 0
        const detailedSnippets = Array.isArray(vr.detailedMetadataSnippets)
          ? vr.detailedMetadataSnippets
              .map(s => extractRunsText((s as Record<string, unknown>)?.snippetText))
              .filter(Boolean)
              .join(' ')
          : ''
        const snippet = detailedSnippets || extractRunsText(vr.descriptionSnippet) || undefined

        out.push({ videoId, title, durationSec, views, channel, snippet })
      }
    }
  }

  for (const val of Object.values(obj)) {
    if (out.length >= maxResults) break
    if (val && typeof val === 'object') {
      collectVideoRenderers(val, out, seen, maxResults)
    }
  }
}

/**
 * Extract channel name from a YouTube HTML snippet surrounding a videoRenderer.
 * Looks for "ownerText" or "longBylineText" patterns.
 */
function extractChannelFromSnippet(snippet: string): string | undefined {
  // Pattern 1: ownerText → runs → text
  const ownerMatch = snippet.match(/"ownerText":\{"runs":\[\{"text":"([^"]+)"/)
  if (ownerMatch?.[1]) return ownerMatch[1].replace(/\\u0026/g, '&').replace(/\\"/g, '"')
  // Pattern 2: longBylineText → runs → text
  const bylineMatch = snippet.match(/"longBylineText":\{"runs":\[\{"text":"([^"]+)"/)
  if (bylineMatch?.[1]) return bylineMatch[1].replace(/\\u0026/g, '&').replace(/\\"/g, '"')
  // Pattern 3: shortBylineText
  const shortMatch = snippet.match(/"shortBylineText":\{"runs":\[\{"text":"([^"]+)"/)
  if (shortMatch?.[1]) return shortMatch[1].replace(/\\u0026/g, '&').replace(/\\"/g, '"')
  return undefined
}

async function fetchYouTubeCandidates(query: string, maxResults = 10): Promise<RawCandidate[]> {
  try {
    const res = await axios.get('https://www.youtube.com/results', {
      params: { search_query: query, sp: 'EgIQAQ%3D%3D' }, // Video only
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      timeout: 12000,
      responseType: 'text',
    })
    const html = res.data as string

    // 1. Prefer structured ytInitialData JSON extraction for accurate title, channel, duration & snippet
    const seen = new Set<string>()
    const candidates: RawCandidate[] = []
    const jsonMatch =
      html.match(/var\s+ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/) ||
      html.match(/window\["ytInitialData"\]\s*=\s*(\{[\s\S]*?\});/)
    if (jsonMatch?.[1]) {
      try {
        const parsed = JSON.parse(jsonMatch[1])
        collectVideoRenderers(parsed, candidates, seen, maxResults)
      } catch {
        // fall through to regex parser
      }
    }

    if (candidates.length > 0) {
      return candidates
    }

    // 2. Regex fallback if ytInitialData wasn't matched
    const re = /"videoId":"([a-zA-Z0-9_-]{11})"[\s\S]{0,900}?"title":\{"runs":\[\{"text":"([^"]+)"[\s\S]{0,600}?(?:"lengthText":\{[^}]*?"simpleText":"([0-9:]+)")?[\s\S]{0,400}?(?:"viewCountText":\{[^}]*?"simpleText":"([^"]*)")?/g

    let m: RegExpExecArray | null
    while ((m = re.exec(html)) && candidates.length < maxResults) {
      const [fullMatch, videoId, rawTitle, lengthText, viewsText] = m
      if (seen.has(videoId)) continue
      const durationSec = parseDuration(lengthText)
      const title = rawTitle.replace(/\\u0026/g, '&').replace(/\\"/g, '"')
      if (/#shorts\b/i.test(title) || (durationSec > 0 && durationSec < 60)) continue
      seen.add(videoId)
      const contextStart = Math.max(0, m.index - 200)
      const contextEnd = Math.min(html.length, m.index + fullMatch.length + 800)
      const context = html.slice(contextStart, contextEnd)
      const channel = extractChannelFromSnippet(context)
      candidates.push({
        videoId,
        title,
        durationSec,
        views: viewsText ? parseInt(viewsText.replace(/[^0-9]/g, ''), 10) || 0 : 0,
        channel,
      })
    }

    if (candidates.length === 0) {
      const simpleRe = /"videoId":"([a-zA-Z0-9_-]{11})"[\s\S]{0,600}?"title":\{"runs":\[\{"text":"([^"]+)"/g
      let sm: RegExpExecArray | null
      while ((sm = simpleRe.exec(html)) && candidates.length < maxResults) {
        const [, videoId, rawTitle] = sm
        if (seen.has(videoId)) continue
        seen.add(videoId)
        candidates.push({
          videoId,
          title: rawTitle.replace(/\\u0026/g, '&').replace(/\\"/g, '"'),
          durationSec: 0,
          views: 0,
        })
      }
    }

    return candidates
  } catch (error) {
    logger.warn('SCRAPE_YT', 'fetchYouTubeCandidates failed for query', { query, error: String(error) })
    return []
  }
}


/**
 * Identify known off-topic clash words when studying Technology/Programming topics.
 * e.g., Cloud Computing != Weather clouds / UPSC geography rainfall / IAS lectures.
 */
function isKnownClash(category: string, goalTitle: string, videoTitle: string): boolean {
  const combined = `${category} ${goalTitle}`.toLowerCase()
  const vt = videoTitle.toLowerCase()

  const isTechOrCS = /cloud|programming|coding|software|web|data|devops|aws|azure|database|python|javascript|typescript|java|react|rust|golang|c\+\+/i.test(combined)
  if (isTechOrCS) {
    if (/\b(upsc|ias|geography|ncert|rainfall|rainfalls|monsoon|cumulus|stratus|types of rain|atmosphere|civil services|gk in hindi|reaction video|try not to laugh|minecraft|gameplay|walkthrough|let's play)\b/i.test(vt)) {
      return true
    }
  }
  return false
}

/**
 * Intelligent YouTube tutorial finder with:
 * 1. Cleaned, roadmap-anchored multi-query generation
 * 2. Multi-candidate harvesting with description snippets
 * 3. AI verification & strict language/topic matching
 * 4. Heuristic fallback with strict keyword relevance threshold (never returning off-topic videos)
 */
export async function searchYouTube(
  topic: string,
  context: SearchVideoContext = {}
): Promise<VideoResult | null> {
  const { goalTitle = '', phase = '', category = '', description = '', language = 'en', strictLanguage } = context
  const lang = getLanguage(language)
  const cleanTopic = cleanTopicForSearch(topic) || topic.trim()
  const isRegional = Boolean(language && language !== 'en')
  const enforceStrictLang = strictLanguage ?? isRegional
  const conciseSubject = extractConciseSubject(goalTitle, category)
  const needsSubjectAnchor = Boolean(
    conciseSubject && !cleanTopic.toLowerCase().includes(conciseSubject.toLowerCase())
  )

  // 1. Build targeted search queries centered on the exact curriculum lesson title
  const queries: string[] = []
  if (isRegional) {
    queries.push(`"${cleanTopic}" in ${lang.name} tutorial`)
    if (needsSubjectAnchor) {
      queries.push(`${conciseSubject} ${cleanTopic} ${lang.name} tutorial`)
    }
    queries.push(`${cleanTopic} ${lang.name} explained`)
    if (lang.nativeName && lang.nativeName !== lang.name) {
      queries.push(`${cleanTopic} ${lang.nativeName} tutorial`)
    }
  } else {
    if (needsSubjectAnchor) {
      queries.push(`"${cleanTopic}" ${conciseSubject} tutorial`)
      queries.push(`${conciseSubject} ${cleanTopic} explained`)
    } else {
      queries.push(`"${cleanTopic}" tutorial`)
    }
    queries.push(`${cleanTopic} explained tutorial`)
    queries.push(`${cleanTopic} ${category || ''} tutorial`.trim())
  }

  const uniqueQueries = Array.from(new Set(queries.map(q => q.replace(/\s+/g, ' ').trim()))).slice(0, 4)
  logger.info('SCRAPE_YT', 'Searching YouTube with contextual queries', { queries: uniqueQueries, language, enforceStrictLang })

  // 2. Fetch candidates from queries in parallel and pre-rank by exact topic match + quality
  const candidateLists = await Promise.all(uniqueQueries.map(q => fetchYouTubeCandidates(q, 10)))
  const seenIds = new Set<string>()
  const rawCandidates: RawCandidate[] = []

  for (const list of candidateLists) {
    for (const c of list) {
      if (!seenIds.has(c.videoId) && !isKnownClash(category, goalTitle, c.title)) {
        seenIds.add(c.videoId)
        rawCandidates.push(c)
      }
    }
  }

  if (rawCandidates.length === 0) {
    logger.warn('SCRAPE_YT', 'No YouTube candidates found for queries', { queries: uniqueQueries })
    return null
  }

  // Sort candidates so the best exact-title matches across ALL queries reach the AI judge
  const rankedCandidates = [...rawCandidates].sort(
    (a, b) => scoreCandidateForRanking(b, cleanTopic, conciseSubject) - scoreCandidateForRanking(a, cleanTopic, conciseSubject)
  )

  // 3. AI Verification & Comparison (Groq / LLM Judge)
  try {
    const topForJudge = rankedCandidates.slice(0, 15)
    const candidateInfos: VideoCandidateInfo[] = topForJudge.map((c, idx) => ({
      id: idx + 1,
      videoId: c.videoId,
      title: c.title,
      durationSec: c.durationSec,
      views: c.views,
      channel: c.channel,
      snippet: c.snippet,
    }))

    const decision = await verifyAndSelectBestVideo(
      conciseSubject || goalTitle || cleanTopic,
      category,
      cleanTopic,
      description,
      candidateInfos,
      language,
      { phase, strictLanguage: enforceStrictLang }
    )

    if (decision && decision.selectedIndex >= 0 && decision.selectedIndex < topForJudge.length) {
      const selected = topForJudge[decision.selectedIndex]
      logger.info('SCRAPE_YT', 'AI Verifier selected video', {
        title: selected.title,
        videoId: selected.videoId,
        reason: decision.reason,
        language,
      })

      return await formatVideoResult(selected)
    } else if (decision && decision.selectedIndex === -1) {
      logger.warn('SCRAPE_YT', 'AI Verifier rejected all candidates', {
        reason: decision.reason,
        candidatesCount: rankedCandidates.length,
        language,
        enforceStrictLang,
      })
      // If strict regional language search found no true match in that language, do NOT return a fake or English video
      if (enforceStrictLang) {
        return null
      }
      // For English/global search, try one broader verified query using core keywords before giving up
      const coreKeywords = extractKeywords(`${conciseSubject} ${cleanTopic}`).slice(0, 5).join(' ')
      if (coreKeywords) {
        const retryCandidates = (await fetchYouTubeCandidates(`${coreKeywords} tutorial`, 8))
          .filter(c => !seenIds.has(c.videoId) && !isKnownClash(category, goalTitle, c.title))
          .sort((a, b) => scoreCandidateForRanking(b, cleanTopic, conciseSubject) - scoreCandidateForRanking(a, cleanTopic, conciseSubject))
        if (retryCandidates.length > 0) {
          const retryDecision = await verifyAndSelectBestVideo(
            conciseSubject || goalTitle || cleanTopic,
            category,
            cleanTopic,
            description,
            retryCandidates.map((c, idx) => ({
              id: idx + 1,
              videoId: c.videoId,
              title: c.title,
              durationSec: c.durationSec,
              views: c.views,
              channel: c.channel,
              snippet: c.snippet,
            })),
            language,
            { phase, strictLanguage: false }
          )
          if (retryDecision && retryDecision.selectedIndex >= 0 && retryDecision.selectedIndex < retryCandidates.length) {
            return await formatVideoResult(retryCandidates[retryDecision.selectedIndex])
          }
        }
      }
      return null
    }
  } catch (err) {
    logger.warn('SCRAPE_YT', 'AI Video verification fell back to heuristic scoring', { err: String(err) })
  }

  // 4. Heuristic Fallback (only when AI verifier itself failed/timed out, never when AI rejected all)
  const topicKeywords = extractKeywords(cleanTopic)
  const scored = rankedCandidates
    .map(c => {
      const titleWords = new Set(extractKeywords(`${c.title} ${c.snippet || ''}`))
      const topicOverlap = topicKeywords.filter(w => titleWords.has(w)).length
      const topicRelevance = topicKeywords.length ? topicOverlap / topicKeywords.length : 0

      const langHintOk = !enforceStrictLang || new RegExp(`\\b${lang.name}\\b|${lang.nativeName}`, 'i').test(`${c.title} ${c.channel || ''} ${c.snippet || ''}`)
      if (!langHintOk || topicRelevance < 0.35) {
        return { c, score: -10 }
      }

      return { c, score: scoreCandidateForRanking(c, cleanTopic, conciseSubject) }
    })
    .sort((a, b) => b.score - a.score)

  const topScored = scored[0]
  if (!topScored || topScored.score < 2.0) {
    logger.warn('SCRAPE_YT', 'All candidates failed minimum heuristic threshold', { topic, language })
    return null
  }

  return await formatVideoResult(topScored.c)
}

async function formatVideoResult(candidate: RawCandidate): Promise<VideoResult> {
  const url = `https://www.youtube.com/watch?v=${candidate.videoId}`
  let title = candidate.title
  let channel = candidate.channel

  try {
    const oembed = await axios.get('https://www.youtube.com/oembed', {
      params: { url, format: 'json' },
      timeout: 6000,
    })
    const data = oembed.data as { title?: string; author_name?: string }
    title = data.title || title
    channel = data.author_name || channel
  } catch {
    // best effort oembed
  }

  return {
    videoId: candidate.videoId,
    url,
    title,
    channel,
    thumbnail: `https://i.ytimg.com/vi/${candidate.videoId}/hqdefault.jpg`,
  }
}

export interface DualVideoResult {
  global: VideoResult | null
  localized: VideoResult | null
  activeType?: 'global' | 'localized'
  // Backward compatibility fields
  title: string
  url: string
  videoId: string
  thumbnail: string
  channel?: string
}

/**
 * Find TWO high-quality video options for a topic:
 * 1. Global / English authoritative master tutorial
 * 2. Language-specific tutorial in the learner's chosen language (e.g., Hindi, Telugu, Spanish, etc.)
 */
export async function searchDualYouTube(
  topic: string,
  context: SearchVideoContext = {}
): Promise<DualVideoResult | null> {
  const { goalTitle = '', phase = '', category = '', description = '', language = 'en' } = context
  const isRegional = Boolean(language && language !== 'en')

  // 1. Fetch best authoritative English/global video for the exact topic + roadmap
  const globalPromise = searchYouTube(topic, {
    goalTitle,
    phase,
    category,
    description,
    language: 'en',
    strictLanguage: false,
  })

  // 2. Only search for a localized video if the learner wants a non-English language.
  //    Strict language verification ensures we never return a mismatched or English video disguised as localized;
  //    if none exists in that language, localizedVid is null and we fall back to the best global video.
  const localizedPromise = isRegional
    ? searchYouTube(topic, {
        goalTitle,
        phase,
        category,
        description,
        language,
        strictLanguage: true,
      })
    : Promise.resolve(null)

  const [globalVid, localizedVid] = await Promise.all([globalPromise, localizedPromise])

  if (!globalVid && !localizedVid) return null

  // If a localized video wasn't found in that specific language, automatically serve the best video (globalVid)
  const primary = (isRegional && localizedVid) ? localizedVid : (globalVid || localizedVid!)
  const activeType: 'global' | 'localized' = (isRegional && localizedVid) ? 'localized' : 'global'

  return {
    global: globalVid,
    localized: localizedVid,
    activeType,
    title: primary.title,
    url: primary.url,
    videoId: primary.videoId,
    thumbnail: primary.thumbnail,
    channel: primary.channel,
  }
}

export interface ScrapedSources {
  video: DualVideoResult | VideoResult | null
  docs: WebResult[]
  snippets: { source: string; text: string }[]
}

/**
 * Gather raw sources for a day's topic: verified dual video options (global + language-specific),
 * documentation links, and extracted text of the top docs for AI lesson grounding.
 */
export async function gatherSources(
  topic: string,
  options: GatherSourcesOptions = {}
): Promise<ScrapedSources> {
  const { goalTitle = '', phase = '', category = '', description = '', language = 'en' } = options
  const base = cleanTopicForSearch(topic) || topic.trim()

  // Clean Web search query with disambiguator
  const webQuery = goalTitle && !base.toLowerCase().includes(goalTitle.toLowerCase())
    ? `${goalTitle} ${base} tutorial`
    : `${base} ${category || 'tutorial'}`

  const [docs, video] = await Promise.all([
    searchWeb(`${webQuery.trim()}`, 5),
    searchDualYouTube(topic.trim(), { goalTitle, phase, category, description, language }),
  ])

  // Read the top 2 docs in parallel to build grounding snippets.
  const topDocs = docs.slice(0, 2)
  const texts = await Promise.all(topDocs.map(d => fetchReadable(d.url)))
  const snippets = topDocs
    .map((d, i) => ({ source: d.source, text: texts[i] }))
    .filter(s => s.text.length > 100)

  return { video, docs, snippets }
}

