import { randomUUID } from "node:crypto"
import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const state = vi.hoisted(() => ({ db: null as any, tenant: 1, admin: true, platform: true, research: vi.fn(), dispatch: vi.fn() }))
vi.mock("@/lib/db-pool", () => ({ pool: {
  query: (sql: string, args?: unknown[]) => state.db.query(sql, args),
  connect: async () => ({ query: (sql: string, args?: unknown[]) => state.db.query(sql, args), release() {} }),
} }))
vi.mock("@/lib/auth", async (original) => {
  const auth = await original<typeof import("@/lib/auth")>()
  return { ...auth, requireCongregationAdmin: async () => {
    if (!state.admin) throw new auth.AuthError(404, "Workspace not found")
    return { user: { id: 1, isPlatformAdmin: state.platform }, congregation: { id: state.tenant }, membership: { role: "admin" } }
  } }
})
vi.mock("@/lib/surname-research", () => ({ researchSurnameOrigins: state.research }))
vi.mock("@/lib/screening-dispatch", () => ({ dispatchScreeningRun: state.dispatch }))

const query = (sql: string, args?: unknown[]) => state.db.query(sql, args)
const context = (id: string) => ({ params: { slug: "central-french-alexandria", id } })
const contact = (surname: string) => ({ firstName: "Example", lastName: surname, address: "1 Test Street", city: "Example", zipcode: "12345", phone: "555" })
const origin = (country = "France", sources = 2) => ({ country, explanation: "Test fixture, not a real surname claim",
  sources: Array.from({ length: sources }, (_, index) => ({ title: "Example source", url: `https://example.test/source-${index}` })) })
async function create(contacts = [contact("Testunmappedalpha"), contact("Testunmappedalpha"), contact("Dupont")], options: Record<string, unknown> = {}) {
  const { createScreeningRun } = await import("@/lib/screening-jobs")
  await query(`UPDATE contact_packages SET contacts=$1,contact_count=$2 WHERE id=1`, [JSON.stringify(contacts), contacts.length])
  return createScreeningRun({ congregationId: 1, userId: 1, packageIds: [1], targets: ["France", "Haiti"], useLuna: true, lookupLimit: 10, requestId: randomUUID(), ...options })
}
async function work(id: string, generation = 1) {
  const { processScreeningItem } = await import("@/lib/screening-jobs")
  for (let i = 0; i < 20; i++) {
    const next = await processScreeningItem(id, generation)
    if (next !== "next") return next
  }
  throw new Error("Test worker did not finish")
}
const request = (url: string, method = "GET", body?: object) => new NextRequest(url, {
  method, headers: { origin: "https://search.example", host: "search.example", "Content-Type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
})

beforeAll(async () => {
  state.db = new PGlite()
  const { runMigrations } = await import("@/lib/migrations")
  await runMigrations()
  await query(`INSERT INTO users(id,email,display_name,password_hash) VALUES(1,'screening@example.test','Test Admin','test')`)
  await query(`INSERT INTO users(id,email,display_name,password_hash) VALUES(3,'other@example.test','Other Member','test')`)
  await query(`INSERT INTO congregations(name,slug) VALUES('Other','screening-other')`)
  await query(`INSERT INTO congregation_memberships(user_id,congregation_id,role) VALUES(1,1,'admin')`)
  for (const tenant of [1, 2]) {
    const zip = await query(`INSERT INTO zt_zipcodes(congregation_id,zipcode,city,total_pages) VALUES($1,'12345','Example',20) RETURNING id`, [tenant])
    const segment = await query(`INSERT INTO zt_segments(congregation_id,zipcode_id,page_start,page_end) VALUES($1,$2,1,5) RETURNING id`, [tenant,zip.rows[0].id])
    await query(`INSERT INTO contact_packages(id,congregation_id,segment_id,uploaded_by_user_id,name,visibility,contacts,contact_count)
      VALUES($1,$2,$3,1,'Test package','private',$4,1)`, [tenant,tenant,segment.rows[0].id,JSON.stringify([contact("Testunmappedalpha")])])
  }
})
afterAll(async () => { await state.db?.close(); delete process.env.OPENROUTER_API_KEY })
beforeEach(async () => {
  state.tenant = 1; state.admin = true; state.platform = true
  process.env.MULTI_TENANT_ENABLED = "true"; process.env.OPENROUTER_API_KEY = "test-only"
  state.research.mockReset().mockResolvedValue([origin()]); state.dispatch.mockReset().mockResolvedValue(undefined)
  await query("DELETE FROM screening_runs")
  await query("DELETE FROM screening_surname_evidence")
  await query("UPDATE screening_provider_state SET cooldown_until=NULL,last_rate_limited_at=NULL")
  delete process.env.SCREENING_GLOBAL_CONCURRENCY
  await query("DELETE FROM platform_surname_origin_cache")
  await query("DELETE FROM screening_surname_corrections")
  await query("DELETE FROM dictionary_suggestion_dismissals")
  await query("DELETE FROM submissions")
  await query("DELETE FROM audit_events")
  await query("UPDATE zt_segments SET owner='',owner_user_id=NULL,status='Not started'")
  await query("UPDATE contact_packages SET screening=NULL,saved_progress=NULL,visibility='private'")
  await query("UPDATE congregation_memberships SET status='active',role='admin' WHERE user_id=1")
})

describe("admin screening with PostgreSQL", () => {
  it("freezes source rows, deduplicates surnames, and keeps dictionary hits without AI", async () => {
    const run = await create()
    expect((await query("SELECT count(*)::int count FROM screening_tasks WHERE run_id=$1", [run.id])).rows[0].count).toBe(2)
    expect((await query("SELECT decision,status FROM screening_tasks WHERE run_id=$1 AND surname='dupont'", [run.id])).rows[0]).toEqual({ decision: "keep", status: "done" })
    await query(`UPDATE contact_packages SET contacts=$1 WHERE id=1`, [JSON.stringify([contact("Changed later")])])
    await work(run.id)
    expect(state.research).toHaveBeenCalledTimes(1)
    expect(state.research).toHaveBeenCalledWith("testunmappedalpha", "test-only", 8, "openai/gpt-6-luna")
    const items = await query("SELECT contact FROM screening_items WHERE run_id=$1 ORDER BY source_row", [run.id])
    expect(items.rows[0].contact).toEqual(contact("Testunmappedalpha"))
    expect((await query("SELECT status,lookup_count FROM screening_runs WHERE id=$1", [run.id])).rows[0]).toEqual({ status: "completed", lookup_count: 1 })
  })
  it("runs dictionary-only without a key and leaves misses in review", async () => {
    delete process.env.OPENROUTER_API_KEY
    const run = await create(undefined, { useLuna: false, lookupLimit: 0 })
    expect(run.status).toBe("completed")
    expect((await query("SELECT decision FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedalpha'", [run.id])).rows[0].decision).toBe("review")
    expect(state.research).not.toHaveBeenCalled()
  })
  it("reuses free evidence even when new paid lookups are disabled", async () => {
    await work((await create()).id)
    delete process.env.OPENROUTER_API_KEY
    const run = await create(undefined, { useLuna: false, lookupLimit: 0 })
    expect(run.status).toBe("completed")
    expect((await query("SELECT decision FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedalpha'", [run.id])).rows[0].decision).toBe("keep")
    expect(state.research).toHaveBeenCalledTimes(1)
  })
  it("replays the same create request without duplicating a run", async () => {
    const requestId = randomUUID()
    const first = await create(undefined, { requestId })
    const second = await create(undefined, { requestId })
    expect(first.id).toBe(second.id)
    expect(second.existing).toBe(true)
    expect((await query("SELECT count(*)::int count FROM screening_runs")).rows[0].count).toBe(1)
  })
  it("rejects packages belonging to another congregation", async () => {
    await expect(create(undefined, { packageIds: [2] })).rejects.toMatchObject({ status: 404 })
    expect((await query("SELECT count(*)::int count FROM screening_runs")).rows[0].count).toBe(0)
  })
  it.each([
    ["another member's unopened assignment", "UPDATE zt_segments SET owner='Other Member',owner_user_id=3 WHERE congregation_id=1"],
    ["another member's work in progress", "UPDATE zt_segments SET owner='Other Member',owner_user_id=3,status='In progress' WHERE congregation_id=1"],
    ["a legacy named assignment", "UPDATE zt_segments SET owner='Legacy Member' WHERE congregation_id=1"],
    ["a completed package", "UPDATE zt_segments SET status='Completed' WHERE congregation_id=1"],
  ])("hides and rejects %s, even from a forged create request", async (_name, sql) => {
    await query(sql)
    const { GET, POST } = await import("@/app/api/c/[slug]/admin/screening/route")
    expect((await (await GET(request("https://search.example/api/runs"), context(randomUUID()))).json()).packages).toEqual([])
    const response = await POST(request("https://search.example/api/runs", "POST", {
      requestId: randomUUID(), packageIds: [1], targetCountries: ["France"], useLuna: true, lookupLimit: 5,
    }), context(randomUUID()))
    expect(response.status).toBe(404)
    expect((await query("SELECT count(*)::int count FROM screening_runs")).rows[0].count).toBe(0)
    expect(state.dispatch).not.toHaveBeenCalled()
  })
  it("allows unassigned packages and the administrator's own assignment", async () => {
    const { GET } = await import("@/app/api/c/[slug]/admin/screening/route")
    expect((await (await GET(request("https://search.example/api/runs"), context(randomUUID()))).json()).packages.map((pkg: any) => pkg.id)).toEqual([1])
    await query("UPDATE zt_segments SET owner='Test Admin',owner_user_id=1,status='In progress' WHERE congregation_id=1")
    expect((await create()).status).toBe("queued")
  })
  it.each(["1-5", " 1 – 5 ", "1 to 5", "3—8", "5-10"])("excludes submitted overlapping pages %s even when archived and the package was released", async range => {
    await query(`INSERT INTO submissions(congregation_id,user_id,territory_zipcode,territory_page_range,contacts,archived)
      VALUES(1,'Example','12345',$1,'[]',TRUE)`, [range])
    const { GET } = await import("@/app/api/c/[slug]/admin/screening/route")
    expect((await (await GET(request("https://search.example/api/runs"), context(randomUUID()))).json()).packages).toEqual([])
    await expect(create()).rejects.toMatchObject({ status: 404 })
  })
  it("does not exclude another range, ZIP, workspace or invalid submission range", async () => {
    for (const [tenant, zip, range] of [[1, "12345", "6-10"], [1, "99999", "1-5"], [2, "12345", "1-5"], [1, "12345", "5-1"], [1, "12345", "unknown"]]) {
      await query(`INSERT INTO submissions(congregation_id,user_id,territory_zipcode,territory_page_range,contacts) VALUES($1,'Example',$2,$3,'[]')`, [tenant,zip,range])
    }
    expect((await create()).status).toBe("queued")
  })
  it("excludes a submitted linked package even if draft ZIP/page text was edited", async () => {
    await query(`INSERT INTO audit_events(actor_user_id,congregation_id,action,target_type,target_id,metadata)
      SELECT 1,1,'submission.created','submission','123',jsonb_build_object('completedSegmentIds',jsonb_build_array(segment_id)) FROM contact_packages WHERE id=1`)
    await expect(create()).rejects.toMatchObject({ status: 404 })
  })
  it.each(["assigned", "submitted"])("stops new research and resume and excludes exports after a package becomes %s", async change => {
    const run = await create()
    if (change === "assigned") await query("UPDATE zt_segments SET owner='Other Member',owner_user_id=3 WHERE congregation_id=1")
    else await query(`INSERT INTO submissions(congregation_id,user_id,territory_zipcode,territory_page_range,contacts) VALUES(1,'Example','12345','1-5','[]')`)
    expect(await work(run.id)).toBe("stop")
    expect(state.research).not.toHaveBeenCalled()
    expect((await query("SELECT status FROM screening_runs WHERE id=$1", [run.id])).rows[0].status).toBe("paused")
    const { GET, PATCH } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    const saved = await (await GET(request("https://search.example/api/run"), context(run.id))).json()
    expect(saved.unavailablePackageCount).toBe(1)
    expect(saved.items).toHaveLength(3) // Saved audit results are retained.
    const csv = await (await GET(request("https://search.example/api/run?download=csv"), context(run.id))).text()
    expect(csv).not.toContain("Dupont")
    expect(csv).not.toContain("Testunmappedalpha")
    expect((await PATCH(request("https://search.example/api/run", "PATCH", { action: "resume" }), context(run.id))).status).toBe(409)
    expect(state.dispatch).not.toHaveBeenCalled()
  })
  it("pauses before exceeding the lookup limit and resumes the remaining surnames", async () => {
    const run = await create([contact("Testunmappedalpha"),contact("Testunmappedbeta")], { lookupLimit: 1 })
    await work(run.id)
    expect(state.research).toHaveBeenCalledTimes(1)
    expect((await query("SELECT status FROM screening_runs WHERE id=$1", [run.id])).rows[0].status).toBe("paused")
    const { PATCH } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    expect((await PATCH(request(`https://search.example/api/run`, "PATCH", { action: "resume", lookupLimit: 2 }), context(run.id))).status).toBe(200)
    expect(await work(run.id, 1)).toBe("stop")
    await work(run.id, 2)
    expect(state.research).toHaveBeenCalledTimes(2)
  })
  it("reuses surname-only evidence across runs without another AI call", async () => {
    await work((await create()).id)
    await work((await create()).id)
    expect(state.research).toHaveBeenCalledTimes(1)
    const cached = (await query("SELECT * FROM screening_surname_evidence")).rows[0]
    expect(cached).not.toHaveProperty("contact")
    expect(cached).not.toHaveProperty("congregation_id")
  })
  it("preserves manual overrides after research completes", async () => {
    const run = await create()
    await query(`UPDATE screening_items SET override_decision='review' WHERE run_id=$1`, [run.id])
    await work(run.id)
    expect((await query("SELECT DISTINCT override_decision FROM screening_items WHERE run_id=$1", [run.id])).rows).toEqual([{ override_decision: "review" }])
  })
  it("uses a human-reviewed result and ignores legacy untyped cached prevalence", async () => {
    await query(`INSERT INTO platform_surname_origin_cache(surname,origins,reviewed_at,reviewed_by_user_id) VALUES('testunmappedalpha',$1,NOW(),1)`, [JSON.stringify([origin("Haiti")])])
    await work((await create()).id)
    expect(state.research).not.toHaveBeenCalled()
    await query("UPDATE platform_surname_origin_cache SET reviewed_at=NULL")
    await work((await create()).id)
    expect(state.research).toHaveBeenCalledTimes(1)
  })
  it("keeps provider failures in review after bounded retries", async () => {
    state.research.mockRejectedValue(new Error("Example upstream failure"))
    const run = await create()
    await work(run.id)
    expect(state.research).toHaveBeenCalledTimes(2)
    expect((await query("SELECT decision,status,attempts FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedalpha'", [run.id])).rows[0]).toEqual({ decision: "review", status: "done", attempts: 2 })
  })
  it("waits for an existing shared evidence lease rather than duplicating research", async () => {
    const run = await create()
    await query(`INSERT INTO screening_surname_evidence(surname,version,lease_token,lease_until) VALUES('testunmappedalpha',1,$1,NOW()+INTERVAL '3 minutes')`, [randomUUID()])
    expect(await work(run.id)).toBe("wait")
    expect(state.research).not.toHaveBeenCalled()
  })
  it("researches the surnames affecting the most contacts first", async () => {
    const run = await create([contact("Testunmappedalpha"), contact("Testunmappedzulu"), contact("Testunmappedzulu"), contact("Testunmappedzulu")], { lookupLimit: 1 })
    expect((await query("SELECT contact_count FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedzulu'", [run.id])).rows[0].contact_count).toBe(3)
    await work(run.id)
    expect(state.research).toHaveBeenCalledTimes(1)
    expect(state.research).toHaveBeenCalledWith("testunmappedzulu", "test-only", 8, "openai/gpt-6-luna")
  })
  it("skips a surname another run is researching and continues with other surnames", async () => {
    const run = await create([contact("Testunmappedalpha"), contact("Testunmappedalpha"), contact("Testunmappedbeta")])
    await query(`INSERT INTO screening_surname_evidence(surname,version,lease_token,lease_until) VALUES('testunmappedalpha',1,$1,NOW()+INTERVAL '3 minutes')`, [randomUUID()])
    expect(await work(run.id)).toBe("wait")
    expect(state.research).toHaveBeenCalledTimes(1)
    expect(state.research).toHaveBeenCalledWith("testunmappedbeta", "test-only", 8, "openai/gpt-6-luna")
    // The other run finishes and shares its evidence: no duplicate paid call.
    await query(`UPDATE screening_surname_evidence SET origins=$1,lease_until=NULL,updated_at=NOW() WHERE surname='testunmappedalpha'`, [JSON.stringify([origin()])])
    expect(await work(run.id)).toBe("stop")
    expect(state.research).toHaveBeenCalledTimes(1)
    expect((await query("SELECT resolution FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedalpha'", [run.id])).rows[0].resolution).toBe("evidence_cache")
  })
  it("backs off after rate limiting, shares the cooldown, and retries without losing the row", async () => {
    state.research.mockRejectedValueOnce(Object.assign(new Error("HTTP 429"), { name: "SurnameResearchHttpError", status: 429, retryAfterSeconds: 30 }))
    const run = await create()
    const { processScreeningStep } = await import("@/lib/screening-jobs")
    expect(await processScreeningStep(run.id, 1)).toEqual({ action: "next" })
    const task = (await query(`SELECT status,attempts,decision,last_outcome,last_http_status,
      EXTRACT(EPOCH FROM not_before-NOW()) delay FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedalpha'`, [run.id])).rows[0]
    expect(task).toMatchObject({ status: "pending", attempts: 1, decision: "review", last_outcome: "rate_limited", last_http_status: 429 })
    expect(Number(task.delay)).toBeGreaterThan(20)
    const step = await processScreeningStep(run.id, 1)
    expect(step.action).toBe("wait")
    expect(step.action === "wait" && step.waitMs).toBeGreaterThan(20_000)
    expect(state.research).toHaveBeenCalledTimes(1)
    const [listed] = await (await import("@/lib/screening-jobs")).listScreeningRuns(1, run.id)
    expect(listed.metrics).toMatchObject({ waitingRetry: 1, pending: 1 })
    expect(listed.metrics.providerCooldownUntil).not.toBeNull()
    // Another run is also held by the shared provider cooldown.
    const other = await create([contact("Testunmappedbeta")])
    expect((await processScreeningStep(other.id, 1)).action).toBe("wait")
    expect(state.research).toHaveBeenCalledTimes(1)
    await query("UPDATE screening_tasks SET not_before=NULL WHERE run_id=$1", [run.id])
    await query("UPDATE screening_provider_state SET cooldown_until=NULL")
    expect(await work(run.id)).toBe("stop")
    expect((await query("SELECT status,decision,attempts,resolution FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedalpha'", [run.id])).rows[0])
      .toEqual({ status: "done", decision: "keep", attempts: 2, resolution: "luna" })
  })
  it("enforces the shared in-flight provider cap across runs", async () => {
    process.env.SCREENING_GLOBAL_CONCURRENCY = "1"
    const run = await create()
    await query(`INSERT INTO screening_surname_evidence(surname,version,lease_token,lease_until) VALUES('anotherrunsurname',1,$1,NOW()+INTERVAL '3 minutes')`, [randomUUID()])
    const { processScreeningStep } = await import("@/lib/screening-jobs")
    expect(await processScreeningStep(run.id, 1)).toEqual({ action: "wait", waitMs: 5000 })
    expect(state.research).not.toHaveBeenCalled()
    expect((await query("SELECT lookup_count FROM screening_runs WHERE id=$1", [run.id])).rows[0].lookup_count).toBe(0)
    await query("DELETE FROM screening_surname_evidence WHERE surname='anotherrunsurname'")
    expect(await work(run.id)).toBe("stop")
    expect(state.research).toHaveBeenCalledTimes(1)
  })
  it("lets extra lanes go idle while only an in-flight surname remains", async () => {
    const run = await create()
    await query("UPDATE screening_tasks SET status='working',lease_token=$2,lease_until=NOW()+INTERVAL '3 minutes' WHERE run_id=$1 AND status='pending'", [run.id, randomUUID()])
    const { processScreeningStep } = await import("@/lib/screening-jobs")
    expect((await processScreeningStep(run.id, 1)).action).toBe("idle")
    expect((await query("SELECT status FROM screening_runs WHERE id=$1", [run.id])).rows[0].status).toBe("running")
  })
  it("reports resolution and timing metrics without contact data", async () => {
    const run = await create()
    await work(run.id)
    const { listScreeningRuns } = await import("@/lib/screening-jobs")
    const [listed] = await listScreeningRuns(1, run.id)
    expect(listed.metrics).toMatchObject({ contactsDone: 3, dictionaryMatches: 1, researched: 1, failed: 0, cacheHits: 0, pending: 0, inFlight: 0 })
    expect(typeof listed.metrics.avgLookupMs).toBe("number")
    expect((await query("SELECT last_outcome FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedalpha'", [run.id])).rows[0].last_outcome).toBe("found")
    const { GET } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    const body = await (await GET(request("https://search.example/api/run"), context(run.id))).json()
    expect(body.items.find((item: any) => item.surname === "testunmappedalpha")).toMatchObject({ resolution: "luna", attempts: 1, surname_contact_count: 2 })
  })
  it("stops paused, cancelled and obsolete workers and revoked administrators", async () => {
    const run = await create()
    await query("UPDATE screening_runs SET status='paused' WHERE id=$1", [run.id]); expect(await work(run.id)).toBe("stop")
    await query("UPDATE screening_runs SET status='cancelled' WHERE id=$1", [run.id]); expect(await work(run.id)).toBe("stop")
    await query("UPDATE screening_runs SET status='queued',generation=2 WHERE id=$1", [run.id]); expect(await work(run.id)).toBe("stop")
    await query("UPDATE congregation_memberships SET status='inactive' WHERE user_id=1"); expect(await work(run.id, 2)).toBe("stop")
    expect(state.research).not.toHaveBeenCalled()
  })
  it("denies members every screening API, including reads and downloads", async () => {
    const run = await create()
    state.admin = false
    const collection = await import("@/app/api/c/[slug]/admin/screening/route")
    const detail = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    expect((await collection.GET(request("https://search.example/api/runs"), context(run.id))).status).toBe(404)
    expect((await collection.POST(request("https://search.example/api/runs", "POST", {}), context(run.id))).status).toBe(404)
    expect((await detail.GET(request("https://search.example/api/run?download=csv"), context(run.id))).status).toBe(404)
    expect((await detail.PATCH(request("https://search.example/api/run", "PATCH", { action: "cancel" }), context(run.id))).status).toBe(404)
    expect(state.dispatch).not.toHaveBeenCalled()
  })
  it("denies workspace admins who are not platform owners every screening API", async () => {
    const run = await create()
    state.platform = false
    const collection = await import("@/app/api/c/[slug]/admin/screening/route")
    const detail = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    expect((await collection.GET(request("https://search.example/api/runs"), context(run.id))).status).toBe(404)
    expect((await collection.POST(request("https://search.example/api/runs", "POST", {}), context(run.id))).status).toBe(404)
    expect((await detail.GET(request("https://search.example/api/run?download=csv"), context(run.id))).status).toBe(404)
    expect((await detail.PATCH(request("https://search.example/api/run", "PATCH", { action: "correct", surname: "testunmappedalpha", country: "France" }), context(run.id))).status).toBe(404)
    expect(state.dispatch).not.toHaveBeenCalled()
  })
  it("creates and dispatches only one background run for a retried admin request", async () => {
    const { POST } = await import("@/app/api/c/[slug]/admin/screening/route")
    const body = { requestId: randomUUID(), packageIds: [1], targetCountries: ["France"], useLuna: true, lookupLimit: 5 }
    await query(`UPDATE contact_packages SET contacts=$1,contact_count=1 WHERE id=1`, [JSON.stringify([contact("Testunmappedalpha")])])
    const first = await POST(request("https://search.example/api/runs", "POST", body), context(body.requestId))
    expect(first.status).toBe(201)
    const second = await POST(request("https://search.example/api/runs", "POST", body), context(body.requestId))
    expect(second.status).toBe(201)
    expect(state.dispatch).toHaveBeenCalledTimes(1)
    expect((await query("SELECT count(*)::int count FROM screening_runs")).rows[0].count).toBe(1)
  })
  it("researches with Luna, records it on shared evidence and rejects other models", async () => {
    const { GET, POST } = await import("@/app/api/c/[slug]/admin/screening/route")
    const listed = await (await GET(request("https://search.example/api/runs"), context(randomUUID()))).json()
    expect(listed.researchModels.map((model: { id: string }) => model.id)).toEqual(["openai/gpt-6-luna"])
    await query(`UPDATE contact_packages SET contacts=$1,contact_count=1 WHERE id=1`, [JSON.stringify([contact("Testunmappedalpha")])])
    const base = { packageIds: [1], targetCountries: ["France"], useLuna: true, lookupLimit: 5 }
    for (const researchModel of ["deepseek/deepseek-v4.1-flash", "z-ai/glm-5.3:free"]) {
      const rejected = await POST(request("https://search.example/api/runs", "POST", { ...base, requestId: randomUUID(), researchModel }), context(randomUUID()))
      expect(rejected.status).toBe(400)
    }
    expect((await query("SELECT count(*)::int count FROM screening_runs")).rows[0].count).toBe(0)
    const created = await POST(request("https://search.example/api/runs", "POST", { ...base, requestId: randomUUID() }), context(randomUUID()))
    expect(created.status).toBe(201)
    const run = (await created.json()).run
    expect(run.research_model).toBe("openai/gpt-6-luna")
    await work(run.id)
    expect(state.research).toHaveBeenCalledWith("testunmappedalpha", "test-only", 8, "openai/gpt-6-luna")
    expect((await query("SELECT research_model FROM screening_surname_evidence WHERE surname='testunmappedalpha'")).rows[0].research_model).toBe("openai/gpt-6-luna")
  })
  it("flags single-source research for review instead of lowering priority", async () => {
    state.research.mockResolvedValue([origin("India", 1)])
    const run = await create()
    await work(run.id)
    expect((await query("SELECT decision,flag FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedalpha'", [run.id])).rows[0]).toEqual({ decision: "review", flag: "thin_evidence" })
    const { listScreeningRuns } = await import("@/lib/screening-jobs")
    expect((await listScreeningRuns(1, run.id))[0].metrics).toMatchObject({ flagged: 1, corrected: 0 })
  })
  it("corrects a surname for the whole run, reuses it in later workspace runs and keeps row decisions", async () => {
    state.research.mockResolvedValue([origin("India", 1)])
    const run = await create([contact("Testunmappedalpha"), contact("Testunmappedalpha"), contact("Testunmappedbeta")])
    await work(run.id)
    const row = (await query("SELECT id FROM screening_items WHERE run_id=$1 AND surname='testunmappedalpha' ORDER BY id LIMIT 1", [run.id])).rows[0]
    await query("UPDATE screening_items SET override_decision='low_priority' WHERE id=$1", [row.id])
    const { GET, PATCH } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    const correct = (body: object) => PATCH(request("https://search.example/api/run", "PATCH", { action: "correct", ...body }), context(run.id))
    expect((await correct({ surname: "Testunmappedalpha", country: "" })).status).toBe(400)
    expect((await correct({ surname: "Notinthisrun", country: "France" })).status).toBe(404)
    const ok = await correct({ surname: "Testunmappedalpha", country: "France" })
    expect(ok.status).toBe(200)
    const items = (await (await GET(request("https://search.example/api/run"), context(run.id))).json()).items.filter((item: any) => item.surname === "testunmappedalpha")
    expect(items.map((item: any) => item.decision).sort()).toEqual(["keep", "low_priority"]) // the admin's row decision is kept
    expect(items[0]).toMatchObject({ flag: null, resolution: "manual_cache" })
    expect(items[0].corrected_at).not.toBeNull()
    // Only platform owners can screen, so a correction is also shared with every workspace.
    expect((await query("SELECT count(*)::int count FROM platform_surname_origin_cache")).rows[0].count).toBe(1)
    const audit = (await query("SELECT metadata FROM audit_events WHERE action='screening.correct'")).rows[0].metadata
    expect(audit).toMatchObject({ surname: "testunmappedalpha", country: "France", previousDecision: "review", previousFlag: "thin_evidence", previousCountries: ["India"], sharedPlatformWide: true })
    state.research.mockClear()
    const later = await create([contact("Testunmappedalpha")])
    expect(later.status).toBe("completed")
    expect(state.research).not.toHaveBeenCalled()
    expect((await query("SELECT decision,evidence_kind FROM screening_tasks WHERE run_id=$1", [later.id])).rows[0]).toEqual({ decision: "keep", evidence_kind: "correction" })
    // Another workspace does not see this workspace's correction.
    expect((await query("SELECT count(*)::int count FROM screening_surname_corrections WHERE congregation_id=2")).rows[0].count).toBe(0)
    const { GET: list } = await import("@/app/api/c/[slug]/admin/screening/route")
    expect((await (await list(request("https://search.example/api/runs"), context(randomUUID()))).json()).corrections).toEqual({ total: 1, last30Days: 1 })
  })
  it("can mark a surname unclear and refuses corrections while research or for dictionary matches", async () => {
    const run = await create()
    const { PATCH } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    const correct = (body: object) => PATCH(request("https://search.example/api/run", "PATCH", { action: "correct", ...body }), context(run.id))
    expect((await correct({ surname: "testunmappedalpha", country: "France" })).status).toBe(409) // still pending
    expect((await correct({ surname: "dupont", country: "Germany" })).status).toBe(409) // dictionary match
    await work(run.id)
    expect((await correct({ surname: "testunmappedalpha", country: null })).status).toBe(200)
    const task = (await query("SELECT decision,reason FROM screening_tasks WHERE run_id=$1 AND surname='testunmappedalpha'", [run.id])).rows[0]
    expect(task.decision).toBe("review"); expect(task.reason).toContain("unclear")
  })
  it("shares a platform owner's correction with every workspace", async () => {
    const run = await create()
    await work(run.id)
    const auth = await import("@/lib/auth")
    const spy = vi.spyOn(auth, "requireCongregationAdmin").mockResolvedValue({ user: { id: 1, isPlatformAdmin: true }, congregation: { id: 1 }, membership: { role: "admin" } } as any)
    const { PATCH } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    expect((await PATCH(request("https://search.example/api/run", "PATCH", { action: "correct", surname: "testunmappedalpha", country: "Haiti" }), context(run.id))).status).toBe(200)
    spy.mockRestore()
    expect((await query("SELECT origins->0->>'country' country,reviewed_at IS NOT NULL reviewed FROM platform_surname_origin_cache WHERE surname='testunmappedalpha'")).rows[0]).toEqual({ country: "Haiti", reviewed: true })
  })
  it("reuses well-sourced research for years but retries empty or single-source research after 60 days", async () => {
    const seed = (surname: string, origins: unknown[], age: string) => query(
      `INSERT INTO screening_surname_evidence(surname,version,origins,updated_at) VALUES($1,1,$2::jsonb,NOW()-$3::interval)`, [surname, JSON.stringify(origins), age])
    await seed("testunmappedalpha", [origin("France", 2)], "2 years")
    await seed("testunmappedbeta", [], "70 days")
    await seed("testunmappedgamma", [origin("Germany", 1)], "70 days")
    await seed("testunmappeddelta", [origin("France", 2)], "4 years")
    await seed("testunmappedepsilon", [], "20 days")
    const run = await create(["Testunmappedalpha", "Testunmappedbeta", "Testunmappedgamma", "Testunmappeddelta", "Testunmappedepsilon"].map(contact))
    await work(run.id)
    expect(state.research.mock.calls.map(call => call[0]).sort()).toEqual(["testunmappedbeta", "testunmappeddelta", "testunmappedgamma"])
  })
  it("suggests dictionary surnames from sourced research and admin corrections, never adding them automatically", async () => {
    const seed = (surname: string, origins: unknown[]) => query(`INSERT INTO screening_surname_evidence(surname,version,origins) VALUES($1,1,$2::jsonb)`, [surname, JSON.stringify(origins)])
    await seed("testsuggestwell", [origin("Burkina Faso", 2)])
    await seed("testsuggestthin", [origin("France", 1)])
    await seed("testsuggestother", [origin("Germany", 3)])
    await seed("dupont", [origin("France", 2)]) // already in the dictionary
    await seed("testsuggesthuman", [origin("France", 2)])
    await query(`INSERT INTO platform_surname_origin_cache(surname,origins,reviewed_at) VALUES('testsuggesthuman',$1::jsonb,NOW())`, [JSON.stringify([origin("Germany", 0)])])
    await query(`INSERT INTO screening_surname_corrections(congregation_id,surname,origins) VALUES(1,'testsuggestfixed',$1::jsonb)`, [JSON.stringify([origin("Haiti", 0)])])
    await seed("testsuggestdismissed", [origin("France", 2)])
    await query(`INSERT INTO dictionary_suggestion_dismissals(name) VALUES('testsuggestdismissed')`)
    await seed("baptiste-testsuggest", [origin("France", 2)]) // already matched through a hyphen part
    await query(`INSERT INTO surname_dictionary(name) VALUES('baptiste') ON CONFLICT DO NOTHING`)
    const { listDictionarySuggestions } = await import("@/lib/dictionary-suggestions")
    const suggestions = await listDictionarySuggestions()
    expect(suggestions.map(entry => entry.name).sort()).toEqual(["testsuggestfixed", "testsuggestwell"])
    expect(suggestions.find(entry => entry.name === "testsuggestfixed")).toMatchObject({ country: "Haiti", basis: "correction" })
    expect((await query("SELECT count(*)::int count FROM surname_dictionary WHERE name LIKE 'testsuggest%'")).rows[0].count).toBe(0)

    const auth = await import("@/lib/auth")
    const owner = vi.spyOn(auth, "requirePlatformAdmin").mockResolvedValue({ id: 1, isPlatformAdmin: true } as any)
    const route = await import("@/app/api/platform/dictionary/suggestions/route")
    const post = (body: object) => route.POST(request("https://search.example/api/platform/dictionary/suggestions", "POST", body))
    expect((await post({ action: "publish", names: ["testsuggestwell"] })).status).toBe(400)
    expect((await (await post({ action: "add", names: ["testsuggestwell"] })).json()).applied).toEqual(["testsuggestwell"])
    expect((await (await post({ action: "dismiss", names: ["testsuggestfixed"] })).json()).applied).toEqual(["testsuggestfixed"])
    expect((await (await route.GET()).json()).suggestions).toEqual([])
    owner.mockRestore()
    expect((await query("SELECT count(*)::int count FROM surname_dictionary WHERE name='testsuggestwell'")).rows[0].count).toBe(1)
    expect((await query("SELECT action FROM audit_events WHERE action IN ('dictionary.add','dictionary.suggestion_dismissed') ORDER BY id")).rows.map((row: any) => row.action))
      .toEqual(["dictionary.add", "dictionary.suggestion_dismissed"])
    await query("DELETE FROM surname_dictionary WHERE name IN ('testsuggestwell')")
  })
  it("hides dictionary suggestions from non-owners", async () => {
    const route = await import("@/app/api/platform/dictionary/suggestions/route")
    const auth = await import("@/lib/auth")
    const denied = vi.spyOn(auth, "requirePlatformAdmin").mockRejectedValue(new auth.AuthError(404, "Not found"))
    expect((await route.GET()).status).toBe(404)
    expect((await route.POST(request("https://search.example/api/x", "POST", { action: "add", names: ["dupont"] }))).status).toBe(404)
    denied.mockRestore()
  })
  it("rejects cross-origin state changes before creating or controlling a run", async () => {
    const { POST } = await import("@/app/api/c/[slug]/admin/screening/route")
    const { PATCH } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    const foreign = () => new NextRequest("https://search.example/api/runs", { method: "POST", headers: { origin: "https://other.example", host: "search.example" }, body: "{}" })
    expect((await POST(foreign(), context(randomUUID()))).status).toBe(403)
    expect((await PATCH(foreign(), context(randomUUID()))).status).toBe(403)
    expect(state.dispatch).not.toHaveBeenCalled()
  })
  it("isolates results, controls, exports and manual overrides from other congregations", async () => {
    const run = await create()
    state.tenant = 2
    const { GET, PATCH } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    expect((await GET(request("https://search.example/api/run"), context(run.id))).status).toBe(404)
    expect((await GET(request("https://search.example/api/run?download=csv"), context(run.id))).status).toBe(404)
    expect((await PATCH(request("https://search.example/api/run", "PATCH", { action: "cancel" }), context(run.id))).status).toBe(404)
    expect((await query("SELECT status FROM screening_runs WHERE id=$1", [run.id])).rows[0].status).toBe("queued")
  })
  it("exports Keep and Review in original column order, omitting Low priority", async () => {
    state.research.mockResolvedValue([origin("Germany")])
    const run = await create()
    await work(run.id)
    const { GET, PATCH } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    let response = await GET(request("https://search.example/api/run?download=csv"), context(run.id))
    const csv = await response.text()
    expect(csv).toContain('"First Name","Last Name","Address","City","Zipcode","Phone"')
    expect(csv).toContain("Dupont"); expect(csv).not.toContain("Testunmappedalpha")
    const item = (await query("SELECT id FROM screening_items WHERE run_id=$1 AND surname='testunmappedalpha' LIMIT 1", [run.id])).rows[0]
    expect((await PATCH(request("https://search.example/api/run", "PATCH", { action: "review", itemId: Number(item.id), decision: "keep" }), context(run.id))).status).toBe(200)
    response = await GET(request("https://search.example/api/run?download=csv"), context(run.id))
    expect(await response.text()).toContain("Testunmappedalpha")
  })
})

describe("releasing screened packages for claiming", () => {
  const releaseRoute = () => import("@/app/api/c/[slug]/admin/screening/[id]/release/route")
  const release = async (runId: string, body: object) => (await releaseRoute()).POST(request("https://search.example/api/release", "POST", body), context(runId))
  async function finishedRun() {
    state.research.mockResolvedValue([origin("Germany", 2)])
    const run = await create([contact("Dupont"), contact("Testunmappedalpha"), contact("Testunmappedbeta")])
    await work(run.id)
    return run
  }
  it("freezes final labels onto the package, opens it to claim, and gives each new draft row its label", async () => {
    const run = await finishedRun()
    const row = (await query("SELECT id FROM screening_items WHERE run_id=$1 AND source_row=3", [run.id])).rows[0]
    await query("UPDATE screening_items SET override_decision='keep' WHERE id=$1", [row.id]) // your review wins
    const response = await release(run.id, { packageIds: [1] })
    expect(response.status).toBe(200)
    const pkg = (await query("SELECT visibility,screening FROM contact_packages WHERE id=1")).rows[0]
    expect(pkg.visibility).toBe("shared")
    expect(pkg.screening.counts).toEqual({ keep: 2, review: 0, low_priority: 1 })
    expect(pkg.screening.labels.map((label: any) => label.decision)).toEqual(["keep", "low_priority", "keep"])
    expect(pkg.screening.labels[1].origins[0]).toMatchObject({ country: "Germany" })
    expect((await query("SELECT owner_user_id,status FROM zt_segments WHERE congregation_id=1")).rows[0]).toEqual({ owner_user_id: null, status: "Not started" })
    const { freshDraftContacts, PACKAGE_LIST_SELECT, serializePackage } = await import("@/lib/contact-packages")
    const packageContacts = (await query("SELECT contacts FROM contact_packages WHERE id=1")).rows[0].contacts
    expect(freshDraftContacts(packageContacts, pkg.screening.labels).map((c: any) => c.screening.decision)).toEqual(["keep", "low_priority", "keep"])
    expect(freshDraftContacts(packageContacts, pkg.screening.labels.slice(1)).every((c: any) => !("screening" in c))).toBe(true)
    const listed = serializePackage((await query(`${PACKAGE_LIST_SELECT} WHERE cp.id=1`)).rows[0], 3, false)
    expect(listed.screening).toMatchObject({ counts: { keep: 2, review: 0, low_priority: 1 }, runId: run.id })
    expect(listed.state).toBe("available")
    // Later corrections do not change a released package.
    await query("UPDATE screening_items SET override_decision='review' WHERE run_id=$1", [run.id])
    expect((await query("SELECT screening->'counts'->>'keep' keep FROM contact_packages WHERE id=1")).rows[0].keep).toBe("2")
  })
  it("assigns a released package to a member and labels saved progress from an earlier claim", async () => {
    await query("INSERT INTO congregation_memberships(user_id,congregation_id,role) VALUES(3,1,'member') ON CONFLICT DO NOTHING")
    const run = await finishedRun()
    await query(`UPDATE contact_packages SET saved_progress=$1::jsonb WHERE id=1`, [JSON.stringify({ contacts: [{ id: "a", notes: "kept" }, { id: "b" }, { id: "c" }] })])
    expect((await release(run.id, { packageIds: [1], assignToUserId: 3 })).status).toBe(200)
    expect((await query("SELECT owner_user_id,owner,status FROM zt_segments WHERE congregation_id=1")).rows[0]).toEqual({ owner_user_id: 3, owner: "Other Member", status: "Not started" })
    const saved = (await query("SELECT saved_progress FROM contact_packages WHERE id=1")).rows[0].saved_progress
    expect(saved.contacts[0]).toMatchObject({ id: "a", notes: "kept", screening: { decision: "keep" } })
    const { packages } = await (await (await releaseRoute()).GET(request("https://search.example/api/release"), context(run.id))).json()
    expect(packages[0]).toMatchObject({ id: 1, ownerUserId: 3, releasedFromThisRun: true })
    await query("DELETE FROM congregation_memberships WHERE user_id=3 AND congregation_id=1")
  })
  it("refuses running screenings, changed packages, work in progress, unknown members and workspace admins", async () => {
    const run = await finishedRun()
    await query("UPDATE screening_runs SET status='running' WHERE id=$1", [run.id])
    expect((await release(run.id, { packageIds: [1] })).status).toBe(409)
    await query("UPDATE screening_runs SET status='completed' WHERE id=$1", [run.id])
    expect((await release(run.id, { packageIds: [1], assignToUserId: 999 })).status).toBe(404)
    expect((await release(run.id, { packageIds: [2] })).status).toBe(404) // another workspace's package
    await query("UPDATE zt_segments SET owner='Other Member',owner_user_id=3,status='In progress' WHERE congregation_id=1")
    expect((await release(run.id, { packageIds: [1] })).status).toBe(409)
    await query("UPDATE zt_segments SET owner='',owner_user_id=NULL,status='Not started' WHERE congregation_id=1")
    await query(`UPDATE contact_packages SET contacts=$1 WHERE id=1`, [JSON.stringify([contact("Dupont"), contact("Someone else"), contact("Testunmappedbeta")])])
    expect((await release(run.id, { packageIds: [1] })).status).toBe(409)
    state.platform = false
    expect((await release(run.id, { packageIds: [1] })).status).toBe(404)
    expect((await query("SELECT screening FROM contact_packages WHERE id=1")).rows[0].screening).toBeNull()
  })
})

describe("old results, labels and name search", () => {
  async function oldRuleRun() {
    state.research.mockResolvedValue([origin("England", 2), origin("Scotland", 2), origin("France", 2)])
    const run = await create([contact("Allen"), contact("Dupont"), contact("Allen")])
    await work(run.id)
    // A run screened before the stricter rule kept any surname with a target country anywhere.
    await query("UPDATE screening_tasks SET decision='keep',reason='Supported surname association: France.',flag=NULL WHERE run_id=$1 AND surname='allen'", [run.id])
    return run
  }
  it("re-checks old results with today's rules when the run is opened", async () => {
    const run = await oldRuleRun()
    const { GET } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    const body = await (await GET(request("https://search.example/api/run"), context(run.id))).json()
    expect(body.counts).toEqual({ keep: 1, review: 2 })
    const allen = body.items.find((item: any) => item.surname === "allen")
    expect(allen).toMatchObject({ decision: "review", flag: "mixed_evidence" })
  })
  it("finds names across the whole run", async () => {
    const run = await oldRuleRun()
    const { GET } = await import("@/app/api/c/[slug]/admin/screening/[id]/route")
    const body = await (await GET(request("https://search.example/api/run?q=allen"), context(run.id))).json()
    expect(body.total).toBe(2)
    expect(body.items.map((item: any) => item.contact.lastName)).toEqual(["Allen", "Allen"])
    expect((await (await GET(request("https://search.example/api/run?q=example%20dup"), context(run.id))).json()).total).toBe(1)
    expect((await (await GET(request("https://search.example/api/run?q=%25"), context(run.id))).json()).total).toBe(0) // wildcards are literal
  })
  it("releases re-checked labels that keep the country the decision is based on", async () => {
    const run = await oldRuleRun()
    const { POST } = await import("@/app/api/c/[slug]/admin/screening/[id]/release/route")
    expect((await POST(request("https://search.example/api/release", "POST", { packageIds: [1] }), context(run.id))).status).toBe(200)
    const label = (await query("SELECT screening->'labels'->0 label FROM contact_packages WHERE id=1")).rows[0].label
    expect(label).toMatchObject({ decision: "review", flag: "mixed_evidence", basis: "France" })
    expect(label.origins.map((origin: any) => origin.country)).toEqual(["England", "France"])
    const { labelOrigins } = await import("@/lib/screening-release")
    expect(labelOrigins([origin("France", 3), origin("Haiti", 1), origin("Spain", 1)], ["France", "Haiti"]).origins.map(o => o.country)).toEqual(["France", "Haiti"])
    expect(labelOrigins([origin("Spain", 3), origin("Italy", 1)], ["France"])).toMatchObject({ basis: null })
  })
})
