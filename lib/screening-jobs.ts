import { createHash, randomUUID } from "crypto"
import { pool } from "@/lib/db"
import { getDictionarySet } from "@/lib/dictionary"
import { normalizeSurname, validSurname } from "@/lib/surname-countries"
import { researchSurnameOrigins } from "@/lib/surname-research"
import { SCREENING_VERSION, screenSurname } from "@/lib/screening-policy"
import type { SurnameOrigin } from "@/lib/surname-origins"
import { DEFAULT_SCREENING_MODEL, type ScreeningResearchModel } from "@/lib/screening-models"
import { classifyResearchFailure, SCREENING_MAX_ATTEMPTS, screeningGlobalConcurrency } from "@/lib/screening-failures"
import { eligibleScreeningPackageIds, SCREENING_PACKAGE_ELIGIBILITY, SCREENING_PACKAGE_JOINS, SCREENING_UNAVAILABLE_MESSAGE } from "@/lib/screening-packages"

export const SCREENING_MAX_CONTACTS = 25_000

// Shared research stays reusable for 3 years when its strongest origin has at least two
// sources; empty or single-source results expire after 60 days so they are researched again.
export function evidenceFreshSql(table: string) {
  return `(${table}.updated_at>NOW()-CASE WHEN jsonb_array_length(${table}.origins)>0
    AND jsonb_array_length(COALESCE(${table}.origins->0->'sources','[]'::jsonb))>=2
    THEN INTERVAL '3 years' ELSE INTERVAL '60 days' END)`
}

// Where saved evidence came from: a workspace admin's correction, platform-reviewed
// research, or shared AI research. Corrections and reviews are trusted as given.
export type EvidenceSource = "correction" | "manual" | "origin"
export function evidenceVerdict(surname: string, targets: string[], source: EvidenceSource, origins: SurnameOrigin[]) {
  const verdict = screenSurname({ surname, dictionary: new Set(), targets, evidence: { kind: source === "origin" ? "origin" : "manual", origins } })
  if (source === "correction") verdict.reason = origins.length
    ? verdict.reason.replace("Reviewed surname", "Administrator-corrected surname")
    : "An administrator marked this surname's origin as unclear. Review manually."
  return { ...verdict, evidence_kind: source, resolution: source === "origin" ? "evidence_cache" : "manual_cache" }
}
export const validRunId = (id: string) => /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id)
export class ScreeningError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export async function createScreeningRun(input: {
  congregationId: number; userId: number; packageIds: number[];
  targets: string[]; useLuna: boolean; lookupLimit: number; requestId: string; researchModel?: ScreeningResearchModel
}) {
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    await client.query(`SELECT id FROM congregations WHERE id=$1 FOR UPDATE`, [input.congregationId])
    const previous = await client.query(`SELECT id,status,generation FROM screening_runs WHERE id=$1 AND congregation_id=$2`, [input.requestId,input.congregationId])
    if (previous.rows[0]) { await client.query("COMMIT"); return { ...previous.rows[0], existing: true } }
    const active = await client.query(`SELECT count(*)::int count FROM screening_runs WHERE congregation_id=$1 AND status IN ('queued','running')`, [input.congregationId])
    if (active.rows[0].count >= 3) throw new ScreeningError(409, "This workspace already has three active runs. Pause or finish one first.")
    // Lock packages while freezing the source, never while doing remote research.
    const packages = await client.query(
      `SELECT cp.id,cp.name,cp.contacts,cp.assignment_revision ${SCREENING_PACKAGE_JOINS}
       WHERE cp.congregation_id=$1 AND ${SCREENING_PACKAGE_ELIGIBILITY} AND cp.id=ANY($3::bigint[])
       ORDER BY cp.id FOR SHARE OF cp,s`, [input.congregationId, input.userId, input.packageIds],
    )
    if (packages.rows.length !== input.packageIds.length) throw new ScreeningError(404, SCREENING_UNAVAILABLE_MESSAGE)
    const total = packages.rows.reduce((n, row) => n + row.contacts.length, 0)
    if (!total || total > SCREENING_MAX_CONTACTS) throw new ScreeningError(400, `Choose packages containing between 1 and ${SCREENING_MAX_CONTACTS.toLocaleString()} contacts in total.`)
    const dictionary = await getDictionarySet(client)
    const tasks = new Map<string, { surname: string; status: string; decision: string; reason: string; origins: unknown[];
      evidence_kind: string | null; contact_count: number; resolution: string | null; flag: string | null }>()
    const items: object[] = []
    for (const row of packages.rows) {
      for (const [index, contact] of row.contacts.entries()) {
        const surname = normalizeSurname(String(contact.lastName ?? ""))
        const result = screenSurname({ surname, dictionary, targets: input.targets })
        const pending = input.useLuna && validSurname(surname) && result.decision !== "keep"
        const count = (tasks.get(surname)?.contact_count ?? 0) + 1
        tasks.set(surname, { surname, status: pending ? "pending" : "done", ...result, origins: [], evidence_kind: null, contact_count: count,
          resolution: result.decision === "keep" ? "dictionary" : pending ? null : "not_researched" })
        items.push({ package_id: row.id, package_name: row.name, source_row: index + 1, surname, contact })
      }
    }
    // Reuse free research even when new paid Luna lookups are switched off.
    const surnames = [...tasks.keys()]
    const available = await client.query(
      `SELECT surname,origins,'correction' AS kind,-1 priority FROM screening_surname_corrections
         WHERE surname=ANY($1::text[]) AND congregation_id=$3
       UNION ALL
       SELECT surname,origins,'manual' AS kind,0 priority FROM platform_surname_origin_cache
         WHERE surname=ANY($1::text[]) AND reviewed_at IS NOT NULL
       UNION ALL
       SELECT surname,origins,'origin' AS kind,1 priority FROM screening_surname_evidence
         WHERE surname=ANY($1::text[]) AND version=$2 AND origins IS NOT NULL
           AND ${evidenceFreshSql("screening_surname_evidence")} ORDER BY priority`, [surnames,SCREENING_VERSION,input.congregationId],
    )
    const reused = new Set<string>()
    for (const cached of available.rows) {
      const task = tasks.get(cached.surname)!
      if (task.decision === "keep" || reused.has(cached.surname)) continue
      reused.add(cached.surname)
      Object.assign(task, evidenceVerdict(task.surname, input.targets, cached.kind, cached.origins), { status: "done", origins: cached.origins })
    }
    const id = input.requestId
    const snapshots = packages.rows.map(row => ({ id: Number(row.id), name: row.name,
      assignmentRevision: row.assignment_revision,
      contentHash: createHash("sha256").update(JSON.stringify(row.contacts)).digest("hex") }))
    const dictionaryVersion = createHash("sha256").update([...dictionary].sort().join("\n")).digest("hex")
    const status = [...tasks.values()].some(task => task.status === "pending") ? "queued" : "completed"
    await client.query(
      `INSERT INTO screening_runs(id,congregation_id,created_by_user_id,execution_user_id,status,target_countries,
        dictionary_version,policy_version,package_snapshots,use_luna,lookup_limit,research_model)
       VALUES($1,$2,$3,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)`,
      [id, input.congregationId, input.userId, status, input.targets, dictionaryVersion,
        SCREENING_VERSION, JSON.stringify(snapshots), input.useLuna, input.lookupLimit, input.researchModel ?? DEFAULT_SCREENING_MODEL],
    )
    await client.query(
      `INSERT INTO screening_tasks(run_id,surname,status,decision,reason,origins,evidence_kind,contact_count,resolution,flag)
       SELECT $1,surname,status,decision,reason,origins,evidence_kind,contact_count,resolution,flag FROM jsonb_to_recordset($2::jsonb)
       AS task(surname TEXT,status TEXT,decision TEXT,reason TEXT,origins JSONB,evidence_kind TEXT,contact_count INT,resolution TEXT,flag TEXT)`, [id, JSON.stringify([...tasks.values()])],
    )
    await client.query(
      `INSERT INTO screening_items(run_id,congregation_id,package_id,package_name,source_row,surname,contact)
       SELECT $1,$2,package_id,package_name,source_row,surname,contact
       FROM jsonb_to_recordset($3::jsonb) AS item(package_id BIGINT,package_name TEXT,source_row INT,surname TEXT,contact JSONB)`,
      [id, input.congregationId, JSON.stringify(items)],
    )
    await client.query(`INSERT INTO audit_events(actor_user_id,congregation_id,action,target_type,target_id,metadata)
      VALUES($1,$2,'screening.created','screening_run',$3,$4::jsonb)`,
      [input.userId,input.congregationId,id,JSON.stringify({ packageIds: input.packageIds, lookupLimit: input.lookupLimit, useLuna: input.useLuna, researchModel: input.researchModel ?? DEFAULT_SCREENING_MODEL })])
    await client.query("COMMIT")
    return { id, status, generation: 1, existing: false }
  } catch (error) { await client.query("ROLLBACK"); throw error }
  finally { client.release() }
}

export async function listScreeningRuns(congregationId: number, id?: string) {
  const result = await pool.query(
    `SELECT r.*, (r.status IN ('queued','running') AND r.updated_at<NOW()-INTERVAL '5 minutes') stalled,
       m.surname_count, m.surnames_done,
       (SELECT count(*)::int FROM screening_items i WHERE i.run_id=r.id) contact_count,
       json_build_object(
         'contactsDone', m.contacts_done, 'dictionaryMatches', m.dictionary_matches, 'cacheHits', m.cache_hits,
         'researched', m.researched, 'failed', m.failed, 'notResearched', m.not_researched,
         'pending', m.pending, 'inFlight', m.in_flight, 'waitingRetry', m.waiting_retry, 'nextRetryAt', m.next_retry_at,
         'avgLookupMs', m.avg_lookup_ms, 'maxLookupMs', m.max_lookup_ms, 'researchTimeMs', m.research_time_ms,
         'flagged', m.flagged, 'corrected', m.corrected,
         'providerCooldownUntil', (SELECT cooldown_until FROM screening_provider_state WHERE id=1 AND cooldown_until>NOW())
       ) metrics
     FROM screening_runs r CROSS JOIN LATERAL (
       SELECT count(*)::int surname_count, count(*) FILTER (WHERE t.status='done')::int surnames_done,
         COALESCE(sum(t.contact_count) FILTER (WHERE t.status='done'),0)::int contacts_done,
         count(*) FILTER (WHERE t.resolution='dictionary')::int dictionary_matches,
         count(*) FILTER (WHERE t.resolution IN ('manual_cache','evidence_cache'))::int cache_hits,
         count(*) FILTER (WHERE t.resolution='luna')::int researched,
         count(*) FILTER (WHERE t.resolution='failed')::int failed,
         count(*) FILTER (WHERE t.resolution='not_researched')::int not_researched,
         count(*) FILTER (WHERE t.status='pending')::int pending,
         count(*) FILTER (WHERE t.status='working' AND t.lease_until>NOW())::int in_flight,
         count(*) FILTER (WHERE t.status='pending' AND t.not_before>NOW())::int waiting_retry,
         min(t.not_before) FILTER (WHERE t.status='pending' AND t.not_before>NOW()) next_retry_at,
         round(avg(t.last_duration_ms) FILTER (WHERE t.resolution='luna'))::int avg_lookup_ms,
         max(t.last_duration_ms) FILTER (WHERE t.resolution='luna') max_lookup_ms,
         COALESCE(sum(t.total_duration_ms),0)::bigint research_time_ms,
         count(*) FILTER (WHERE t.status='done' AND t.flag IS NOT NULL)::int flagged,
         count(*) FILTER (WHERE t.corrected_at IS NOT NULL)::int corrected
       FROM screening_tasks t WHERE t.run_id=r.id) m
     WHERE r.congregation_id=$1 ${id ? "AND r.id=$2" : ""}
     ORDER BY r.created_at DESC LIMIT 30`, id ? [congregationId, id] : [congregationId],
  )
  return result.rows.map(row => ({ ...row, metrics: { ...row.metrics, researchTimeMs: Number(row.metrics.researchTimeMs) } }))
}

export type ScreeningStep = { action: "next" } | { action: "stop" } | { action: "wait"; waitMs: number } | { action: "idle"; waitMs: number }
const DEFAULT_WAIT_MS = 10_000
const CAPACITY_WAIT_MS = 5_000
const clampWait = (ms: number) => Math.min(300_000, Math.max(2_000, Math.ceil(ms)))

// Kept for callers that only need the action; "idle" means nothing is claimable now.
export async function processScreeningItem(runId: string, generation: number): Promise<"next" | "wait" | "stop"> {
  const step = await processScreeningStep(runId, generation)
  return step.action === "idle" ? "wait" : step.action
}

// A durable Workflow step claims one surname. Several lanes may run it at once: the run
// row lock serializes claims, and an advisory lock serializes the shared provider cap.
// All state and leases live in Postgres, so a duplicate delivery or another run cannot
// race an active research request.
export async function processScreeningStep(runId: string, generation: number): Promise<ScreeningStep> {
  const client = await pool.connect()
  let task: any
  let run: any
  const lease = randomUUID()
  try {
    await client.query("BEGIN")
    const current = await client.query(
      `SELECT r.*, (c.status='active' AND (u.is_platform_admin OR EXISTS(SELECT 1 FROM congregation_memberships m
         WHERE m.user_id=r.execution_user_id AND m.congregation_id=r.congregation_id
         AND m.role='admin' AND m.status='active'))) AS authorized
       FROM screening_runs r JOIN users u ON u.id=r.execution_user_id
       JOIN congregations c ON c.id=r.congregation_id WHERE r.id=$1 FOR UPDATE OF r`, [runId],
    )
    run = current.rows[0]
    if (!run || run.generation !== generation || !["queued", "running"].includes(run.status)) { await client.query("COMMIT"); return { action: "stop" } }
    if (!run.authorized) {
      await client.query(`UPDATE screening_runs SET status='paused',last_error='The initiating administrator no longer has access.',updated_at=NOW() WHERE id=$1`, [runId])
      await client.query("COMMIT"); return { action: "stop" }
    }
    const packageIds = run.package_snapshots.map((pkg: { id: number }) => pkg.id)
    const eligible = await eligibleScreeningPackageIds(client, run.congregation_id, run.execution_user_id, packageIds, true)
    if (eligible.length !== packageIds.length) {
      await client.query(`UPDATE screening_runs SET status='paused',last_error=$2,updated_at=NOW() WHERE id=$1`, [runId, SCREENING_UNAVAILABLE_MESSAGE])
      await client.query("COMMIT"); return { action: "stop" }
    }
    await client.query(`UPDATE screening_runs SET status='running',updated_at=NOW() WHERE id=$1`, [runId])
    // Surnames affecting the most contacts go first. Surnames whose shared evidence is
    // being researched by another run are skipped, not waited on, so unrelated work continues.
    const next = await client.query(
      `SELECT t.* FROM screening_tasks t
       WHERE t.run_id=$1 AND (t.status='pending' OR (t.status='working' AND t.lease_until<NOW()))
         AND (t.not_before IS NULL OR t.not_before<=NOW())
         AND NOT EXISTS (SELECT 1 FROM screening_surname_evidence e
           WHERE e.surname=t.surname AND e.version=$2 AND e.lease_until>NOW())
       ORDER BY t.contact_count DESC, t.surname LIMIT 1 FOR UPDATE OF t SKIP LOCKED`, [runId, SCREENING_VERSION],
    )
    task = next.rows[0]
    if (!task) {
      const remaining = (await client.query(
        `SELECT count(*) FILTER (WHERE status<>'done')::int outstanding,
           count(*) FILTER (WHERE status='pending')::int pending,
           count(*) FILTER (WHERE status='pending' AND (not_before IS NULL OR not_before<=NOW()))::int blocked,
           EXTRACT(EPOCH FROM min(not_before) FILTER (WHERE status='pending' AND not_before>NOW())-NOW())*1000 backoff_ms
         FROM screening_tasks WHERE run_id=$1`, [runId])).rows[0]
      if (!remaining.outstanding) {
        await client.query(`UPDATE screening_runs SET status='completed',updated_at=NOW(),last_error=NULL WHERE id=$1`, [runId])
        await client.query("COMMIT"); return { action: "stop" }
      }
      await client.query("COMMIT")
      // Only in-flight surnames remain: extra lanes may finish while one lane keeps watch.
      if (!remaining.pending) return { action: "idle", waitMs: DEFAULT_WAIT_MS }
      const backoff = remaining.backoff_ms === null ? Infinity : Number(remaining.backoff_ms)
      return { action: "wait", waitMs: clampWait(remaining.blocked ? Math.min(DEFAULT_WAIT_MS, backoff) : backoff) }
    }
    const saved = await client.query(
      `SELECT origins,'correction' kind,0 priority FROM screening_surname_corrections WHERE congregation_id=$3 AND surname=$1
       UNION ALL SELECT origins,'manual' kind,1 priority FROM platform_surname_origin_cache WHERE surname=$1 AND reviewed_at IS NOT NULL
       UNION ALL SELECT origins,'origin' kind,2 priority FROM screening_surname_evidence
         WHERE surname=$1 AND version=$2 AND origins IS NOT NULL AND ${evidenceFreshSql("screening_surname_evidence")}
       ORDER BY priority LIMIT 1`, [task.surname, SCREENING_VERSION, run.congregation_id])
    const evidence = saved.rows[0]
    if (evidence) {
      const verdict = evidenceVerdict(task.surname, run.target_countries, evidence.kind, evidence.origins)
      await client.query(`UPDATE screening_tasks SET status='done',decision=$3,reason=$4,origins=$5::jsonb,evidence_kind=$6,lease_until=NULL,
          not_before=NULL,resolution=$7,flag=$8 WHERE run_id=$1 AND surname=$2`,
        [runId, task.surname, verdict.decision, verdict.reason, JSON.stringify(evidence.origins), verdict.evidence_kind, verdict.resolution, verdict.flag])
      await client.query("COMMIT"); return { action: "next" }
    }
    // An expired lease may represent an uncertain provider response. Count each new
    // dispatch; do not claim that billing can be exactly-once across a network failure.
    if (task.attempts >= SCREENING_MAX_ATTEMPTS) {
      await client.query(`UPDATE screening_tasks SET status='done',decision='review',reason='Research did not finish after two attempts. Review manually.',
        lease_until=NULL,not_before=NULL,resolution='failed' WHERE run_id=$1 AND surname=$2`, [runId, task.surname])
      await client.query("COMMIT"); return { action: "next" }
    }
    if (!process.env.OPENROUTER_API_KEY || run.lookup_count >= run.lookup_limit) {
      await client.query(`UPDATE screening_runs SET status='paused',last_error=$2,updated_at=NOW() WHERE id=$1`,
        [runId, !process.env.OPENROUTER_API_KEY ? "Luna research is not configured." : "Lookup limit reached. Increase the limit and resume, or use the results already available."])
      await client.query("COMMIT"); return { action: "stop" }
    }
    // Shared provider gate across every run and workspace. Taken last, after all row
    // locks this transaction needs except the evidence row, so lock order is consistent.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('screening-provider-calls'))`)
    const gate = (await client.query(
      `SELECT EXTRACT(EPOCH FROM (SELECT cooldown_until FROM screening_provider_state WHERE id=1)-NOW())*1000 cooldown_ms,
         (SELECT count(*)::int FROM screening_surname_evidence WHERE lease_until>NOW()) in_flight`)).rows[0]
    if (gate.cooldown_ms !== null && Number(gate.cooldown_ms) > 0) { await client.query("COMMIT"); return { action: "wait", waitMs: clampWait(Number(gate.cooldown_ms)) } }
    if (gate.in_flight >= screeningGlobalConcurrency()) { await client.query("COMMIT"); return { action: "wait", waitMs: CAPACITY_WAIT_MS } }
    const claimed = await client.query(
      `INSERT INTO screening_surname_evidence(surname,version,lease_token,lease_until) VALUES($1,$2,$3,NOW()+INTERVAL '3 minutes')
       ON CONFLICT(surname,version) DO UPDATE SET lease_token=EXCLUDED.lease_token,lease_until=EXCLUDED.lease_until
       WHERE (screening_surname_evidence.lease_until IS NULL OR screening_surname_evidence.lease_until<NOW())
         AND (screening_surname_evidence.origins IS NULL OR NOT ${evidenceFreshSql("screening_surname_evidence")})
       RETURNING surname`, [task.surname, SCREENING_VERSION, lease],
    )
    if (!claimed.rows.length) { await client.query("COMMIT"); return { action: "next" } }
    await client.query(`UPDATE screening_tasks SET status='working',lease_token=$3,lease_until=NOW()+INTERVAL '3 minutes',attempts=attempts+1,not_before=NULL
      WHERE run_id=$1 AND surname=$2`, [runId, task.surname, lease])
    await client.query(`UPDATE screening_runs SET lookup_count=lookup_count+1 WHERE id=$1`, [runId])
    await client.query("COMMIT")
  } catch (error) { await client.query("ROLLBACK"); throw error }
  finally { client.release() }

  const started = Date.now()
  let origins: Awaited<ReturnType<typeof researchSurnameOrigins>>
  try {
    origins = await researchSurnameOrigins(task.surname, process.env.OPENROUTER_API_KEY!, 8, run.research_model ?? DEFAULT_SCREENING_MODEL)
  } catch (error) {
    // Keep private contact data, provider response bodies and keys out of stored outcomes.
    const elapsed = Date.now() - started
    const failure = classifyResearchFailure(error)
    await pool.query(`UPDATE screening_surname_evidence SET lease_until=NULL WHERE surname=$1 AND version=$2 AND lease_token=$3`, [task.surname, SCREENING_VERSION, lease])
    if (failure.outcome === "rate_limited") {
      await pool.query(`UPDATE screening_provider_state SET last_rate_limited_at=NOW(),
        cooldown_until=GREATEST(COALESCE(cooldown_until,NOW()),NOW()+make_interval(secs=>$1::double precision)) WHERE id=1`, [failure.delaySeconds])
    }
    await pool.query(`UPDATE screening_tasks SET
        status=CASE WHEN attempts<$4 THEN 'pending' ELSE 'done' END,
        resolution=CASE WHEN attempts<$4 THEN resolution ELSE 'failed' END,
        not_before=CASE WHEN attempts<$4 AND $5::double precision>0 THEN NOW()+make_interval(secs=>$5::double precision) ELSE NULL END,
        decision='review',reason='Luna research was unavailable. This surname remains for review.',lease_until=NULL,
        last_outcome=$6,last_http_status=$7::int,last_duration_ms=$8::int,total_duration_ms=total_duration_ms+$8::int
      WHERE run_id=$1 AND surname=$2 AND lease_token=$3`,
      [runId, task.surname, lease, SCREENING_MAX_ATTEMPTS, failure.transient ? failure.delaySeconds : 0, failure.outcome, failure.httpStatus, elapsed])
    return { action: "next" }
  }
  const elapsed = Date.now() - started
  await pool.query(`UPDATE screening_surname_evidence SET origins=$4::jsonb,research_model=$5,updated_at=NOW(),lease_until=NULL WHERE surname=$1 AND version=$2 AND lease_token=$3`,
    [task.surname, SCREENING_VERSION, lease, JSON.stringify(origins), run.research_model ?? DEFAULT_SCREENING_MODEL])
  const verdict = screenSurname({ surname: task.surname, dictionary: new Set(), targets: run.target_countries, evidence: { kind: "origin", origins } })
  await pool.query(`UPDATE screening_tasks SET status='done',decision=$4,reason=$5,origins=$6::jsonb,evidence_kind='origin',lease_until=NULL,
      resolution='luna',flag=$9,last_outcome=$7,last_http_status=NULL,last_duration_ms=$8::int,total_duration_ms=total_duration_ms+$8::int,researched_at=NOW()
    WHERE run_id=$1 AND surname=$2 AND lease_token=$3`,
    [runId, task.surname, lease, verdict.decision, verdict.reason, JSON.stringify(origins), origins.length ? "found" : "no_origin", elapsed, verdict.flag])
  return { action: "next" }
}
