"use client"

import { Sparkles } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { ContactScreening, EnhancedContact } from "@/types/contact"

export type ScreeningFilter = "all" | ContactScreening["decision"]

const LABELS: Record<ContactScreening["decision"], string> = { keep: "Keep", review: "Review", low_priority: "Low priority" }
const PILL: Record<ContactScreening["decision"], string> = {
  keep: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  review: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  low_priority: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
}
const ACTIVE: Record<ScreeningFilter, string> = {
  keep: "bg-emerald-700 text-white border-emerald-700",
  review: "bg-amber-500 text-white border-amber-500",
  low_priority: "bg-slate-600 text-white border-slate-600",
  all: "bg-indigo-600 text-white border-indigo-600",
}

// A contact still needs a decision until someone sets a status other than the starting ones.
const isOpen = (contact: EnhancedContact) => contact.status === "Not checked" || contact.status === "Detected"

export function ScreeningTabs({ contacts, value, onChange }: { contacts: EnhancedContact[]; value: ScreeningFilter; onChange: (value: ScreeningFilter) => void }) {
  const tabs: ScreeningFilter[] = ["keep", "review", "low_priority", "all"]
  const stats = (filter: ScreeningFilter) => {
    const rows = filter === "all" ? contacts : contacts.filter(contact => contact.screening?.decision === filter)
    return { total: rows.length, open: rows.filter(isOpen).length }
  }
  return (
    <div className="mb-4 rounded-xl border bg-muted/40 p-3">
      <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Sparkles className="h-3.5 w-3.5 text-indigo-500" aria-hidden="true" />
        Screened package · start with Keep, then Review. Low priority is a suggestion, so check it when you have time.
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by screening result">
        {tabs.map(tab => {
          const { total, open } = stats(tab)
          const active = value === tab
          return (
            <button key={tab} type="button" aria-pressed={active} onClick={() => onChange(tab)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? ACTIVE[tab] : "bg-background hover:bg-muted"}`}>
              {tab === "all" ? "All" : LABELS[tab]} <span className="font-semibold tabular-nums">{total.toLocaleString()}</span>
              {tab !== "all" && <span className="ml-1 opacity-75 tabular-nums">· {open.toLocaleString()} left</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function shortReason(screening: ContactScreening) {
  if (screening.flag === "mixed_evidence") return `Mixed: ${screening.origins[0]?.country ?? "other"} first${screening.basis ? `, ${screening.basis} weaker` : ""}`
  if (screening.flag === "thin_evidence") return "Only one source"
  // Keep rests on a target country; show that one, not whichever origin happens to be listed first.
  const origin = (screening.decision === "keep" && screening.basis
    ? screening.origins.find(item => item.country === screening.basis) : null) ?? screening.origins[0]
  if (!origin) return screening.reason.startsWith("Surname matches") ? "Dictionary match" : "No clear origin"
  const sources = origin.sources.length
  return `${origin.country}${sources ? ` · ${sources} ${sources === 1 ? "source" : "sources"}` : ""}`
}

export function ScreeningBadge({ screening }: { screening?: ContactScreening }) {
  if (!screening) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex flex-col items-start gap-0.5">
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${PILL[screening.decision]}`}>{LABELS[screening.decision]}</span>
          <span className="text-[11px] font-normal text-muted-foreground">{shortReason(screening)}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{screening.reason}</TooltipContent>
    </Tooltip>
  )
}

// Shown when a row is expanded: why screening suggested this, with the sources it used.
export function ScreeningReason({ screening }: { screening?: ContactScreening }) {
  if (!screening) return null
  return (
    <div className="mb-4 rounded-lg border bg-background p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${PILL[screening.decision]}`}>{LABELS[screening.decision]}</span>
        <span className="text-muted-foreground">{screening.reason}</span>
      </div>
      {screening.origins.some(origin => origin.sources.length) && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {screening.origins.flatMap(origin => origin.sources.filter(source => /^https?:\/\//i.test(source.url)).map((source, index) => (
            <a key={`${origin.country}-${source.url}`} href={source.url} target="_blank" rel="noopener noreferrer" onClick={event => event.stopPropagation()}
              className="text-primary underline underline-offset-4">
              {origin.country}: {source.title || `Source ${index + 1}`}<span className="sr-only"> (opens in a new tab)</span>
            </a>
          )))}
        </div>
      )}
      <p className="mt-2 text-xs text-muted-foreground">A surname clue, not proof of a person’s background. Your status choice is what counts.</p>
    </div>
  )
}
