import { NextRequest, NextResponse } from "next/server"
import { validateMutationOrigin } from "@/lib/auth"
import { requireScreeningAdmin } from "@/lib/screening-access"
import { pool } from "@/lib/db"
import { PACKAGE_LIST_SELECT, serializePackage } from "@/lib/contact-packages"
import { createScreeningRun, listScreeningRuns, ScreeningError, validRunId } from "@/lib/screening-jobs"
import { screeningTargets } from "@/lib/screening-policy"
import { SCREENING_RESEARCH_MODELS, screeningResearchModel } from "@/lib/screening-models"
import { dispatchScreeningRun } from "@/lib/screening-dispatch"
import { SCREENING_PACKAGE_ELIGIBILITY } from "@/lib/screening-packages"
import { apiError, assertMultiTenantEnabled, type RouteContext } from "../../../_shared"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(_req: NextRequest, { params }: RouteContext) {
  try {
    assertMultiTenantEnabled()
    const auth = await requireScreeningAdmin(params.slug)
    const [packages, runs, corrections] = await Promise.all([
      pool.query(`${PACKAGE_LIST_SELECT} WHERE cp.congregation_id=$1 AND ${SCREENING_PACKAGE_ELIGIBILITY} ORDER BY cp.created_at DESC`, [auth.congregation.id, auth.user.id]),
      listScreeningRuns(auth.congregation.id),
      // Reported research mistakes in this workspace, for tracking accuracy over time.
      pool.query(`SELECT count(*)::int total, count(*) FILTER (WHERE created_at>NOW()-INTERVAL '30 days')::int last_30_days
        FROM audit_events WHERE congregation_id=$1 AND action='screening.correct'`, [auth.congregation.id]),
    ])
    return NextResponse.json({ packages: packages.rows.map(row => serializePackage(row, auth.user.id, true)), runs,
      lookupAvailable: Boolean(process.env.OPENROUTER_API_KEY), researchModels: SCREENING_RESEARCH_MODELS,
      corrections: { total: corrections.rows[0].total, last30Days: corrections.rows[0].last_30_days } }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return apiError(error) }
}

export async function POST(req: NextRequest, { params }: RouteContext) {
  try {
    assertMultiTenantEnabled()
    validateMutationOrigin(req)
    const auth = await requireScreeningAdmin(params.slug)
    const body = await req.json()
    const packageIds = Array.isArray(body.packageIds) ? [...new Set<number>(body.packageIds)] : []
    const targets = screeningTargets(body.targetCountries)
    const lookupLimit = Number(body.lookupLimit)
    const researchModel = screeningResearchModel(body.researchModel)
    if (!researchModel) return NextResponse.json({ error: "Choose a supported research model." }, { status: 400 })
    if (typeof body.requestId !== "string" || !validRunId(body.requestId) || !packageIds.length || packageIds.length > 10 || packageIds.some(id => !Number.isSafeInteger(id) || id < 1) ||
        !targets || typeof body.useLuna !== "boolean" || !Number.isInteger(lookupLimit) || lookupLimit < 0 || lookupLimit > 1000 || (body.useLuna && lookupLimit === 0)) {
      return NextResponse.json({ error: "Choose up to 10 packages, at least one target country, and a Luna lookup limit from 1 to 1,000." }, { status: 400 })
    }
    if (body.useLuna && !process.env.OPENROUTER_API_KEY) return NextResponse.json({ error: "Luna is not configured. You can still use dictionary-only screening." }, { status: 503 })
    const run = await createScreeningRun({ congregationId: auth.congregation.id, userId: auth.user.id,
      packageIds, targets, useLuna: body.useLuna, lookupLimit, requestId: body.requestId, researchModel })
    if (!run.existing && run.status !== "completed") await dispatchScreeningRun(run.id, run.generation)
    const [current] = await listScreeningRuns(auth.congregation.id, run.id)
    return NextResponse.json({ run: current }, { status: 201 })
  } catch (error) {
    if (error instanceof ScreeningError) return NextResponse.json({ error: error.message }, { status: error.status })
    return apiError(error)
  }
}
