import { NextRequest, NextResponse } from "next/server"
import { validateMutationOrigin } from "@/lib/auth"
import { requireScreeningAdmin } from "@/lib/screening-access"
import type { PoolClient } from "pg"
import { pool } from "@/lib/db"
import { evidenceVerdict, listScreeningRuns, validRunId } from "@/lib/screening-jobs"
import { normalizeSurname, validSurname } from "@/lib/surname-countries"
import { safeCsvCell } from "@/lib/screening-policy"
import { dispatchScreeningRun } from "@/lib/screening-dispatch"
import { recheckRunDecisions } from "@/lib/screening-release"
import { eligibleScreeningPackageIds, SCREENING_PACKAGE_ELIGIBILITY, SCREENING_PACKAGE_JOINS, SCREENING_UNAVAILABLE_MESSAGE } from "@/lib/screening-packages"
import { apiError, assertMultiTenantEnabled } from "../../../../_shared"

type Context = { params: { slug: string; id: string } }
const decisions = ["keep", "review", "low_priority"]
const itemSelect = `SELECT i.id,i.package_id,i.package_name,i.source_row,i.contact,i.override_decision,
  i.surname,t.status,t.reason,t.origins,t.evidence_kind,
  t.resolution,t.flag,t.corrected_at,t.attempts,t.not_before,t.last_outcome,t.last_duration_ms,t.contact_count surname_contact_count,
  COALESCE(i.override_decision,t.decision) decision
  FROM screening_items i JOIN screening_tasks t ON t.run_id=i.run_id AND t.surname=i.surname`

export async function GET(req: NextRequest, { params }: Context) {
  try {
    assertMultiTenantEnabled()
    const auth = await requireScreeningAdmin(params.slug)
    if (!validRunId(params.id)) return NextResponse.json({ error: "Screening run not found." }, { status: 404 })
    const [run] = await listScreeningRuns(auth.congregation.id, params.id)
    if (!run) return NextResponse.json({ error: "Screening run not found." }, { status: 404 })
    const packageIds = run.package_snapshots.map((pkg: { id: number }) => pkg.id)
    const eligibleIds = await eligibleScreeningPackageIds(pool, auth.congregation.id, auth.user.id, packageIds)
    const unavailablePackageCount = packageIds.length - eligibleIds.length
    const filter = req.nextUrl.searchParams.get("decision") ?? "all"
    if (filter !== "all" && !decisions.includes(filter)) return NextResponse.json({ error: "Invalid result filter." }, { status: 400 })
    if (req.nextUrl.searchParams.get("download") === "csv") {
      // Read eligibility and export rows in the same database snapshot.
      const items = await pool.query(`${itemSelect} WHERE i.run_id=$3 AND i.congregation_id=$1
        AND i.package_id IN (SELECT cp.id ${SCREENING_PACKAGE_JOINS}
          WHERE cp.congregation_id=$1 AND ${SCREENING_PACKAGE_ELIGIBILITY})
        AND COALESCE(i.override_decision,t.decision)<>'low_priority' ORDER BY i.package_id,i.source_row`, [auth.congregation.id, auth.user.id, params.id])
      const rows: unknown[][] = [["First Name", "Last Name", "Address", "City", "Zipcode", "Phone", "Screening", "Reason", "Package", "Source Row", "Source URLs"]]
      for (const row of items.rows) {
        const c = row.contact
        rows.push([c.firstName,c.lastName,c.address,c.city,c.zipcode,c.phone,row.decision,
          row.status === "done" ? row.reason : "Not researched yet; kept for review.",row.package_name,row.source_row,
          row.origins.flatMap((origin: { sources: { url: string }[] }) => origin.sources.map(source => source.url)).join(" ")])
      }
      return new NextResponse("\uFEFF" + rows.map(row => row.map(safeCsvCell).join(",")).join("\r\n"), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename="screening-${params.id.slice(0,8)}-candidates.csv"` },
      })
    }
    const parsedPage = Number(req.nextUrl.searchParams.get("page") ?? 1)
    if (!Number.isSafeInteger(parsedPage) || parsedPage < 1 || parsedPage > 500) return NextResponse.json({ error: "Invalid page." }, { status: 400 })
    // Finished runs are brought up to today's rules, so older results match what release hands out.
    if (!["queued", "running"].includes(run.status)) await recheckRunDecisions(pool, params.id, run.target_countries ?? [])
    // Optional name search across the whole run: first name, last name or full name.
    const query = (req.nextUrl.searchParams.get("q") ?? "").trim().replace(/\s+/g, " ").slice(0, 80)
    const pattern = query ? `%${query.replace(/[\\%_]/g, match => `\\${match}`)}%` : ""
    const nameMatch = `($5='' OR i.contact->>'lastName' ILIKE $5 OR i.contact->>'firstName' ILIKE $5
      OR concat_ws(' ',i.contact->>'firstName',i.contact->>'lastName') ILIKE $5)`
    const [items, counts] = await Promise.all([
      pool.query(`${itemSelect} WHERE i.run_id=$1 AND i.congregation_id=$2 AND ($3='all' OR COALESCE(i.override_decision,t.decision)=$3) AND ${nameMatch}
        ORDER BY i.package_id,i.source_row LIMIT 100 OFFSET $4`, [params.id, auth.congregation.id, filter, (parsedPage - 1) * 100, pattern]),
      pool.query(`SELECT COALESCE(i.override_decision,t.decision) decision,count(*)::int count
        FROM screening_items i JOIN screening_tasks t ON t.run_id=i.run_id AND t.surname=i.surname
        WHERE i.run_id=$1 AND i.congregation_id=$2 AND ${nameMatch.replaceAll("$5", "$3")} GROUP BY COALESCE(i.override_decision,t.decision)`, [params.id, auth.congregation.id, pattern]),
    ])
    const countMap = Object.fromEntries(counts.rows.map(row => [row.decision, row.count]))
    const total = counts.rows.reduce((sum, row) => sum + row.count, 0)
    return NextResponse.json({ run, items: items.rows, counts: countMap, total, query, page: parsedPage, unavailablePackageCount }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return apiError(error) }
}

export async function PATCH(req: NextRequest, { params }: Context) {
  let client: PoolClient | undefined
  try {
    assertMultiTenantEnabled()
    validateMutationOrigin(req)
    const auth = await requireScreeningAdmin(params.slug)
    if (!validRunId(params.id)) return NextResponse.json({ error: "Screening run not found." }, { status: 404 })
    const body = await req.json()
    client = await pool.connect()
    await client.query("BEGIN")
    const found = await client.query(`SELECT *, (status IN ('queued','running') AND updated_at<NOW()-INTERVAL '5 minutes') stalled
      FROM screening_runs WHERE id=$1 AND congregation_id=$2 FOR UPDATE`, [params.id, auth.congregation.id])
    const run = found.rows[0]
    if (!run) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Screening run not found." }, { status: 404 }) }
    let resumeGeneration: number | null = null
    let auditMetadata: object = body.action === "review" ? { itemId: body.itemId, decision: body.decision } : { lookupLimit: body.lookupLimit }
    if (body.action === "pause" || body.action === "cancel") {
      if (["completed", "cancelled"].includes(run.status)) { await client.query("ROLLBACK"); return NextResponse.json({ error: "This run has already finished." }, { status: 409 }) }
      await client.query(`UPDATE screening_runs SET status=$3,updated_at=NOW() WHERE id=$1 AND congregation_id=$2`,
        [params.id,auth.congregation.id,body.action === "pause" ? "paused" : "cancelled"])
    } else if (body.action === "resume") {
      if (run.status !== "paused" && !run.stalled) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Only paused or stalled runs can be resumed." }, { status: 409 }) }
      const packageIds = run.package_snapshots.map((pkg: { id: number }) => pkg.id)
      const eligibleIds = await eligibleScreeningPackageIds(client, auth.congregation.id, auth.user.id, packageIds, true)
      if (eligibleIds.length !== packageIds.length) { await client.query("ROLLBACK"); return NextResponse.json({ error: SCREENING_UNAVAILABLE_MESSAGE }, { status: 409 }) }
      const limit = Number(body.lookupLimit ?? run.lookup_limit)
      if (!Number.isInteger(limit) || limit < run.lookup_count || limit < 1 || limit > 1000) { await client.query("ROLLBACK"); return NextResponse.json({ error: "The lookup limit must cover previous calls and be at most 1,000." }, { status: 400 }) }
      resumeGeneration = run.generation + 1
      // The administrator resuming becomes the responsible actor; access is rechecked in each task.
      await client.query(`UPDATE screening_runs SET status='queued',generation=$3,workflow_id=NULL,last_error=NULL,
        lookup_limit=$4,execution_user_id=$5,updated_at=NOW() WHERE id=$1 AND congregation_id=$2`,
        [params.id,auth.congregation.id,resumeGeneration,limit,auth.user.id])
    } else if (body.action === "review") {
      const itemId = Number(body.itemId)
      if (!Number.isSafeInteger(itemId) || itemId < 1 || (body.decision !== null && !decisions.includes(body.decision))) {
        await client.query("ROLLBACK"); return NextResponse.json({ error: "Choose a valid result and decision." }, { status: 400 })
      }
      const changed = await client.query(`UPDATE screening_items SET override_decision=$4,reviewed_by_user_id=$5,reviewed_at=NOW()
        WHERE id=$1 AND run_id=$2 AND congregation_id=$3 RETURNING id`, [itemId,params.id,auth.congregation.id,body.decision,auth.user.id])
      if (!changed.rows.length) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Result not found." }, { status: 404 }) }
    } else if (body.action === "correct") {
      // Corrects the research for one surname: every contact with it in this run, later
      // screenings in this workspace and, for platform owners, every workspace.
      const surname = normalizeSurname(body.surname)
      const country = body.country === null ? null : typeof body.country === "string" ? body.country.trim().replace(/\s+/g, " ") : undefined
      if (!validSurname(surname) || country === undefined || (country !== null && (!country || country.length > 80 || /[\u0000-\u001f\u007f-\u009f]/.test(country)))) {
        await client.query("ROLLBACK"); return NextResponse.json({ error: "Choose a surname and a country, or mark the origin as unclear." }, { status: 400 })
      }
      const found = await client.query(`SELECT status,decision,flag,origins,resolution FROM screening_tasks WHERE run_id=$1 AND surname=$2 FOR UPDATE`, [params.id, surname])
      const task = found.rows[0]
      if (!task) { await client.query("ROLLBACK"); return NextResponse.json({ error: "Result not found." }, { status: 404 }) }
      if (task.status !== "done") { await client.query("ROLLBACK"); return NextResponse.json({ error: "Wait until research for this surname finishes, then correct it." }, { status: 409 }) }
      if (task.resolution === "dictionary") { await client.query("ROLLBACK"); return NextResponse.json({ error: "This surname matches the French dictionary. Change the dictionary to correct it." }, { status: 409 }) }
      const origins = country ? [{ country, explanation: "Corrected by an administrator after manual review.", sources: [] }] : []
      const verdict = evidenceVerdict(surname, run.target_countries, "correction", origins)
      await client.query(`UPDATE screening_tasks SET decision=$3,reason=$4,origins=$5::jsonb,evidence_kind='correction',resolution='manual_cache',
        flag=NULL,corrected_at=NOW(),corrected_by_user_id=$6 WHERE run_id=$1 AND surname=$2`,
        [params.id, surname, verdict.decision, verdict.reason, JSON.stringify(origins), auth.user.id])
      await client.query(`INSERT INTO screening_surname_corrections(congregation_id,surname,origins,corrected_by_user_id)
        VALUES($1,$2,$3::jsonb,$4) ON CONFLICT(congregation_id,surname) DO UPDATE
        SET origins=EXCLUDED.origins,corrected_by_user_id=EXCLUDED.corrected_by_user_id,updated_at=NOW()`,
        [auth.congregation.id, surname, JSON.stringify(origins), auth.user.id])
      // Only platform owners may change the research every workspace shares.
      const sharedPlatformWide = Boolean(auth.user.isPlatformAdmin && country)
      if (sharedPlatformWide) {
        await client.query(`INSERT INTO platform_surname_origin_cache(surname,origins,reviewed_at,reviewed_by_user_id) VALUES($1,$2::jsonb,NOW(),$3)
          ON CONFLICT(surname) DO UPDATE SET origins=EXCLUDED.origins,updated_at=NOW(),reviewed_at=NOW(),reviewed_by_user_id=EXCLUDED.reviewed_by_user_id`,
          [surname, JSON.stringify(origins), auth.user.id])
      }
      auditMetadata = { surname, country, sharedPlatformWide, previousDecision: task.decision, previousFlag: task.flag,
        previousCountries: (task.origins ?? []).map((origin: { country: string }) => origin.country) }
    } else { await client.query("ROLLBACK"); return NextResponse.json({ error: "Unknown screening action." }, { status: 400 }) }
    // Audit the action in the same transaction as its state change.
    await client.query(`INSERT INTO audit_events(actor_user_id,congregation_id,action,target_type,target_id,metadata)
      VALUES($1,$2,$3,'screening_run',$4,$5::jsonb)`, [auth.user.id,auth.congregation.id,`screening.${body.action}`,params.id,
      JSON.stringify(auditMetadata)])
    await client.query("COMMIT")
    if (resumeGeneration !== null) await dispatchScreeningRun(params.id, resumeGeneration)
    return NextResponse.json({ ok: true })
  } catch (error) { if (client) await client.query("ROLLBACK").catch(() => undefined); return apiError(error) }
  finally { client?.release() }
}
