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
export type ScreeningFlag = "thin_evidence" | "mixed_evidence"
export const SCREENING_MIN_SOURCES_FOR_LOW_PRIORITY = 2

export function screenSurname(input: {
  surname: string; dictionary: Set<string>; targets: string[]; evidence?: ScreeningEvidence | null
}): { decision: ScreeningDecision; reason: string; flag: ScreeningFlag | null } {
  if (!input.surname.trim()) return { decision: "review", reason: "A surname is missing.", flag: null }
  if (dictionaryMatches(input.surname, input.dictionary)) return { decision: "keep", reason: "Surname matches the platform French dictionary.", flag: null }
  const origins = input.evidence?.origins ?? []
  const targets = new Set(input.targets.map(countryKey))
  const isTarget = (origin: SurnameOrigin) => targets.has(countryKey(origin.country))
  // Empty, partial, failed and old prevalence-only results are never negative evidence.
  if (!origins.length) return { decision: "review", reason: "No supported surname origin found. Keep for manual review.", flag: null }
  const matches = origins.filter(isTarget)
  const listed = origins.map(origin => origin.country).join(", ")
  // A person reviewed this surname: trust their association as given.
  if (input.evidence?.kind === "manual") {
    if (matches.length) return { decision: "keep", reason: `Reviewed surname association: ${matches.map(origin => origin.country).join(", ")}.`, flag: null }
    return { decision: "low_priority", reason: `Reviewed surname origins are outside the selected countries: ${listed}. This is a reversible suggestion.`, flag: null }
  }
  // Research lists countries by strength of evidence. Keep only when the strongest one is a target.
  if (isTarget(origins[0])) return { decision: "keep", reason: `Supported surname association: ${matches.map(origin => origin.country).join(", ")}.`, flag: null }
  if (matches.length) {
    return { decision: "review", flag: "mixed_evidence",
      reason: `Mixed evidence: the strongest reported origin is ${origins[0].country}, with a weaker association to ${matches.map(origin => origin.country).join(", ")}. Review manually.` }
  }
  // Never lower a contact on a single source; one page can be wrong.
  if ((origins[0].sources?.length ?? 0) < SCREENING_MIN_SOURCES_FOR_LOW_PRIORITY) {
    return { decision: "review", flag: "thin_evidence",
      reason: `${origins[0].sources?.length ? "Only one source supports" : "No source supports"} the reported origin (${origins[0].country}). Review manually before lowering priority.` }
  }
  return { decision: "low_priority", reason: `Reported surname origins are outside the selected countries: ${listed}. This is a reversible suggestion.`, flag: null }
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
