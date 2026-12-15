import { createHash, randomUUID } from "crypto"
import { pool } from "@/lib/db"
import { getDictionarySet } from "@/lib/dictionary"
import { normalizeSurname, validSurname } from "@/lib/surname-countries"
import { researchSurnameOrigins } from "@/lib/surname-research"
import { SCREENING_VERSION, screenSurname } from "@/lib/screening-policy"
import { eligibleScreeningPackageIds, SCREENING_PACKAGE_ELIGIBILITY, SCREENING_PACKAGE_JOINS, SCREENING_UNAVAILABLE_MESSAGE } from "@/lib/screening-packages"

export const SCREENING_MAX_CONTACTS = 25_000
export const validRunId = (id: string) => /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id)
export class ScreeningError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export async function createScreeningRun(input: {
  congregationId: number; userId: number; packageIds: number[];
  targets: string[]; useLuna: boolean; lookupLimit: number; requestId: string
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
    const tasks = new Map<string, { surname: string; status: string; decision: string; reason: string; origins: unknown[]; evidence_kind: string | null }>()
    const items: object[] = []
    for (const row of packages.rows) {
      for (const [index, contact] of row.contacts.entries()) {
        const surname = normalizeSurname(String(contact.lastName ?? ""))
        const result = screenSurname({ surname, dictionary, targets: input.targets })
        const pending = input.useLuna && validSurname(surname) && result.decision !== "keep"
        tasks.set(surname, { surname, status: pending ? "pending" : "done", ...result, origins: [], evidence_kind: null })
        items.push({ package_id: row.id, package_name: row.name, source_row: index + 1, surname, contact })
      }
    }
    // Reuse free research even when new paid Luna lookups are switched off.
    const surnames = [...tasks.keys()]
    const available = await client.query(
      `SELECT surname,origins,'manual' AS kind,0 priority FROM platform_surname_origin_cache
         WHERE surname=ANY($1::text[]) AND reviewed_at IS NOT NULL
       UNION ALL
       SELECT surname,origins,'origin' AS kind,1 priority FROM screening_surname_evidence
         WHERE surname=ANY($1::text[]) AND version=$2 AND origins IS NOT NULL
           AND updated_at>NOW()-INTERVAL '180 days' ORDER BY priority`, [surnames,SCREENING_VERSION],
    )
    const reused = new Set<string>()
    for (const cached of available.rows) {
      const task = tasks.get(cached.surname)!
      if (task.decision === "keep" || reused.has(cached.surname)) continue
      reused.add(cached.surname)
      Object.assign(task, screenSurname({ surname: task.surname, dictionary: new Set(), targets: input.targets,
        evidence: { kind: cached.kind, origins: cached.origins } }),
        { status: "done", origins: cached.origins, evidence_kind: cached.kind })
    }
    const id = input.requestId
    const snapshots = packages.rows.map(row => ({ id: Number(row.id), name: row.name,
      assignmentRevision: row.assignment_revision,
      contentHash: createHash("sha256").update(JSON.stringify(row.contacts)).digest("hex") }))
    const dictionaryVersion = createHash("sha256").update([...dictionary].sort().join("\n")).digest("hex")
    const status = [...tasks.values()].some(task => task.status === "pending") ? "queued" : "completed"
    await client.query(
      `INSERT INTO screening_runs(id,congregation_id,created_by_user_id,execution_user_id,status,target_countries,
        dictionary_version,policy_version,package_snapshots,use_luna,lookup_limit)
       VALUES($1,$2,$3,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)`,
      [id, input.congregationId, input.userId, status, input.targets, dictionaryVersion,
        SCREENING_VERSION, JSON.stringify(snapshots), input.useLuna, input.lookupLimit],
    )
    await client.query(
      `INSERT INTO screening_tasks(run_id,surname,status,decision,reason,origins,evidence_kind)
       SELECT $1,surname,status,decision,reason,origins,evidence_kind FROM jsonb_to_recordset($2::jsonb)
       AS task(surname TEXT,status TEXT,decision TEXT,reason TEXT,origins JSONB,evidence_kind TEXT)`, [id, JSON.stringify([...tasks.values()])],
    )
    await client.query(
      `INSERT INTO screening_items(run_id,congregation_id,package_id,package_name,source_row,surname,contact)
       SELECT $1,$2,package_id,package_name,source_row,surname,contact
       FROM jsonb_to_recordset($3::jsonb) AS item(package_id BIGINT,package_name TEXT,source_row INT,surname TEXT,contact JSONB)`,
      [id, input.congregationId, JSON.stringify(items)],
    )
    await client.query(`INSERT INTO audit_events(actor_user_id,congregation_id,action,target_type,target_id,metadata)
      VALUES($1,$2,'screening.created','screening_run',$3,$4::jsonb)`,
      [input.userId,input.congregationId,id,JSON.stringify({ packageIds: input.packageIds, lookupLimit: input.lookupLimit, useLuna: input.useLuna })])
    await client.query("COMMIT")
    return { id, status, generation: 1, existing: false }
  } catch (error) { await client.query("ROLLBACK"); throw error }
  finally { client.release() }
}

export async function listScreeningRuns(congregationId: number, id?: string) {
  const result = await pool.query(
    `SELECT r.*, (r.status IN ('queued','running') AND r.updated_at<NOW()-INTERVAL '5 minutes') stalled,
       (SELECT count(*)::int FROM screening_tasks t WHERE t.run_id=r.id) surname_count,
       (SELECT count(*)::int FROM screening_tasks t WHERE t.run_id=r.id AND t.status='done') surnames_done,
       (SELECT count(*)::int FROM screening_items i WHERE i.run_id=r.id) contact_count
     FROM screening_runs r WHERE congregation_id=$1 ${id ? "AND id=$2" : ""}
     ORDER BY created_at DESC LIMIT 30`, id ? [congregationId, id] : [congregationId],
  )
  return result.rows
}

// A durable Workflow step processes one surname. All state and leases live in Postgres,
// so a duplicate delivery or another run cannot race an active research request.
export async function processScreeningItem(runId: string, generation: number): Promise<"next" | "wait" | "stop"> {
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
    if (!run || run.generation !== generation || !["queued", "running"].includes(run.status)) { await client.query("COMMIT"); return "stop" }
    if (!run.authorized) {
      await client.query(`UPDATE screening_runs SET status='paused',last_error='The initiating administrator no longer has access.',updated_at=NOW() WHERE id=$1`, [runId])
      await client.query("COMMIT"); return "stop"
    }
    const packageIds = run.package_snapshots.map((pkg: { id: number }) => pkg.id)
    const eligible = await eligibleScreeningPackageIds(client, run.congregation_id, run.execution_user_id, packageIds, true)
    if (eligible.length !== packageIds.length) {
      await client.query(`UPDATE screening_runs SET status='paused',last_error=$2,updated_at=NOW() WHERE id=$1`, [runId, SCREENING_UNAVAILABLE_MESSAGE])
      await client.query("COMMIT"); return "stop"
    }
    await client.query(`UPDATE screening_runs SET status='running',updated_at=NOW() WHERE id=$1`, [runId])
    const next = await client.query(
      `SELECT * FROM screening_tasks WHERE run_id=$1 AND (status='pending' OR (status='working' AND lease_until<NOW()))
       ORDER BY surname LIMIT 1 FOR UPDATE SKIP LOCKED`, [runId],
    )
    task = next.rows[0]
    if (!task) {
      const outstanding = await client.query(`SELECT 1 FROM screening_tasks WHERE run_id=$1 AND status<>'done' LIMIT 1`, [runId])
      if (!outstanding.rows.length) await client.query(`UPDATE screening_runs SET status='completed',updated_at=NOW(),last_error=NULL WHERE id=$1`, [runId])
      await client.query("COMMIT"); return outstanding.rows.length ? "wait" : "stop"
    }
    const manual = await client.query(`SELECT origins FROM platform_surname_origin_cache WHERE surname=$1 AND reviewed_at IS NOT NULL`, [task.surname])
    const cached = await client.query(`SELECT origins FROM screening_surname_evidence WHERE surname=$1 AND version=$2 AND origins IS NOT NULL AND updated_at>NOW()-INTERVAL '180 days'`, [task.surname, SCREENING_VERSION])
    const evidence = manual.rows[0] ?? cached.rows[0]
    if (evidence) {
      const verdict = screenSurname({ surname: task.surname, dictionary: new Set(), targets: run.target_countries,
        evidence: { kind: manual.rows[0] ? "manual" : "origin", origins: evidence.origins } })
      await client.query(`UPDATE screening_tasks SET status='done',decision=$3,reason=$4,origins=$5::jsonb,evidence_kind=$6,lease_until=NULL WHERE run_id=$1 AND surname=$2`,
        [runId, task.surname, verdict.decision, verdict.reason, JSON.stringify(evidence.origins), manual.rows[0] ? "manual" : "origin"])
      await client.query("COMMIT"); return "next"
    }
    // An expired lease may represent an uncertain provider response. Count each new
    // dispatch; do not claim that billing can be exactly-once across a network failure.
    if (task.attempts >= 2) {
      await client.query(`UPDATE screening_tasks SET status='done',decision='review',reason='Research did not finish after two attempts. Review manually.',lease_until=NULL WHERE run_id=$1 AND surname=$2`, [runId, task.surname])
      await client.query("COMMIT"); return "next"
    }
    if (!process.env.OPENROUTER_API_KEY || run.lookup_count >= run.lookup_limit) {
      await client.query(`UPDATE screening_runs SET status='paused',last_error=$2,updated_at=NOW() WHERE id=$1`,
        [runId, !process.env.OPENROUTER_API_KEY ? "Luna research is not configured." : "Lookup limit reached. Increase the limit and resume, or use the results already available."])
      await client.query("COMMIT"); return "stop"
    }
    const claimed = await client.query(
      `INSERT INTO screening_surname_evidence(surname,version,lease_token,lease_until) VALUES($1,$2,$3,NOW()+INTERVAL '3 minutes')
       ON CONFLICT(surname,version) DO UPDATE SET lease_token=EXCLUDED.lease_token,lease_until=EXCLUDED.lease_until
       WHERE (screening_surname_evidence.lease_until IS NULL OR screening_surname_evidence.lease_until<NOW())
         AND (screening_surname_evidence.origins IS NULL OR screening_surname_evidence.updated_at<=NOW()-INTERVAL '180 days')
       RETURNING surname`, [task.surname, SCREENING_VERSION, lease],
    )
    if (!claimed.rows.length) { await client.query("COMMIT"); return "wait" }
    await client.query(`UPDATE screening_tasks SET status='working',lease_token=$3,lease_until=NOW()+INTERVAL '3 minutes',attempts=attempts+1 WHERE run_id=$1 AND surname=$2`, [runId, task.surname, lease])
    await client.query(`UPDATE screening_runs SET lookup_count=lookup_count+1 WHERE id=$1`, [runId])
    await client.query("COMMIT")
  } catch (error) { await client.query("ROLLBACK"); throw error }
  finally { client.release() }

  try {
    const origins = await researchSurnameOrigins(task.surname, process.env.OPENROUTER_API_KEY!, 8)
    await pool.query(`UPDATE screening_surname_evidence SET origins=$4::jsonb,updated_at=NOW(),lease_until=NULL WHERE surname=$1 AND version=$2 AND lease_token=$3`,
      [task.surname, SCREENING_VERSION, lease, JSON.stringify(origins)])
    const verdict = screenSurname({ surname: task.surname, dictionary: new Set(), targets: run.target_countries, evidence: { kind: "origin", origins } })
    await pool.query(`UPDATE screening_tasks SET status='done',decision=$4,reason=$5,origins=$6::jsonb,evidence_kind='origin',lease_until=NULL WHERE run_id=$1 AND surname=$2 AND lease_token=$3`,
      [runId, task.surname, lease, verdict.decision, verdict.reason, JSON.stringify(origins)])
  } catch {
    // Keep private contact data, provider response bodies and keys out of error output.
    await pool.query(`UPDATE screening_surname_evidence SET lease_until=NULL WHERE surname=$1 AND version=$2 AND lease_token=$3`, [task.surname, SCREENING_VERSION, lease])
    await pool.query(`UPDATE screening_tasks SET status=CASE WHEN attempts<2 THEN 'pending' ELSE 'done' END,
      decision='review',reason='Luna research was unavailable. This surname remains for review.',lease_until=NULL
      WHERE run_id=$1 AND surname=$2 AND lease_token=$3`, [runId, task.surname, lease])
  }
  return "next"
}
