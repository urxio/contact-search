import { pool } from "@/lib/db"
import { getDictionarySet, normalizeDictionaryNames } from "@/lib/dictionary"
import { evidenceFreshSql } from "@/lib/screening-jobs"
import { countryKey, SCREENING_COUNTRIES, SCREENING_VERSION } from "@/lib/screening-policy"
import { matchesDictionary } from "@/utils/french-name-detection"

export type DictionarySuggestion = {
  name: string; country: string; basis: "research" | "reviewed" | "correction";
  sources: number; contacts: number; workspaces: number
}
type OriginRow = { surname: string; origins: { country?: string; sources?: unknown[] }[]; basis: DictionarySuggestion["basis"] }

const targetKeys = new Set(SCREENING_COUNTRIES.map(countryKey))

// Surnames that research (two or more sources) or a person tied to a target French-speaking
// country, which the dictionary does not match yet. Surname data only; never contact details.
// A person's review or correction outranks AI research for the same surname.
export async function listDictionarySuggestions(limit = 200): Promise<DictionarySuggestion[]> {
  const [rows, dictionary, dismissed] = await Promise.all([
    pool.query<OriginRow>(
      `SELECT surname,origins,'correction' basis FROM screening_surname_corrections WHERE jsonb_array_length(origins)>0
       UNION ALL SELECT surname,origins,'reviewed' FROM platform_surname_origin_cache WHERE reviewed_at IS NOT NULL
       UNION ALL SELECT surname,origins,'research' FROM screening_surname_evidence
         WHERE version=$1 AND origins IS NOT NULL AND jsonb_array_length(origins)>0
           AND jsonb_array_length(COALESCE(origins->0->'sources','[]'::jsonb))>=2 AND ${evidenceFreshSql("screening_surname_evidence")}`,
      [SCREENING_VERSION]),
    getDictionarySet(),
    pool.query(`SELECT name FROM dictionary_suggestion_dismissals`),
  ])
  const dismissedNames = new Set(dismissed.rows.map(row => String(row.name)))
  const bySurname = new Map<string, OriginRow[]>()
  for (const row of rows.rows) bySurname.set(row.surname, [...(bySurname.get(row.surname) ?? []), row])
  const picked = new Map<string, Omit<DictionarySuggestion, "contacts" | "workspaces"> & { surname: string }>()
  for (const [surname, entries] of bySurname) {
    const human = entries.filter(entry => entry.basis !== "research")
    const considered = human.length ? human : entries
    const strongest = considered.map(entry => entry.origins[0]).filter(origin => origin?.country)
    // Any human judgement outside the targets, or none at all, means no suggestion.
    if (!strongest.length || strongest.some(origin => !targetKeys.has(countryKey(String(origin.country))))) continue
    // Same normalization the dictionary itself uses, so an added suggestion matches.
    const [name] = normalizeDictionaryNames([surname])
    if (!name || dismissedNames.has(name) || matchesDictionary(name, dictionary) || picked.has(name)) continue
    const best = considered.find(entry => entry.basis === "correction") ?? considered.find(entry => entry.basis === "reviewed") ?? considered[0]
    picked.set(name, { surname, name, country: String(best.origins[0].country), basis: best.basis, sources: best.origins[0].sources?.length ?? 0 })
  }
  if (!picked.size) return []
  const usage = await pool.query(
    `SELECT t.surname,COALESCE(sum(t.contact_count),0)::int contacts,count(DISTINCT r.congregation_id)::int workspaces
     FROM screening_tasks t JOIN screening_runs r ON r.id=t.run_id WHERE t.surname=ANY($1::text[]) GROUP BY t.surname`,
    [[...new Set([...picked.values()].map(entry => entry.surname))]])
  const counts = new Map(usage.rows.map(row => [String(row.surname), { contacts: Number(row.contacts), workspaces: Number(row.workspaces) }]))
  return [...picked.values()]
    .map(({ surname, ...entry }) => ({ ...entry, ...(counts.get(surname) ?? { contacts: 0, workspaces: 0 }) }))
    .sort((a, b) => b.contacts - a.contacts || a.name.localeCompare(b.name))
    .slice(0, limit)
}

export async function dismissDictionarySuggestions(names: string[], userId: number) {
  const result = await pool.query(
    `INSERT INTO dictionary_suggestion_dismissals(name,dismissed_by_user_id) SELECT name,$2 FROM unnest($1::text[]) name
     ON CONFLICT(name) DO UPDATE SET dismissed_by_user_id=EXCLUDED.dismissed_by_user_id,dismissed_at=NOW() RETURNING name`,
    [names, userId])
  return result.rows.map(row => String(row.name))
}
