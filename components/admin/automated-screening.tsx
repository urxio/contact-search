"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Download, Loader2, Pause, Play, RefreshCw, Sparkles, Square } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { PageFrame } from "@/components/workspace/page-frame"
import { SCREENING_COUNTRIES, type ScreeningDecision } from "@/lib/screening-policy"

type Package = { id: number; name: string; contactCount: number; segment: { zipcode: string; pageStart: number; pageEnd: number } }
type Run = {
  id: string; status: "queued" | "running" | "paused" | "completed" | "cancelled";
  contact_count: number; surname_count: number; surnames_done: number;
  lookup_count: number; lookup_limit: number; last_error: string | null; created_at: string;
  target_countries: string[]; package_snapshots: { name: string }[]
  stalled: boolean
}
type Item = {
  id: string; package_name: string; source_row: number; surname: string; status: string;
  contact: { firstName: string; lastName: string; address: string; city: string; zipcode: string; phone: string };
  decision: ScreeningDecision; override_decision: ScreeningDecision | null; reason: string;
  origins: { country: string; explanation: string; sources: { url: string; title: string }[] }[]
}
type Results = { run: Run; items: Item[]; counts: Partial<Record<ScreeningDecision, number>>; page: number; unavailablePackageCount: number }
const labels: Record<ScreeningDecision, string> = { keep: "Keep", review: "Review", low_priority: "Low priority" }
const badge: Record<ScreeningDecision, string> = {
  keep: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  review: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  low_priority: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
}

async function jsonResponse(response: Response) {
  const body = await response.json()
  if (!response.ok) throw new Error(body.error || "The request could not be completed.")
  return body
}

export function AutomatedScreening({ slug }: { slug: string }) {
  const base = `/api/c/${encodeURIComponent(slug)}/admin/screening`
  const [packages, setPackages] = useState<Package[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [selected, setSelected] = useState<number[]>([])
  const [targets, setTargets] = useState<string[]>([...SCREENING_COUNTRIES])
  const [useLuna, setUseLuna] = useState(true)
  const [lookupAvailable, setLookupAvailable] = useState(false)
  const [lookupLimit, setLookupLimit] = useState(50)
  const [runId, setRunId] = useState("")
  const [results, setResults] = useState<Results | null>(null)
  const [filter, setFilter] = useState("all")
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const initialized = useRef(false)
  const requestVersion = useRef(0)
  const startRequest = useRef<{ config: string; id: string } | null>(null)

  const refreshOverview = useCallback(async () => {
    const data = await jsonResponse(await fetch(base, { cache: "no-store" }))
    setPackages(data.packages)
    setSelected(ids => ids.filter(id => data.packages.some((pkg: Package) => pkg.id === id)))
    setRuns(data.runs)
    setLookupAvailable(data.lookupAvailable)
    if (!initialized.current) {
      initialized.current = true
      if (data.runs[0]) {
        setRunId(data.runs[0].id)
        setTargets(data.runs[0].target_countries)
      }
    }
  }, [base])

  const polling = Boolean(runId) && (!results || ["queued", "running"].includes(results.run.status))
  useEffect(() => {
    void refreshOverview().catch(e => setError(e.message)).finally(() => setLoading(false))
  }, [refreshOverview])

  const refreshResults = useCallback(async () => {
    if (!runId) return
    const version = ++requestVersion.current
    const data = await jsonResponse(await fetch(`${base}/${runId}?decision=${filter}&page=${page}`, { cache: "no-store" }))
    if (version === requestVersion.current) {
      setResults(data)
      setRuns(values => values.map(saved => saved.id === data.run.id ? data.run : saved))
    }
  }, [base, runId, filter, page])

  useEffect(() => {
    let active = true
    const refresh = () => { if (active) void refreshResults().catch(e => { if (active) setError(e.message) }) }
    refresh()
    const timer = polling ? window.setInterval(refresh, 5000) : null
    return () => { active = false; requestVersion.current += 1; if (timer) window.clearInterval(timer) }
  }, [refreshResults, polling])

  function chooseRun(id: string) {
    requestVersion.current += 1
    setResults(null); setRunId(id); setFilter("all"); setPage(1); setNotice(""); setError("")
  }

  async function startRun() {
    setBusy(true); setError(""); setNotice("")
    try {
      const config = JSON.stringify({ selected, targets, useLuna, lookupLimit })
      if (startRequest.current?.config !== config) startRequest.current = { config, id: crypto.randomUUID() }
      const data = await jsonResponse(await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: startRequest.current!.id, packageIds: selected, targetCountries: targets, useLuna: useLuna && lookupAvailable, lookupLimit }) }))
      startRequest.current = null
      chooseRun(data.run.id)
      await refreshOverview()
      setNotice("Screening saved. Original packages and contact review decisions are preserved.")
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  async function action(body: object) {
    setBusy(true); setError("")
    try {
      await jsonResponse(await fetch(`${base}/${runId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }))
      await Promise.all([refreshResults(), refreshOverview()])
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  const selectedCount = packages.filter(pkg => selected.includes(pkg.id)).reduce((sum, pkg) => sum + pkg.contactCount, 0)
  const run = results?.run
  const filteredCount = results ? filter === "all" ? results.run.contact_count : results.counts[filter as ScreeningDecision] ?? 0 : 0

  return (
    <PageFrame eyebrow="Admin tools" title="Automated screening"
      description="Find surname candidates across ZIP packages with your French dictionary and Luna. Research runs in the background; review and export the results here."
      actions={<Button variant="outline" disabled={busy} onClick={() => { setError(""); void Promise.all([refreshOverview(), refreshResults()]).catch(e => setError(e.message)) }}><RefreshCw className="mr-2 h-4 w-4" />Refresh</Button>}>
      {error && <div role="alert" className="mb-5 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">{error}</div>}
      {notice && <div role="status" className="mb-5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm">{notice}</div>}
      {loading ? <p role="status" className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Loading packages…</p> : (
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle className="text-lg">Start a screening</CardTitle></CardHeader>
            <CardContent className="space-y-5">
              <fieldset disabled={busy}>
                <legend className="mb-2 text-sm font-medium">ZIP packages</legend>
                {!packages.length ? <p className="text-sm text-muted-foreground">No eligible Excel packages are available. Packages already submitted, completed, or assigned to other users are excluded.</p> : (
                  <div className="max-h-64 space-y-2 overflow-y-auto rounded-lg border p-3">
                    {packages.map(pkg => <label key={pkg.id} className="flex cursor-pointer items-start gap-3 rounded-lg p-2 hover:bg-muted/60">
                      <input type="checkbox" className="mt-1 h-4 w-4" checked={selected.includes(pkg.id)} onChange={e => setSelected(ids => e.target.checked ? [...ids, pkg.id] : ids.filter(id => id !== pkg.id))} />
                      <span className="min-w-0 text-sm"><span className="block font-medium">{pkg.name}</span><span className="text-muted-foreground">ZIP {pkg.segment.zipcode} · pages {pkg.segment.pageStart}–{pkg.segment.pageEnd} · {pkg.contactCount.toLocaleString()} contacts</span></span>
                    </label>)}
                  </div>
                )}
                <p className="mt-2 text-xs text-muted-foreground">From Excel files uploaded through ZIP coverage in this workspace. Already submitted or completed packages and packages assigned to other users are excluded. Unassigned packages and your own assignments are eligible. Choose up to 10 packages and 25,000 contacts. Selected: {selectedCount.toLocaleString()} contacts.</p>
              </fieldset>
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer text-sm font-medium">Target countries ({targets.length} selected)</summary>
                <p className="my-3 text-xs text-muted-foreground">Choose the countries relevant to your workspace. A surname's country association does not establish a contact's nationality or language.</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {SCREENING_COUNTRIES.map(country => <label key={country} className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={busy} checked={targets.includes(country)} onChange={e => setTargets(values => e.target.checked ? [...values, country] : values.filter(value => value !== country))} />{country}</label>)}
                </div>
              </details>
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={useLuna && lookupAvailable} disabled={busy || !lookupAvailable} onChange={e => setUseLuna(e.target.checked)} />Research unmatched surnames with Luna</label>
                <label className="flex items-center gap-2 text-sm">Maximum new lookups<Input aria-label="Maximum new Luna lookups" type="number" min={1} max={1000} className="w-24" value={lookupLimit} disabled={busy} onChange={e => setLookupLimit(Number(e.target.value))} /></label>
              </div>
              <p className="text-xs text-muted-foreground">{lookupAvailable ? "Luna uses your OpenRouter credits. Each unique surname is researched once where possible; retries count toward your limit. The run pauses at the limit. Only surnames are sent for research." : "Luna is not configured in this environment. Dictionary-only screening is available."}</p>
              <p className="text-xs text-muted-foreground">Dictionary matches are kept. Unclear or unavailable research stays in Review. Low priority is reversible. No reliable percentage dataset is configured, so this mode does not invent origin percentages.</p>
              <Button disabled={busy || !selected.length || selected.length > 10 || selectedCount > 25000 || !targets.length || !Number.isInteger(lookupLimit) || lookupLimit < 1 || lookupLimit > 1000} onClick={startRun}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}Start screening
              </Button>
            </CardContent>
          </Card>

          {runs.length > 0 && <label className="block space-y-2 text-sm font-medium">Saved runs
            <select className="flex h-11 w-full rounded-lg border bg-background px-3 text-sm" value={runId} disabled={busy} onChange={e => chooseRun(e.target.value)}>
              {runs.map(saved => <option key={saved.id} value={saved.id}>{new Date(saved.created_at).toLocaleString()} · {saved.package_snapshots.map(pkg => pkg.name).join(", ")} · {saved.status}</option>)}
            </select>
          </label>}

          {run && <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle className="text-lg capitalize">{run.status === "running" || run.status === "queued" ? "Screening in progress" : `Screening ${run.status}`}</CardTitle>
                <div className="flex flex-wrap gap-2">
                  {["running", "queued"].includes(run.status) && <Button size="sm" variant="outline" disabled={busy} onClick={() => action({ action: "pause" })}><Pause className="mr-2 h-4 w-4" />Pause</Button>}
                  {(run.status === "paused" || run.stalled) && <Button size="sm" disabled={busy} onClick={() => action({ action: "resume", lookupLimit: Math.max(lookupLimit, run.lookup_limit) })}><Play className="mr-2 h-4 w-4" />{run.stalled ? "Restart stalled run" : "Resume"}</Button>}
                  {["running", "queued", "paused"].includes(run.status) && <Button size="sm" variant="outline" disabled={busy} onClick={() => action({ action: "cancel" })}><Square className="mr-2 h-4 w-4" />Cancel</Button>}
                  <Button size="sm" variant="outline" asChild><a href={`${base}/${run.id}?download=csv`}><Download className="mr-2 h-4 w-4" />Export candidates</a></Button>
                </div>
              </div>
              <p role="status" className="text-sm text-muted-foreground">{run.surnames_done} of {run.surname_count} unique surnames processed · {run.lookup_count} / {run.lookup_limit} Luna calls · {run.contact_count.toLocaleString()} contacts</p>
              <progress aria-label="Surnames processed" className="h-2 w-full accent-primary" max={Math.max(run.surname_count, 1)} value={run.surnames_done} />
              {run.last_error && <p className="text-sm text-amber-700 dark:text-amber-300">{run.last_error}</p>}
              {results.unavailablePackageCount > 0 && <p role="status" className="text-sm text-amber-700 dark:text-amber-300">{results.unavailablePackageCount} package(s) are no longer eligible. Saved results remain visible for reference; their contacts are excluded from new candidate exports.</p>}
              {run.stalled && <p className="text-sm text-amber-700 dark:text-amber-300">No progress has been saved for five minutes. Restart to recover the remaining work.</p>}
              {run.status === "paused" && <p className="text-xs text-muted-foreground">To allow more research, increase Maximum new lookups above, then resume. It is a total limit for this run, including previous calls.</p>}
              <p className="text-xs text-muted-foreground">You can leave this page while research runs. Pause or cancel prevents new calls; a call already in progress may finish. Export includes Keep and Review, including names not yet researched.</p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-2" aria-label="Filter screening results">
                {["all", "keep", "review", "low_priority"].map(value => <Button key={value} size="sm" variant={filter === value ? "default" : "outline"} onClick={() => { setFilter(value); setPage(1) }}>{value === "all" ? "All" : labels[value as ScreeningDecision]} ({value === "all" ? run.contact_count : results.counts[value as ScreeningDecision] ?? 0})</Button>)}
              </div>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-left text-sm">
                  <thead className="bg-muted/60"><tr><th className="p-3">Contact / package</th><th className="p-3">Decision</th><th className="min-w-64 p-3">Evidence</th><th className="p-3">Admin review</th></tr></thead>
                  <tbody>{results.items.map(item => <tr key={item.id} className="border-t align-top">
                    <td className="p-3"><p className="font-medium">{item.contact.firstName} {item.contact.lastName}</p><p className="text-xs text-muted-foreground">{item.contact.city} {item.contact.zipcode}</p><p className="mt-1 text-xs text-muted-foreground">{item.package_name} · row {item.source_row}</p></td>
                    <td className="p-3"><span className={`inline-flex whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium ${badge[item.decision]}`}>{labels[item.decision]}</span>{item.status !== "done" && <p className="mt-1 text-xs text-muted-foreground">{item.status === "working" ? "Researching…" : "Pending research"}</p>}{item.override_decision && <p className="mt-1 text-xs text-muted-foreground">Admin decision</p>}</td>
                    <td className="p-3"><p>{item.reason}</p>{item.origins.map(origin => <details key={origin.country} className="mt-2"><summary className="cursor-pointer font-medium">{origin.country}</summary><p className="mt-1 text-xs text-muted-foreground">{origin.explanation}</p><div className="mt-1 flex flex-wrap gap-2">{origin.sources.map(source => <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">{source.title || "Source"}</a>)}</div></details>)}</td>
                    <td className="p-3"><select aria-label={`Review ${item.contact.firstName} ${item.contact.lastName}`} className="h-10 rounded-lg border bg-background px-2" disabled={busy} value={item.override_decision ?? "suggested"} onChange={e => action({ action: "review", itemId: Number(item.id), decision: e.target.value === "suggested" ? null : e.target.value })}><option value="suggested">Use suggestion</option>{Object.entries(labels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></td>
                  </tr>)}</tbody>
                </table>
                {!results.items.length && <p className="p-6 text-center text-sm text-muted-foreground">No contacts in this view.</p>}
              </div>
              <div className="flex items-center justify-between gap-3 text-sm"><Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</Button><span>Page {page} of {Math.max(1, Math.ceil(filteredCount / 100))}</span><Button size="sm" variant="outline" disabled={page * 100 >= filteredCount} onClick={() => setPage(value => value + 1)}>Next</Button></div>
            </CardContent>
          </Card>}
        </div>
      )}
    </PageFrame>
  )
}
