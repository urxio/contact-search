import { normalizeName } from "@/utils/french-name-detection"
import type { SurnameOrigin } from "@/lib/surname-origins"

export const SCREENING_VERSION = 1
export const SCREENING_COUNTRIES = [
  "France", "Belgium", "Canada", "Switzerland", "Luxembourg", "Monaco", "Haiti",
  "Senegal", "Cameroon", "Democratic Republic of the Congo", "Republic of the Congo",
  "Côte d’Ivoire", "Benin", "Togo", "Guinea", "Gabon", "Burkina Faso", "Mali", "Niger",
  "Chad", "Central African Republic", "Madagascar", "Comoros", "Djibouti", "Rwanda",
  "Burundi", "Seychelles", "Mauritius", "Vanuatu", "Equatorial Guinea",
] as const
export type ScreeningDecision = "keep" | "review" | "low_priority"
export type ScreeningEvidence = { kind: "origin" | "manual"; origins: SurnameOrigin[] }

const countryAliases: Record<string, string> = {
  "dr congo": "democratic republic of the congo", "drc": "democratic republic of the congo",
  "congo kinshasa": "democratic republic of the congo", "congo democratic republic": "democratic republic of the congo",
  "congo brazzaville": "republic of the congo", "congo republic": "republic of the congo",
  "ivory coast": "cote divoire", "cote d ivoire": "cote divoire", "cote d'ivoire": "cote divoire",
  "cote d’ivoire": "cote divoire", "the ivory coast": "cote divoire", "haiti": "haiti",
}
export function countryKey(country: string) {
  const value = normalizeName(country.replace(/[’‘]/g, "'")).replace(/[-]/g, " ").replace(/\s+/g, " ").trim()
  return countryAliases[value] ?? value
}
export function dictionaryMatches(value: string, dictionary: Set<string>) {
  const normalized = normalizeName(value.replace(/[’‘]/g, "'")).replace(/\s+/g, " ")
  return Boolean(normalized) && (dictionary.has(normalized) || normalized.split(/\s+/).some(part => dictionary.has(part)))
}
export function screenSurname(input: {
  surname: string; dictionary: Set<string>; targets: string[]; evidence?: ScreeningEvidence | null
}): { decision: ScreeningDecision; reason: string } {
  if (!input.surname.trim()) return { decision: "review", reason: "A surname is missing." }
  if (dictionaryMatches(input.surname, input.dictionary)) return { decision: "keep", reason: "Surname matches the platform French dictionary." }
  const origins = input.evidence?.origins ?? []
  const targets = new Set(input.targets.map(countryKey))
  const matches = origins.filter(origin => targets.has(countryKey(origin.country)))
  if (matches.length) return { decision: "keep", reason: `Supported surname association: ${matches.map(origin => origin.country).join(", ")}.` }
  // Empty, partial, failed and old prevalence-only results are never negative evidence.
  if (!origins.length) return { decision: "review", reason: "No supported surname origin found. Keep for manual review." }
  return { decision: "low_priority", reason: `Reported surname origins are outside the selected countries: ${origins.map(origin => origin.country).join(", ")}. This is a reversible suggestion.` }
}

export function screeningTargets(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.length || value.length > SCREENING_COUNTRIES.length) return null
  const allowed = new Set<string>(SCREENING_COUNTRIES)
  if (value.some(country => typeof country !== "string" || !allowed.has(country))) return null
  return [...new Set(value)] as string[]
}

// Spreadsheet programs must not interpret externally supplied contact text as formulas.
export function safeCsvCell(value: unknown) {
  const text = String(value ?? "")
  const safe = /^[\s\u0000-\u001f]*[=+@-]/.test(text) ? `'${text}` : text
  return `"${safe.replaceAll('"', '""')}"`
}
