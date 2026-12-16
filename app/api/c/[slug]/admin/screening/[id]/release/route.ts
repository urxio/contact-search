import { NextRequest, NextResponse } from "next/server"
import type { PoolClient } from "pg"
import { pool } from "@/lib/db"
import { validateMutationOrigin } from "@/lib/auth"
import { requireScreeningAdmin } from "@/lib/screening-access"
import { validRunId } from "@/lib/screening-jobs"
import { listReleasablePackages, releaseScreenedPackages, ScreeningReleaseError } from "@/lib/screening-release"
import { SegmentConflictError } from "@/lib/team-segments"
import { apiError, assertMultiTenantEnabled, integer } from "../../../../../_shared"

type Context = { params: { slug: string; id: string } }

async function members(congregationId: number) {
  const result = await pool.query(`SELECT m.user_id id,COALESCE(m.display_name,u.display_name) display_name
    FROM congregation_memberships m JOIN users u ON u.id=m.user_id
    WHERE m.congregation_id=$1 AND m.status='active' ORDER BY lower(COALESCE(m.display_name,u.display_name))`, [congregationId])
  return result.rows.map(row => ({ id: Number(row.id), displayName: row.display_name as string }))
}

// Packages a screening covers, with their release state, plus members they can be assigned to.
export async function GET(_req: NextRequest, { params }: Context) {
  try {
    assertMultiTenantEnabled()
    const auth = await requireScreeningAdmin(params.slug)
    if (!validRunId(params.id)) return NextResponse.json({ error: "Screening run not found." }, { status: 404 })
    const [packages, memberList] = await Promise.all([listReleasablePackages(pool, auth.congregation.id, params.id), members(auth.congregation.id)])
    if (!packages.length) return NextResponse.json({ error: "Screening run not found." }, { status: 404 })
    return NextResponse.json({ packages, members: memberList, viewerUserId: auth.user.id }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) { return apiError(error) }
}

// Freezes the run's labels onto the chosen packages and makes them claimable, or assigns them.
export async function POST(req: NextRequest, { params }: Context) {
  let client: PoolClient | undefined
  try {
    assertMultiTenantEnabled()
    validateMutationOrigin(req)
    const auth = await requireScreeningAdmin(params.slug)
    if (!validRunId(params.id)) return NextResponse.json({ error: "Screening run not found." }, { status: 404 })
    const body = await req.json().catch(() => null)
    const packageIds = Array.isArray(body?.packageIds) ? body.packageIds.map(integer) : []
    if (!packageIds.length || packageIds.length > 10 || packageIds.some((id: number | null) => id === null)) {
      return NextResponse.json({ error: "Choose up to 10 packages to release." }, { status: 400 })
    }
    const assignToUserId = body?.assignToUserId == null ? null : integer(body.assignToUserId)
    if (body?.assignToUserId != null && !assignToUserId) return NextResponse.json({ error: "Choose a member or leave it open to claim." }, { status: 400 })
    client = await pool.connect()
    await client.query("BEGIN")
    // Only packages that belong to this run can be released from it.
    const covered = await client.query(`SELECT DISTINCT package_id FROM screening_items WHERE run_id=$1 AND congregation_id=$2 AND package_id=ANY($3::bigint[])`,
      [params.id, auth.congregation.id, packageIds])
    if (covered.rows.length !== new Set(packageIds).size) { await client.query("ROLLBACK"); return NextResponse.json({ error: "A selected package is not part of this screening." }, { status: 404 }) }
    const released = await releaseScreenedPackages(client, { congregationId: auth.congregation.id, actorUserId: auth.user.id, runId: params.id, packageIds, assignToUserId })
    await client.query("COMMIT")
    return NextResponse.json({ released, packages: await listReleasablePackages(pool, auth.congregation.id, params.id) })
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => undefined)
    if (error instanceof ScreeningReleaseError || error instanceof SegmentConflictError) return NextResponse.json({ error: error.message }, { status: error.status })
    return apiError(error)
  } finally { client?.release() }
}
