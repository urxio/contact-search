"use client"

import { useEffect, useMemo, useState } from "react"
import { Inbox, Loader2, Sparkles } from "lucide-react"

import { Button } from "@/components/ui/button"
import { type ExcelFilter, ExcelBrowser, isClaimableByViewer, type PackageRow, ScreeningMix, value } from "@/components/home/PackageDialogs"

const PAGE_SIZE = 16

function isAssignedToViewer(row: PackageRow) {
  return Boolean(value<boolean>(row, "isAssignedToViewer", "is_assigned_to_viewer")) && row.state === "assigned"
}

/** Excels the viewer can start now: assigned to them by an admin, or shared and unclaimed. */
export function claimableExcels(rows: PackageRow[]) {
  return rows
    .filter((row) => row.state !== "completed" && value<boolean>(row, "canOpen", "can_open") !== false &&
      (isAssignedToViewer(row) || isClaimableByViewer(row)))
    .sort((a, b) =>
      Number(isAssignedToViewer(b)) - Number(isAssignedToViewer(a)) ||
      Number(Boolean(b.screening)) - Number(Boolean(a.screening)) ||
      a.name.localeCompare(b.name, undefined, { numeric: true }))
}

// Same chips as Browse Excels; chips with no matching Excels hide themselves.
const FILTERS: ExcelFilter[] = [
  { id: "all", label: "All", test: () => true },
  { id: "available", label: "Available", test: (row) => row.state === "available" },
  { id: "assigned", label: "Assigned to you", test: isAssignedToViewer },
  { id: "screened", label: "Screened", test: (row) => Boolean(row.screening) },
  { id: "not_screened", label: "Not screened", test: (row) => !row.screening },
]

export function ClaimableExcels({ slug, onPick }: { slug: string; onPick: (row: PackageRow) => void }) {
  const [rows, setRows] = useState<PackageRow[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/c/${encodeURIComponent(slug)}/packages`, { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || "Unable to load Excels")
        if (!cancelled) setRows(claimableExcels(Array.isArray(result) ? result : result.packages ?? []))
      })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [slug])

  const renderCard = useMemo(() => (row: PackageRow) => {
    const assigned = isAssignedToViewer(row)
    const count = value<number>(row, "contactCount", "contact_count") ?? 0
    const pageStart = row.segment?.pageStart ?? value<number>(row, "pageStart", "page_start")
    const pageEnd = row.segment?.pageEnd ?? value<number>(row, "pageEnd", "page_end")
    return (
      <article key={row.id} className="flex min-w-0 flex-col gap-1 rounded-lg border bg-muted/30 p-2.5 transition-colors hover:border-primary/50 hover:bg-muted/50 dark:border-white/10 dark:bg-white/[0.04] dark:hover:border-sky-400/40 dark:hover:bg-white/[0.07]">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 truncate text-sm font-semibold" title={row.name}>{row.name}</h3>
          {assigned ? <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-400/15 dark:text-amber-300">Assigned to you</span>
            : row.screening ? <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800 dark:bg-indigo-400/15 dark:text-indigo-300"><Sparkles className="h-3 w-3" aria-hidden="true" />Screened</span> : null}
        </div>
        <p className="text-xs text-muted-foreground">{count.toLocaleString()} people{pageStart && pageEnd ? ` · pages ${pageStart}–${pageEnd}` : ""}</p>
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1 [&>div]:mt-0">{row.screening ? <ScreeningMix counts={row.screening.counts} /> : <p className="text-[11px] text-muted-foreground">{assigned ? "Picked for you by an admin" : "Not screened yet"}</p>}</div>
          <Button size="sm" className="admin-primary-button h-8 shrink-0 rounded-md px-3 text-white" onClick={() => onPick(row)}>{assigned ? "Open" : "Claim"}</Button>
        </div>
      </article>
    )
  }, [onPick])

  if (failed) return null
  if (!rows) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground" aria-live="polite">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Looking for Excels you can claim…
      </div>
    )
  }

  if (!rows.length) {
    return (
      <section className="admin-card rounded-2xl px-6 py-8 text-center">
        <Inbox className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
        <h2 className="mt-3 text-lg font-semibold">No Excels available right now</h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">Your admins haven&apos;t shared any new ones yet. Check back later, or ask an admin to assign you one.</p>
      </section>
    )
  }

  return (
    <section aria-labelledby="claimable-excels-title" className="admin-card rounded-2xl p-4 sm:p-5">
      <div className="mb-3">
        <h2 id="claimable-excels-title" className="text-base font-semibold">Pick an Excel to work on</h2>
        <p className="text-xs text-muted-foreground">Claim one and it opens right here. It stays yours until you submit it for review.</p>
      </div>
      <ExcelBrowser rows={rows} filters={FILTERS} renderRow={renderCard} grid pageSize={PAGE_SIZE} defaultSort="name"
        searchLabel="Search Excels you can claim" placeholder="Search city, ZIP, or name" />
    </section>
  )
}
