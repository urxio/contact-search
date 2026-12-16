"use client"

import { useCallback, useEffect, useState } from "react"
import { AlertCircle, CheckCircle2, Loader2, Send } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import type { ScreeningDecision } from "@/lib/screening-policy"
import { cn } from "@/lib/utils"

type ReleasePackage = {
  id: number; name: string; contactCount: number
  segment: { zipcode: string; city: string; pageStart: number; pageEnd: number }
  counts: Record<ScreeningDecision, number>
  status: string; ownerUserId: number | null; owner: string
  releasedAt: string | null; releasedFromThisRun: boolean
}
type Member = { id: number; displayName: string }

const pill: Record<ScreeningDecision, string> = {
  keep: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  review: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  low_priority: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
}

function releaseState(pkg: ReleasePackage, viewerUserId: number | null) {
  // Released and then claimed or opened: labels are frozen and the package is in someone's hands.
  if (pkg.status !== "Not started") return { label: pkg.owner ? `Being worked on by ${pkg.owner}` : "Being worked on", releasable: false }
  if (pkg.releasedFromThisRun) return { label: pkg.ownerUserId ? `Released · assigned to ${pkg.owner || "a member"}` : "Released · open to claim", releasable: true }
  if (pkg.releasedAt) return { label: "Released from another screening", releasable: true }
  if (pkg.ownerUserId && pkg.ownerUserId !== viewerUserId) return { label: `Assigned to ${pkg.owner || "another member"}`, releasable: false }
  return { label: pkg.ownerUserId ? "Ready · currently assigned to you" : "Ready to release", releasable: true }
}

// Lets a platform owner hand screened packages to members with the screening labels attached.
export function ScreeningRelease({ base, runId, runActive }: { base: string; runId: string; runActive: boolean }) {
  const [packages, setPackages] = useState<ReleasePackage[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [viewerUserId, setViewerUserId] = useState<number | null>(null)
  const [selected, setSelected] = useState<number[]>([])
  const [assignee, setAssignee] = useState("")
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  const load = useCallback(async () => {
    const response = await fetch(`${base}/${runId}/release`, { cache: "no-store" })
    const body = await response.json()
    if (!response.ok) throw new Error(body.error || "Packages could not be loaded.")
    setPackages(body.packages); setMembers(body.members); setViewerUserId(body.viewerUserId ?? null)
    setSelected(ids => ids.filter(id => body.packages.some((pkg: ReleasePackage) => pkg.id === id && releaseState(pkg, body.viewerUserId ?? null).releasable)))
  }, [base, runId])

  useEffect(() => {
    setSelected([]); setNotice(""); setError(""); setLoading(true)
    void load().catch(e => setError((e as Error).message)).finally(() => setLoading(false))
  }, [load])

  async function release() {
    setBusy(true); setError(""); setNotice("")
    try {
      const response = await fetch(`${base}/${runId}/release`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packageIds: selected, assignToUserId: assignee ? Number(assignee) : null }) })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || "The packages could not be released.")
      setPackages(body.packages); setSelected([])
      const who = assignee ? members.find(member => String(member.id) === assignee)?.displayName : null
      setNotice(`${body.released.length} ${body.released.length === 1 ? "package" : "packages"} released${who ? ` and assigned to ${who}` : " and open to claim"}.`)
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  return <Card>
    <CardHeader className="space-y-1">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><CardTitle className="text-lg">Release for claiming</CardTitle>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">Members who open a released package see your final Keep, Review and Low priority labels, with the same Forebears, Luna and TruePeopleSearch tools as usual. Labels are frozen at release, so later corrections don’t change work in progress. Releasing again updates a package nobody has opened yet.</p></div>
      </div>
    </CardHeader>
    <CardContent className="space-y-4">
      {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm"><AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
      {notice && <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm"><CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{notice}</div>}
      {runActive && <p className="rounded-xl bg-muted/50 p-3 text-sm">Pause or wait for this screening to finish before releasing packages.</p>}
      {loading ? <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />Loading packages…</div> : <>
        <fieldset disabled={busy || runActive} className="space-y-2"><legend className="sr-only">Packages in this screening</legend>
          {packages.map(pkg => {
            const state = releaseState(pkg, viewerUserId)
            const checked = selected.includes(pkg.id)
            return <label key={pkg.id} className={cn("flex flex-wrap items-center gap-3 rounded-xl border p-3 sm:flex-nowrap", checked ? "border-primary bg-primary/5" : "border-border", state.releasable ? "cursor-pointer" : "cursor-not-allowed opacity-60")}>
              <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={checked} disabled={!state.releasable}
                onChange={e => setSelected(ids => e.target.checked ? [...ids, pkg.id] : ids.filter(id => id !== pkg.id))} />
              <span className="min-w-0 flex-1"><span className="block break-words text-sm font-semibold">{pkg.name}</span>
                <span className="block text-xs text-muted-foreground">ZIP {pkg.segment.zipcode}{pkg.segment.city ? ` · ${pkg.segment.city}` : ""} · pages {pkg.segment.pageStart}–{pkg.segment.pageEnd} · {pkg.contactCount.toLocaleString()} contacts</span></span>
              <span className="flex flex-wrap gap-1.5 text-xs">{(["keep", "review", "low_priority"] as const).map(decision => <span key={decision} className={cn("rounded-full px-2 py-0.5 font-medium tabular-nums", pill[decision])}>{pkg.counts[decision].toLocaleString()} {decision === "keep" ? "Keep" : decision === "review" ? "Review" : "Low"}</span>)}</span>
              <span className="w-full text-xs text-muted-foreground sm:w-48 sm:text-right">{state.label}</span>
            </label>
          })}
        </fieldset>
        <div className="flex flex-col gap-3 rounded-xl bg-muted/40 p-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1.5"><label htmlFor={`release-assignee-${runId}`} className="text-sm font-medium">Who works on it</label>
            <select id={`release-assignee-${runId}`} className="h-10 w-full rounded-lg border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-72" value={assignee} disabled={busy || runActive} onChange={e => setAssignee(e.target.value)}>
              <option value="">Anyone can claim it</option>
              {members.map(member => <option key={member.id} value={member.id}>Assign to {member.displayName}</option>)}
            </select></div>
          <Button disabled={busy || runActive || !selected.length} onClick={() => void release()}>
            {busy ? <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Send aria-hidden="true" className="mr-2 h-4 w-4" />}
            Release {selected.length ? `${selected.length} selected` : "packages"}</Button>
        </div>
      </>}
    </CardContent>
  </Card>
}
