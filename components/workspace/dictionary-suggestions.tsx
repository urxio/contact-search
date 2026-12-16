"use client"

import { useCallback, useEffect, useState } from "react"
import { Check, Loader2, Sparkles, X } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

type Suggestion = { name: string; country: string; basis: "research" | "reviewed" | "correction"; sources: number; contacts: number; workspaces: number }
const basisLabels: Record<Suggestion["basis"], string> = {
  correction: "Corrected by a workspace admin",
  reviewed: "Reviewed by a platform owner",
  research: "AI web research",
}

// Surnames that research or a person tied to a French-speaking target country, which the
// dictionary does not match yet. Nothing is added until a platform owner chooses Add.
export function DictionarySuggestions({ onAdded }: { onAdded: () => void }) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const load = useCallback(() => {
    fetch("/api/platform/dictionary/suggestions", { cache: "no-store" })
      .then(response => (response.ok ? response.json() : null))
      .then(data => setSuggestions(data?.suggestions ?? []))
      .catch(() => setSuggestions([]))
      .finally(() => setLoading(false))
  }, [])
  useEffect(load, [load])

  async function decide(action: "add" | "dismiss", names: string[]) {
    setSaving(true)
    try {
      const response = await fetch("/api/platform/dictionary/suggestions", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, names }),
      })
      if (!response.ok) throw new Error("The suggestion could not be saved")
      const applied: string[] = (await response.json())?.applied ?? []
      setSuggestions(values => values.filter(value => !names.includes(value.name)))
      if (action === "add") { toast.success(`${applied.length} surname${applied.length === 1 ? "" : "s"} added to the dictionary`); onAdded() }
      else toast.success(names.length === 1 ? "Suggestion dismissed" : `${names.length} suggestions dismissed`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The suggestion could not be saved")
    } finally { setSaving(false) }
  }

  return (
    <Card className="admin-card rounded-2xl">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base font-semibold"><Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />Suggested from research</CardTitle>
            <CardDescription className="mt-1.5 max-w-2xl leading-relaxed">
              Surnames that screening research (two or more sources) or an admin tied to a French-speaking target country, and that the dictionary does not match yet. Added names become free matches for every congregation. A surname association is not evidence about any person.
            </CardDescription>
          </div>
          {suggestions.length > 1 && <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => void decide("add", suggestions.map(value => value.name))}>Add all {suggestions.length}</Button>}
        </div>
      </CardHeader>
      <CardContent>
        {loading ? <div className="h-24 animate-pulse rounded-xl bg-muted" aria-label="Loading suggestions" aria-busy="true" />
          : suggestions.length ? (
            <ul className="divide-y rounded-xl border" aria-label="Dictionary suggestions">
              {suggestions.map(suggestion => (
                <li key={suggestion.name} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{suggestion.name} <span className="font-normal text-muted-foreground">· {suggestion.country}</span></p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {basisLabels[suggestion.basis]}{suggestion.basis === "research" ? ` · ${suggestion.sources} sources` : ""}
                      {suggestion.contacts > 0 && ` · ${suggestion.contacts.toLocaleString()} contact${suggestion.contacts === 1 ? "" : "s"} screened in ${suggestion.workspaces} congregation${suggestion.workspaces === 1 ? "" : "s"}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button type="button" size="sm" disabled={saving} onClick={() => void decide("add", [suggestion.name])} aria-label={`Add ${suggestion.name} to dictionary`}>
                      {saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="mr-1 h-4 w-4" aria-hidden="true" />}Add
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => void decide("dismiss", [suggestion.name])} aria-label={`Dismiss suggestion ${suggestion.name}`}>
                      <X className="mr-1 h-4 w-4" aria-hidden="true" />Dismiss
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="rounded-xl border border-dashed px-6 py-8 text-center">
              <p className="text-sm font-semibold">No suggestions right now</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">New suggestions appear after screening research or admin corrections find surnames tied to target countries.</p>
            </div>
          )}
      </CardContent>
    </Card>
  )
}
