import { dictionaryCandidates, normalizeName } from "@/utils/french-name-detection"

// Browser helpers for platform owners' quick dictionary edits from the search page.
// The platform dictionary API checks platform-owner access on every call.

export const MAX_QUICK_DICTIONARY_NAMES = 200

/** Whole surnames to add: "Jean-Baptiste" adds "jean-baptiste", never its parts. */
export function surnamesToAdd(lastNames: string[]) {
  return [...new Set(lastNames.map(name => normalizeName(name.replace(/[’‘]/g, "'")).replace(/\s+/g, " ")).filter(name => name.length >= 2))]
}

/** Every dictionary form that could have matched these surnames; the server removes the ones it has. */
export function surnamesToRemove(lastNames: string[]) {
  return [...new Set(lastNames.flatMap(name => dictionaryCandidates(normalizeName(name.replace(/[’‘]/g, "'")))))]
}

export async function changeDictionary(action: "add" | "remove", names: string[]): Promise<string[]> {
  const response = await fetch("/api/platform/dictionary", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, names }),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error || "The dictionary could not be updated.")
  return Array.isArray(body.applied) ? body.applied : []
}
