// Shared with server-side dictionary tooling (app/api/admin/dictionary-feedback)
// so a name is normalized identically everywhere it's compared.
export function normalizeName(name: string): string {
  return (name || "")
    .toString()
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z\-\s']/g, "")
    .trim()
}

// The forms of a normalized name to look up in the dictionary: the whole name, each
// space-separated word and each part of a hyphenated name, so "jean-baptiste" also
// matches "baptiste" and "Marie Jean-Baptiste" matches a "jean-baptiste" entry.
// Single letters are ignored to avoid matching initials.
export function dictionaryCandidates(normalized: string): string[] {
  const whole = (normalized || "").trim().replace(/\s+/g, " ")
  if (!whole) return []
  const trimQuotes = (part: string) => part.replace(/^[-']+|[-']+$/g, "")
  const words = whole.split(" ").map(trimQuotes)
  const parts = whole.split(/[\s-]+/).map(trimQuotes)
  return [...new Set([whole, ...words, ...parts])].filter(candidate => candidate.length >= 2)
}

export function matchesDictionary(normalized: string, dictionary: Set<string>): boolean {
  return dictionaryCandidates(normalized).some(candidate => dictionary.has(candidate))
}

let DICT: Set<string> | null = null
let dictionaryLoadedAt = 0
const DICTIONARY_CACHE_MS = 60_000

export async function loadDictionaryIfNeeded(forceRefresh = false): Promise<void> {
  if (!forceRefresh && DICT && Date.now() - dictionaryLoadedAt < DICTIONARY_CACHE_MS) return
  try {
    const resp = await fetch("/api/dictionary", { cache: "no-store" })
    if (!resp.ok) throw new Error(`Dictionary request failed (${resp.status})`)
    const data = await resp.json()
    const names = Array.isArray(data?.lines) ? data.lines.map((name: unknown) => normalizeName(String(name))) : []
    DICT = new Set(names)
    dictionaryLoadedAt = Date.now()
  } catch (err) {
    console.warn("Failed to load name dictionary:", err)
    if (!DICT) dictionaryLoadedAt = 0
  }
}

export function isPotentiallyFrench(name: string): boolean {
  const raw = (name || "").toString().trim()
  if (!raw) return false

  // Normalize and remove diacritics for robust matching
    const normalized = raw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")

  const cleanedWhole = normalized.replace(/[^a-z\-\s']/g, "").trim()
  // Only use dictionary lookups now. If the dictionary isn't loaded,
  // do not apply heuristics — return false to avoid false positives.
  if (!DICT) return false

  // Whole name, each word, and each part of hyphenated names.
  return matchesDictionary(cleanedWhole, DICT)
}

export function analyzeSurnames(surnames: string[]): { frenchCount: number; total: number } {
  let frenchCount = 0
  for (const surname of surnames) {
    if (isPotentiallyFrench(surname)) {
      frenchCount++
    }
  }
  return { frenchCount, total: surnames.length }
}

export function isDictionaryLoaded(): boolean {
  return DICT !== null
}
