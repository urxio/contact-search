"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { AlertCircle, ArrowRight, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Download, FileSpreadsheet, FolderOpen, Loader2, Pause, Play, RefreshCw, Search, ShieldCheck, Sparkles, Square } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog"
import { PageFrame } from "@/components/workspace/page-frame"
import { ScreeningRelease } from "@/components/admin/screening-release"
import { SCREENING_COUNTRIES, type ScreeningDecision } from "@/lib/screening-policy"
import { cn } from "@/lib/utils"

type Package = { id: number; name: string; contactCount: number; isAssignedToViewer?: boolean; segment: { zipcode: string; city?: string; pageStart: number; pageEnd: number } }
type Metrics = {
  contactsDone: number; dictionaryMatches: number; cacheHits: number; researched: number;
  failed: number; notResearched: number; pending: number; inFlight: number; waitingRetry: number;
  nextRetryAt: string | null; avgLookupMs: number | null; providerCooldownUntil: string | null
  flagged?: number; corrected?: number
}
type Run = {
  id: string; status: "queued" | "running" | "paused" | "completed" | "cancelled";
  contact_count: number; surname_count: number; surnames_done: number;
  lookup_count: number; lookup_limit: number; last_error: string | null; created_at: string;
  target_countries: string[]; package_snapshots: { name: string }[]; stalled: boolean; metrics?: Metrics
}
type Item = {
  id: string; package_name: string; source_row: number; surname: string; status: string;
  contact: { firstName: string; lastName: string; address: string; city: string; zipcode: string; phone: string };
  decision: ScreeningDecision; override_decision: ScreeningDecision | null; reason: string;
  origins: { country: string; explanation: string; sources: { url: string; title: string }[] }[]
  resolution?: "dictionary" | "manual_cache" | "evidence_cache" | "luna" | "failed" | "not_researched" | null;
  not_before?: string | null; surname_contact_count?: number
  flag?: "thin_evidence" | "mixed_evidence" | null; corrected_at?: string | null
}
type Results = { run: Run; items: Item[]; counts: Partial<Record<ScreeningDecision, number>>; total?: number; query?: string; page: number; unavailablePackageCount: number }
const labels: Record<ScreeningDecision, string> = { keep: "Keep", review: "Review", low_priority: "Low priority" }
const badge: Record<ScreeningDecision, string> = {
  keep: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  review: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  low_priority: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
}
const statuses: Record<Run["status"], string> = { queued: "Queued", running: "Researching", paused: "Paused", completed: "Completed", cancelled: "Ended" }
const formatCount = (value: number) => value.toLocaleString()
const formatTime = (value: string) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
const resolutionLabels = { dictionary: "Dictionary match", manual_cache: "Reviewed research", evidence_cache: "Saved research", luna: "AI web research", failed: "Needs manual review", not_researched: "No new research" }

async function jsonResponse(response: Response) {
  const body = await response.json()
  if (!response.ok) throw new Error(body.error || "The request could not be completed.")
  return body
}

const flagLabels = { thin_evidence: "Only one source", mixed_evidence: "Mixed evidence" }

function Evidence({ item }: { item: Item }) {
  const retrying = item.status !== "done" && item.not_before && new Date(item.not_before).getTime() > Date.now()
  return <div className="space-y-2 text-sm leading-relaxed">
    {(item.flag || item.corrected_at) && <div className="flex flex-wrap gap-1.5">
      {item.flag && <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200"><AlertCircle aria-hidden="true" className="h-3 w-3" />{flagLabels[item.flag]}</span>}
      {item.corrected_at && <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-900 dark:bg-sky-950 dark:text-sky-200"><CheckCircle2 aria-hidden="true" className="h-3 w-3" />Corrected by admin</span>}
    </div>}
    {item.resolution && <p className="text-xs font-medium">{resolutionLabels[item.resolution]}</p>}
    <p className="text-muted-foreground">{item.status !== "done" && !item.override_decision ? "Awaiting research. Included in Review until a result is available." : item.reason}</p>
    {retrying && <p className="text-xs text-muted-foreground">Retry scheduled after {formatTime(item.not_before!)}.</p>}
    {(item.surname_contact_count ?? 0) > 1 && <p className="text-xs text-muted-foreground">This lookup covers {formatCount(item.surname_contact_count!)} contacts in this run.</p>}
    {item.origins.map(origin => <details key={origin.country} className="rounded-lg border bg-background px-3 py-2">
      <summary className="cursor-pointer text-xs font-medium">{origin.country} · sources</summary>
      <p className="my-2 text-xs text-muted-foreground">{origin.explanation}</p>
      <div className="flex flex-wrap gap-x-3 gap-y-1">{origin.sources.map(source => <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer" className="break-words text-xs text-primary underline underline-offset-4">{source.title || "View source"}<span className="sr-only"> (opens in a new tab)</span></a>)}</div>
    </details>)}
  </div>
}

// Corrects the research for a surname: all its contacts in this run and later screenings.
function CorrectionControl({ item, busy, onCorrect }: { item: Item; busy: boolean; onCorrect: (country: string | null) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const [country, setCountry] = useState("")
  if (item.status !== "done" || item.resolution === "dictionary") return null
  const listId = `correction-countries-${item.id}`
  const count = item.surname_contact_count ?? 1
  if (!open) return <button type="button" disabled={busy} className="text-xs text-primary underline-offset-4 hover:underline disabled:opacity-50" onClick={() => setOpen(true)}>{item.corrected_at ? "Change correction" : "Wrong result?"}</button>
  const submit = async (value: string | null) => { if (await onCorrect(value)) { setOpen(false); setCountry("") } }
  return <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
    <label htmlFor={`correction-${item.id}`} className="block text-xs font-medium">Correct origin for “{item.contact.lastName}”</label>
    <Input id={`correction-${item.id}`} list={listId} className="h-9 bg-background" placeholder="Country, e.g. Burkina Faso" maxLength={80} value={country} disabled={busy} onChange={e => setCountry(e.target.value)} />
    <datalist id={listId}>{SCREENING_COUNTRIES.map(value => <option key={value} value={value} />)}</datalist>
    <p className="text-[11px] leading-relaxed text-muted-foreground">Applies to {count === 1 ? "this contact" : `all ${formatCount(count)} contacts with this surname`} in this run and to future screenings in this workspace. Your own Keep/Review choices stay as they are.</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy || !country.trim()} onClick={() => void submit(country.trim())}>Save country</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void submit(null)}>Origin unclear</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setOpen(false); setCountry("") }}>Cancel</Button>
    </div>
  </div>
}

function Decision({ item }: { item: Item }) {
  return <div className="space-y-1.5"><span className={cn("inline-flex rounded-full px-2.5 py-1 text-xs font-medium", badge[item.decision])}>{labels[item.decision]}</span>
    {item.override_decision ? <p className="text-xs text-muted-foreground">Admin decision</p> : item.status !== "done" && <p className="flex items-center gap-1 text-xs text-muted-foreground">{item.status === "working" ? <><Loader2 aria-hidden="true" className="h-3 w-3 animate-spin motion-reduce:animate-none" />Researching</> : <><Clock3 aria-hidden="true" className="h-3 w-3" />Pending</>}</p>}
  </div>
}

export function AutomatedScreening({ slug }: { slug: string }) {
  const base = `/api/c/${encodeURIComponent(slug)}/admin/screening`
  const [packages, setPackages] = useState<Package[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [selected, setSelected] = useState<number[]>([])
  const [packageQuery, setPackageQuery] = useState("")
  const [view, setView] = useState("setup")
  const [targets, setTargets] = useState<string[]>([...SCREENING_COUNTRIES])
  const [useLuna, setUseLuna] = useState(true)
  const [lookupAvailable, setLookupAvailable] = useState(false)
  const [lookupLimit, setLookupLimit] = useState(50)
  const [researchModels, setResearchModels] = useState<{ id: string; label: string; description: string }[]>([])
  const [researchModel, setResearchModel] = useState("")
  const [corrections, setCorrections] = useState<{ total: number; last30Days: number } | null>(null)
  const [resumeLimit, setResumeLimit] = useState(50)
  const [runId, setRunId] = useState("")
  const [results, setResults] = useState<Results | null>(null)
  const [filter, setFilter] = useState("all")
  const [nameInput, setNameInput] = useState("")
  const [nameQuery, setNameQuery] = useState("")
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [resultsPending, setResultsPending] = useState(false)
  const [resultsError, setResultsError] = useState("")
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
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
    setResearchModels(data.researchModels ?? [])
    setCorrections(data.corrections ?? null)
    setResearchModel(current => current || data.researchModels?.[0]?.id || "")
    if (!initialized.current) {
      initialized.current = true
      if (data.runs[0]) {
        setRunId(data.runs[0].id)
        setTargets(data.runs[0].target_countries)
        setView("results")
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
    try {
      const data = await jsonResponse(await fetch(`${base}/${runId}?decision=${filter}&page=${page}${nameQuery ? `&q=${encodeURIComponent(nameQuery)}` : ""}`, { cache: "no-store" }))
      if (version === requestVersion.current) {
        setResults(data)
        setResultsError("")
        setLastUpdated(new Date())
        setRuns(values => values.map(saved => saved.id === data.run.id ? data.run : saved))
      }
    } catch (e) {
      if (version === requestVersion.current) setResultsError((e as Error).message)
      throw e
    } finally { if (version === requestVersion.current) setResultsPending(false) }
  }, [base, runId, filter, page, nameQuery])

  // Search names across the whole run, not only the page on screen.
  useEffect(() => {
    const value = nameInput.trim()
    const timer = window.setTimeout(() => {
      if (value === nameQuery) return
      requestVersion.current += 1
      setResultsPending(true); setResultsError(""); setNameQuery(value); setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [nameInput, nameQuery])

  useEffect(() => {
    let active = true
    let inFlight = false
    const refresh = async () => {
      if (!active || inFlight) return
      inFlight = true
      try { await refreshResults() } catch { /* The result panel provides its own retry state. */ }
      finally { inFlight = false }
    }
    void refresh()
    const timer = polling ? window.setInterval(() => void refresh(), 5000) : null
    return () => { active = false; requestVersion.current += 1; if (timer) window.clearInterval(timer) }
  }, [refreshResults, polling])

  const run = results?.run
  useEffect(() => { setResumeLimit(run?.lookup_limit ?? 50) }, [run?.id, run?.lookup_limit])

  function chooseRun(id: string) {
    requestVersion.current += 1
    setResults(null); setResultsError(""); setRunId(id); setFilter("all"); setPage(1); setNameInput(""); setNameQuery(""); setNotice(""); setError(""); setLastUpdated(null); setResultsPending(true)
  }

  function changeResults(nextFilter: string, nextPage = 1) {
    requestVersion.current += 1
    setResultsPending(true); setResultsError(""); setFilter(nextFilter); setPage(nextPage)
  }

  async function startRun() {
    setBusy(true); setError(""); setNotice("")
    try {
      const config = JSON.stringify({ selected, targets, useLuna, lookupLimit, researchModel })
      if (startRequest.current?.config !== config) startRequest.current = { config, id: crypto.randomUUID() }
      const data = await jsonResponse(await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: startRequest.current!.id, packageIds: selected, targetCountries: targets, useLuna: useLuna && lookupAvailable, lookupLimit: useLuna && lookupAvailable ? lookupLimit : 0, ...(researchModel ? { researchModel } : {}) }) }))
      startRequest.current = null
      chooseRun(data.run.id); setView("results")
      await refreshOverview()
      setNotice("Screening saved. You can leave this page and return to your results later.")
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  async function action(body: object) {
    setBusy(true); setError("")
    try {
      await jsonResponse(await fetch(`${base}/${runId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }))
      await Promise.all([refreshResults(), refreshOverview()])
      return true
    } catch (e) { setError((e as Error).message); return false }
    finally { setBusy(false) }
  }

  const selectedCount = packages.filter(pkg => selected.includes(pkg.id)).reduce((sum, pkg) => sum + pkg.contactCount, 0)
  const visiblePackages = packages.filter(pkg => `${pkg.name} ${pkg.segment.zipcode} ${pkg.segment.city || ""}`.toLowerCase().includes(packageQuery.trim().toLowerCase()))
  const combinedSelection = [...new Set([...selected, ...visiblePackages.map(pkg => pkg.id)])]
  const combinedCount = packages.filter(pkg => combinedSelection.includes(pkg.id)).reduce((sum, pkg) => sum + pkg.contactCount, 0)
  const researchEnabled = useLuna && lookupAvailable
  const canStart = selected.length > 0 && selected.length <= 10 && selectedCount > 0 && selectedCount <= 25000 && targets.length > 0 && (!researchEnabled || (Number.isInteger(lookupLimit) && lookupLimit >= 1 && lookupLimit <= 1000))
  const filteredCount = results ? filter === "all" ? results.total ?? results.run.contact_count : results.counts[filter as ScreeningDecision] ?? 0 : 0
  const pageCount = Math.max(1, Math.ceil(filteredCount / 100))
  useEffect(() => { if (page > pageCount) { setResultsPending(true); setPage(pageCount) } }, [page, pageCount])
  const progressDone = run?.metrics?.contactsDone ?? run?.surnames_done ?? 0
  const progressTotal = (run?.metrics ? run.contact_count : run?.surname_count) ?? 0
  const progressUnit = run?.metrics ? "contacts" : "unique surnames"
  const progress = progressTotal ? Math.min(100, Math.round(progressDone / progressTotal * 100)) : 0
  const metrics = run?.metrics
  // Old runs have no resolution labels. Do not present missing history as zero hits.
  const breakdownKnown = Boolean(run && metrics && metrics.dictionaryMatches + metrics.cacheHits + metrics.researched + metrics.failed + metrics.notResearched === run.surnames_done)
  const activeRun = run && ["queued", "running"].includes(run.status)

  const reviewSelect = (item: Item) => <select aria-label={`Review ${item.contact.firstName} ${item.contact.lastName}, row ${item.source_row} in ${item.package_name}`} className="h-10 w-full rounded-lg border bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" disabled={busy} value={item.override_decision ?? "suggested"} onChange={e => action({ action: "review", itemId: Number(item.id), decision: e.target.value === "suggested" ? null : e.target.value })}><option value="suggested">Use suggestion</option>{Object.entries(labels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select>

  return <PageFrame eyebrow="Admin tools" title="Automated screening"
    description="Choose ZIP packages, let the dictionary and AI web research do the first pass, then review your results."
    actions={<Button variant="outline" size="sm" disabled={busy || loading} onClick={() => { setError(""); void Promise.all([refreshOverview(), refreshResults()]).catch(e => setError(e.message)) }}><RefreshCw aria-hidden="true" className="mr-2 h-4 w-4" />Refresh</Button>}>
    {error && <div role="alert" className="mb-5 flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm"><AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /><p>{error}</p></div>}
    {notice && <div role="status" className="mb-5 flex items-start gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm"><CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /><p>{notice}</p></div>}
    {loading ? <div role="status" className="flex min-h-64 items-center justify-center gap-3 rounded-2xl border bg-muted/20 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />Loading screening workspace…</div> : <Tabs value={view} onValueChange={setView}>
      <TabsList className="mb-6 grid h-auto w-full grid-cols-2 p-1 sm:inline-flex sm:w-auto">
        <TabsTrigger value="setup" className="gap-1.5 px-3 py-2.5 text-xs sm:gap-2 sm:px-4 sm:text-sm"><Sparkles aria-hidden="true" className="h-4 w-4 shrink-0" />New screening</TabsTrigger>
        <TabsTrigger value="results" className="gap-1.5 px-3 py-2.5 text-xs sm:gap-2 sm:px-4 sm:text-sm"><FolderOpen aria-hidden="true" className="h-4 w-4 shrink-0" />Runs & results{runs.length > 0 && <span className="rounded-full bg-muted px-1.5 text-xs">{runs.length}</span>}</TabsTrigger>
      </TabsList>
      <TabsContent value="setup" className="mt-0 space-y-5">
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(300px,1fr)]">
          <Card className="overflow-hidden">
            <CardHeader className="border-b bg-muted/20"><p className="text-xs font-semibold uppercase tracking-wider text-primary">Step 1</p><CardTitle className="text-lg">Choose your ZIP packages</CardTitle><p className="text-sm leading-relaxed text-muted-foreground">Excel files uploaded through ZIP coverage. Only unassigned packages and your own assignments are shown.</p></CardHeader>
            <CardContent className="space-y-4 pt-5">
              {packages.length > 0 ? <>
                <div className="relative"><Search aria-hidden="true" className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" /><Input aria-label="Search packages by name, ZIP or city" placeholder="Search by ZIP, city or package name" className="pl-9" value={packageQuery} onChange={e => setPackageQuery(e.target.value)} /></div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>{visiblePackages.length} of {packages.length} eligible packages</span><div className="flex gap-3"><button type="button" className="font-medium text-primary underline-offset-4 hover:underline disabled:text-muted-foreground disabled:no-underline" disabled={busy || !visiblePackages.length || combinedSelection.length > 10 || combinedCount > 25000 || combinedSelection.length === selected.length} onClick={() => setSelected(combinedSelection)}>Select visible</button><button type="button" className="underline-offset-4 hover:underline disabled:opacity-40" disabled={busy || !selected.length} onClick={() => setSelected([])}>Clear selection</button></div></div>
                <fieldset disabled={busy} className="max-h-[28rem] space-y-2 overflow-y-auto pr-1"><legend className="sr-only">Eligible ZIP packages</legend>
                  {visiblePackages.map(pkg => {
                    const checked = selected.includes(pkg.id)
                    const atLimit = !checked && (selected.length >= 10 || selectedCount + pkg.contactCount > 25000)
                    return <label key={pkg.id} className={cn("flex items-start gap-3 rounded-xl border p-4 transition-colors", checked ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40", atLimit ? "cursor-not-allowed opacity-50" : "cursor-pointer")}>
                      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-primary" checked={checked} disabled={atLimit} onChange={e => setSelected(ids => e.target.checked ? [...ids, pkg.id] : ids.filter(id => id !== pkg.id))} />
                      <span className="min-w-0 flex-1"><span className="block break-words text-sm font-semibold">{pkg.name}</span><span className="mt-1 block text-xs text-muted-foreground">ZIP {pkg.segment.zipcode} · pages {pkg.segment.pageStart}–{pkg.segment.pageEnd}</span><span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs"><span>{formatCount(pkg.contactCount)} contacts</span><span className="text-muted-foreground">{pkg.isAssignedToViewer ? "Your assignment" : "Unassigned"}</span></span>{atLimit && <span className="mt-2 block text-xs text-muted-foreground">Exceeds the package or contact limit for this run.</span>}</span>
                      {checked && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />}
                    </label>
                  })}
                  {!visiblePackages.length && <p className="py-10 text-center text-sm text-muted-foreground">No packages match this search.</p>}
                </fieldset>
              </> : <div className="rounded-xl border border-dashed px-5 py-10 text-center"><FileSpreadsheet aria-hidden="true" className="mx-auto mb-3 h-8 w-8 text-muted-foreground" /><p className="font-medium">No eligible packages yet</p><p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">Submitted, completed, and other users’ assignments are excluded.</p><Button asChild variant="outline" className="mt-4"><a href={`/c/${encodeURIComponent(slug)}/admin/zip-codes/coverage`}>Open ZIP coverage<ArrowRight aria-hidden="true" className="ml-2 h-4 w-4" /></a></Button></div>}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/50 px-4 py-3 text-sm"><span className="font-medium">{selected.length} / 10 packages selected</span><span className="tabular-nums text-muted-foreground">{formatCount(selectedCount)} / 25,000 contacts</span></div>
            </CardContent>
          </Card>
          <div className="space-y-5 lg:sticky lg:top-6">
            <Card><CardHeader><p className="text-xs font-semibold uppercase tracking-wider text-primary">Step 2</p><CardTitle className="text-lg">Choose the first pass</CardTitle></CardHeader><CardContent className="space-y-4">
              <fieldset disabled={busy} className="space-y-2"><legend className="sr-only">Research mode</legend>
                {[{ luna: false, title: "Dictionary & saved research", description: "Use existing matches. No new paid lookups." }, { luna: true, title: "Add AI web research", description: "Research unmatched surnames in the background." }].map(mode => <label key={mode.title} className={cn("flex items-start gap-3 rounded-xl border p-3", researchEnabled === mode.luna ? "border-primary bg-primary/5" : "border-border", mode.luna && !lookupAvailable ? "cursor-not-allowed opacity-50" : "cursor-pointer")}><input type="radio" name="screening-mode" className="mt-1 accent-primary" checked={researchEnabled === mode.luna} disabled={mode.luna && !lookupAvailable} onChange={() => setUseLuna(mode.luna)} /><span><span className="block text-sm font-medium">{mode.title}</span><span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{mode.description}</span></span></label>)}
              </fieldset>
              {!lookupAvailable && <p className="text-xs text-muted-foreground">AI web research is not configured in this environment.</p>}
              {researchEnabled && researchModels.length > 1 && <div className="space-y-2 rounded-xl bg-muted/40 p-3"><label htmlFor="research-model" className="text-sm font-medium">Research model</label><select id="research-model" className="h-10 w-full rounded-lg border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={researchModel} disabled={busy} onChange={e => setResearchModel(e.target.value)}>{researchModels.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}</select><p className="text-xs leading-relaxed text-muted-foreground">{researchModels.find(model => model.id === researchModel)?.description}</p></div>}
              {researchEnabled && <div className="space-y-2 rounded-xl bg-muted/40 p-3"><label htmlFor="new-lookup-limit" className="flex flex-wrap items-center justify-between gap-3 text-sm font-medium">New lookup limit<Input id="new-lookup-limit" type="number" min={1} max={1000} className="w-24 bg-background" value={lookupLimit} disabled={busy} onChange={e => setLookupLimit(Number(e.target.value))} /></label><p className="text-xs leading-relaxed text-muted-foreground">Uses your OpenRouter credits. Retries count toward this limit; the run pauses when it is reached. Only surnames are sent.</p></div>}
              <details className="rounded-xl border p-3"><summary className="cursor-pointer text-sm font-medium">Target countries <span className="font-normal text-muted-foreground">· {targets.length} selected</span></summary><p className="my-3 text-xs leading-relaxed text-muted-foreground">Used to organize sourced surname evidence. A name does not establish a contact’s nationality or language.</p><div className="mb-3 flex gap-4 text-xs"><button type="button" disabled={busy} className="text-primary underline underline-offset-4" onClick={() => setTargets([...SCREENING_COUNTRIES])}>Select all</button><button type="button" disabled={busy} className="text-muted-foreground underline underline-offset-4" onClick={() => setTargets([])}>Clear</button></div><fieldset disabled={busy} className="grid max-h-64 gap-2 overflow-y-auto"><legend className="sr-only">Target countries</legend>{SCREENING_COUNTRIES.map(country => <label key={country} className="flex items-center gap-2 py-0.5 text-sm"><input type="checkbox" className="accent-primary" checked={targets.includes(country)} onChange={e => setTargets(values => e.target.checked ? [...values, country] : values.filter(value => value !== country))} />{country}</label>)}</fieldset></details>
              {!targets.length && <p className="text-xs text-destructive">Select at least one target country.</p>}
              {researchEnabled && (!Number.isInteger(lookupLimit) || lookupLimit < 1 || lookupLimit > 1000) && <p className="text-xs text-destructive">Enter a lookup limit from 1 to 1,000.</p>}
              <Button className="h-auto min-h-10 w-full flex-wrap py-2" disabled={busy || !canStart} onClick={startRun}>{busy ? <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Sparkles aria-hidden="true" className="mr-2 h-4 w-4" />}Start screening{selected.length > 0 && <span className="ml-1">· {formatCount(selectedCount)} contacts</span>}</Button>
              {!selected.length && <p className="text-center text-xs text-muted-foreground">Choose a package to get started.</p>}
            </CardContent></Card>
            <div className="flex items-start gap-3 px-1 text-xs leading-relaxed text-muted-foreground"><ShieldCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-primary" /><p>Original packages and manual decisions stay intact. Unclear results remain in Review; low priority decisions are reversible. Origin percentages are not estimated.</p></div>
          </div>
        </div>
      </TabsContent>
      <TabsContent value="results" className="mt-0 space-y-5">
        {!runs.length ? <Card><CardContent className="py-16 text-center"><FolderOpen aria-hidden="true" className="mx-auto mb-4 h-9 w-9 text-muted-foreground" /><h2 className="text-lg font-semibold">Your screening results will appear here</h2><p className="mt-2 text-sm text-muted-foreground">Start with a ZIP package. Dictionary matches are available before new research finishes.</p><Button className="mt-5" onClick={() => setView("setup")}>Create a screening<ArrowRight aria-hidden="true" className="ml-2 h-4 w-4" /></Button></CardContent></Card> : <>
          <div className="flex flex-col gap-2"><label htmlFor="saved-screening" className="text-sm font-medium">Saved screening</label><select id="saved-screening" className="h-11 min-w-0 w-full truncate rounded-lg border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={runId} disabled={busy} onChange={e => chooseRun(e.target.value)}>{runs.map(saved => <option key={saved.id} value={saved.id}>{new Date(saved.created_at).toLocaleString()} · {saved.package_snapshots.map(pkg => pkg.name).join(", ")} · {statuses[saved.status]}</option>)}</select></div>
          {!run && !resultsError && <div role="status" className="flex min-h-48 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />Loading saved results…</div>}
          {!run && resultsError && <div role="alert" className="rounded-xl border border-destructive/30 p-5 text-sm"><p>{resultsError}</p><Button variant="outline" className="mt-3" onClick={() => void refreshResults().catch(() => {})}>Retry loading results</Button></div>}
          {run && results && <>
            <Card className="overflow-hidden"><CardHeader className="space-y-4 border-b bg-muted/20">
              <div className="flex flex-wrap items-start justify-between gap-4"><div className="space-y-2"><div className="flex flex-wrap items-center gap-2"><CardTitle className="text-lg">{run.status === "completed" ? "Ready to review" : run.status === "cancelled" ? "Screening ended" : "Screening progress"}</CardTitle><span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", activeRun ? "bg-primary/10 text-primary" : run.status === "completed" ? badge.keep : badge.review)}>{activeRun && <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin motion-reduce:animate-none" />}{statuses[run.status]}</span></div><p className="text-xs text-muted-foreground">{run.package_snapshots.length} {run.package_snapshots.length === 1 ? "package" : "packages"} · started {new Date(run.created_at).toLocaleString()}</p></div>
                <div className="flex flex-wrap gap-2">
                  {activeRun && <Button size="sm" variant="outline" disabled={busy} onClick={() => action({ action: "pause" })}><Pause aria-hidden="true" className="mr-2 h-4 w-4" />Pause</Button>}
                  {["running", "queued", "paused"].includes(run.status) && <AlertDialog><AlertDialogTrigger asChild><Button size="sm" variant="outline" disabled={busy}><Square aria-hidden="true" className="mr-2 h-4 w-4" />End run</Button></AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>End this screening?</AlertDialogTitle><AlertDialogDescription>Saved results will remain available to review and export. This run cannot be resumed after ending it. To stop temporarily, use Pause. A lookup already in progress may still finish.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Keep run</AlertDialogCancel><AlertDialogAction onClick={() => action({ action: "cancel" })}>End run</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>}
                  <Button size="sm" asChild><a href={`${base}/${run.id}?download=csv`}><Download aria-hidden="true" className="mr-2 h-4 w-4" />Export candidates</a></Button>
                </div>
              </div>
              <div><div className="mb-2 flex items-center justify-between gap-3 text-xs"><span className="text-muted-foreground">{formatCount(progressDone)} of {formatCount(progressTotal)} {progressUnit} processed</span><span className="font-medium tabular-nums">{progress}%</span></div><div role="progressbar" aria-label={`${progressUnit} processed`} aria-valuemin={0} aria-valuemax={Math.max(progressTotal, 1)} aria-valuenow={progressDone} aria-valuetext={`${progressDone} of ${progressTotal} ${progressUnit} processed`} className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary motion-safe:transition-[width] motion-safe:duration-500" style={{ width: `${progress}%` }} /></div></div>
              <p className="text-xs leading-relaxed text-muted-foreground">{activeRun ? "Updates automatically. You can leave this page while research continues." : "Saved results remain available here."} Export includes Keep and Review, including names awaiting research.</p>
            </CardHeader><CardContent className="pt-5">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[{ title: "Contacts in run", value: run.contact_count, hint: "Original package rows" }, { title: "Keep", value: results.counts.keep ?? 0, hint: "Dictionary or sourced matches" }, { title: "Review", value: results.counts.review ?? 0, hint: "Uncertain or awaiting research" }, { title: "Luna lookups", value: run.lookup_count, hint: `of ${formatCount(run.lookup_limit)} allowed` }].map(stat => <div key={stat.title} className="min-w-0 rounded-xl border p-3 sm:p-4"><p className="text-xs text-muted-foreground">{stat.title}</p><p className="my-1 text-2xl font-semibold tabular-nums tracking-tight">{formatCount(stat.value)}</p><p className="text-[11px] leading-relaxed text-muted-foreground">{stat.hint}</p></div>)}</div>
              {metrics && <details className="mt-4 rounded-xl border px-4 py-3"><summary className="cursor-pointer text-sm font-medium">Processing details <span className="font-normal text-muted-foreground">· {formatCount(run.surnames_done)} / {formatCount(run.surname_count)} surnames</span></summary><dl className="mt-4 grid gap-4 text-xs sm:grid-cols-3"><div><dt className="text-muted-foreground">Dictionary / saved research</dt><dd className="mt-1 font-medium">{breakdownKnown ? `${formatCount(metrics.dictionaryMatches)} / ${formatCount(metrics.cacheHits)} surnames` : "Not recorded for this earlier run"}</dd></div><div><dt className="text-muted-foreground">Researching / waiting to retry</dt><dd className="mt-1 font-medium">{metrics.inFlight} / {metrics.waitingRetry} surnames</dd></div><div><dt className="text-muted-foreground">Flagged for review / corrected</dt><dd className="mt-1 font-medium">{formatCount(metrics.flagged ?? 0)} / {formatCount(metrics.corrected ?? 0)} surnames</dd></div><div><dt className="text-muted-foreground">Average successful lookup</dt><dd className="mt-1 font-medium">{metrics.avgLookupMs === null ? "No timing available yet" : `${(metrics.avgLookupMs / 1000).toFixed(1)} seconds`}</dd></div></dl><p className="mt-3 text-xs leading-relaxed text-muted-foreground">Repeated surnames are researched together. The names covering more contacts go first.</p></details>}
              {activeRun && metrics?.providerCooldownUntil && <p role="status" className="mt-4 rounded-xl bg-muted/50 p-3 text-sm">The research service is limiting requests. New lookups will wait until after {formatTime(metrics.providerCooldownUntil)}; your progress is saved.</p>}
              {activeRun && metrics && metrics.waitingRetry > 0 && !metrics.providerCooldownUntil && <p role="status" className="mt-3 text-xs text-muted-foreground">{metrics.waitingRetry} surname(s) are waiting for another attempt{metrics.nextRetryAt ? ` after ${formatTime(metrics.nextRetryAt)}` : ""}. Other available work continues.</p>}
              {(run.last_error || run.stalled || results.unavailablePackageCount > 0) && <div role="status" className="mt-4 space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm leading-relaxed"><div className="flex items-center gap-2 font-medium"><AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />Attention needed</div>{run.last_error && <p>{run.last_error}</p>}{run.stalled && <p>No progress has been saved for five minutes. Restart to recover the remaining work.</p>}{results.unavailablePackageCount > 0 && <p>{results.unavailablePackageCount} package(s) are no longer eligible. Their saved results remain visible for reference but are excluded from new exports.</p>}</div>}
              {(run.status === "paused" || run.stalled) && <div className="mt-4 flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-end sm:justify-between"><div className="space-y-2"><label htmlFor="resume-lookup-limit" className="text-sm font-medium">Total lookup allowance for this run</label><Input id="resume-lookup-limit" className="w-32" type="number" min={Math.max(1, run.lookup_count)} max={1000} disabled={busy} value={resumeLimit} onChange={e => setResumeLimit(Number(e.target.value))} /><p className="text-xs text-muted-foreground">Includes {run.lookup_count} previous calls. Raise it if the lookup limit was reached.</p></div><Button disabled={busy || results.unavailablePackageCount > 0 || !Number.isInteger(resumeLimit) || resumeLimit < Math.max(1, run.lookup_count) || resumeLimit > 1000} onClick={() => action({ action: "resume", lookupLimit: resumeLimit })}><Play aria-hidden="true" className="mr-2 h-4 w-4" />{run.stalled ? "Restart stalled run" : "Resume screening"}</Button></div>}
            </CardContent></Card>
            <Card><CardHeader className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><CardTitle className="text-lg">Review results</CardTitle><p role="status" className="mt-1 text-xs text-muted-foreground">{busy ? "Saving changes…" : "Change any suggestion below. Your decisions are saved automatically."}</p>{corrections && corrections.total > 0 && <p className="mt-1 text-xs text-muted-foreground">Research mistakes reported in this workspace: {formatCount(corrections.total)} ({formatCount(corrections.last30Days)} in the last 30 days).</p>}</div><span className="text-xs text-muted-foreground">{lastUpdated ? `Updated ${lastUpdated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Updating…"}</span></div>
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" aria-label="Filter screening results">{["all", "keep", "review", "low_priority"].map(value => <Button key={value} size="sm" variant={filter === value ? "default" : "outline"} aria-pressed={filter === value} disabled={busy || resultsPending} onClick={() => { if (filter !== value) changeResults(value) }} className="justify-between gap-3">{value === "all" ? "All contacts" : labels[value as ScreeningDecision]}<span className="tabular-nums opacity-80">{formatCount(value === "all" ? results.total ?? run.contact_count : results.counts[value as ScreeningDecision] ?? 0)}</span></Button>)}</div>
              <div className="relative max-w-sm"><Search aria-hidden="true" className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" /><Input type="search" aria-label="Search this screening by name" placeholder="Search names in this screening, e.g. Allen" className="pl-9" value={nameInput} onChange={e => setNameInput(e.target.value)} /></div>
              {nameQuery && <p className="text-xs text-muted-foreground">Showing contacts matching “{nameQuery}” across the whole run. <button type="button" className="text-primary underline-offset-4 hover:underline" onClick={() => setNameInput("")}>Clear search</button></p>}
            </CardHeader><CardContent className="space-y-4">
              {resultsError ? <div role="alert" className="rounded-xl border border-destructive/30 p-5 text-sm"><p>Results could not be refreshed: {resultsError}</p><Button variant="outline" className="mt-3" onClick={() => void refreshResults().catch(() => {})}>Retry loading results</Button></div> : resultsPending ? <div role="status" className="flex min-h-48 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />Loading results…</div> : <>
                <div className="hidden overflow-x-auto rounded-xl border md:block"><table className="w-full text-left text-sm"><caption className="sr-only">Screening results and editable admin decisions</caption><thead className="bg-muted/50 text-xs text-muted-foreground"><tr><th scope="col" className="p-4 font-medium">Contact / package</th><th scope="col" className="p-4 font-medium">Decision</th><th scope="col" className="min-w-64 p-4 font-medium">Evidence</th><th scope="col" className="min-w-40 p-4 font-medium">Your review</th></tr></thead><tbody>{results.items.map(item => <tr key={item.id} className="border-t align-top"><td className="p-4"><p className="font-medium">{item.contact.firstName} {item.contact.lastName}</p><p className="mt-1 text-xs text-muted-foreground">{item.contact.city} {item.contact.zipcode}</p><p className="mt-2 text-xs text-muted-foreground">{item.package_name} · row {item.source_row}</p></td><td className="p-4"><Decision item={item} /></td><td className="p-4"><Evidence item={item} /></td><td className="space-y-3 p-4">{reviewSelect(item)}<CorrectionControl item={item} busy={busy} onCorrect={country => action({ action: "correct", surname: item.surname, country })} /></td></tr>)}</tbody></table></div>
                <div className="space-y-3 md:hidden">{results.items.map(item => <article key={item.id} className="space-y-4 rounded-xl border p-4"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="break-words text-sm font-semibold">{item.contact.firstName} {item.contact.lastName}</h3><p className="mt-1 text-xs text-muted-foreground">{item.contact.city} {item.contact.zipcode}</p><p className="mt-1 text-xs text-muted-foreground">{item.package_name} · row {item.source_row}</p></div><Decision item={item} /></div><Evidence item={item} /><div className="space-y-1.5"><p className="text-xs font-medium">Your review</p>{reviewSelect(item)}<CorrectionControl item={item} busy={busy} onCorrect={country => action({ action: "correct", surname: item.surname, country })} /></div></article>)}</div>
                {!results.items.length && <div className="rounded-xl border border-dashed px-4 py-12 text-center"><CheckCircle2 aria-hidden="true" className="mx-auto mb-3 h-7 w-7 text-muted-foreground" /><p className="text-sm font-medium">No contacts in this view</p><p className="mt-1 text-xs text-muted-foreground">{nameQuery ? "No names match this search with this filter." : "Choose another filter to see the rest of the run."}</p></div>}
              </>}
              <nav aria-label="Results pages" className="flex flex-wrap items-center justify-between gap-3 border-t pt-4"><Button size="sm" variant="outline" disabled={busy || resultsPending || page <= 1} onClick={() => changeResults(filter, page - 1)}><ChevronLeft aria-hidden="true" className="mr-1 h-4 w-4" />Previous</Button><span className="text-xs tabular-nums text-muted-foreground">Page {page} of {pageCount} · {formatCount(filteredCount)} contacts</span><Button size="sm" variant="outline" disabled={busy || resultsPending || page >= pageCount} onClick={() => changeResults(filter, page + 1)}>Next<ChevronRight aria-hidden="true" className="ml-1 h-4 w-4" /></Button></nav>
            </CardContent></Card>
            <ScreeningRelease base={base} runId={run.id} runActive={Boolean(activeRun)} />
          </>}
        </>}
      </TabsContent>
    </Tabs>}
  </PageFrame>
}
