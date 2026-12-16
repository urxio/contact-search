import type { PoolClient } from "pg"
import { insertPackageAudit } from "@/lib/contact-packages"
import { assertNoSegmentConflict } from "@/lib/team-segments"
import type { ScreeningDecision } from "@/lib/screening-policy"

// A released package carries a frozen copy of the screening labels, one per package row, so
// later research or corrections never change a package somebody is already working on.
export type ScreeningLabel = {
  decision: ScreeningDecision
  reason: string
  origins: { country: string; sources: { url: string; title: string }[] }[]
}
export type PackageScreening = {
  runId: string; releasedAt: string; releasedByUserId: number
  counts: Record<ScreeningDecision, number>
  labels: ScreeningLabel[]
}

export class ScreeningReleaseError extends Error {
  constructor(message: string, public status = 409) { super(message) }
}

const MAX_ORIGINS = 2
const MAX_SOURCES = 2

// Package rows a run covers, with their release state, for the admin release panel.
export async function listReleasablePackages(db: Pick<PoolClient, "query">, congregationId: number, runId: string) {
  const result = await db.query(`
    SELECT cp.id,cp.name,cp.contact_count,cp.screening->>'runId' released_run_id,cp.screening->>'releasedAt' released_at,
      z.zipcode,z.city,s.page_start,s.page_end,s.status,s.owner_user_id,s.owner,
      count(i.id) FILTER (WHERE COALESCE(i.override_decision,t.decision)='keep')::int keep,
      count(i.id) FILTER (WHERE COALESCE(i.override_decision,t.decision)='review')::int review,
      count(i.id) FILTER (WHERE COALESCE(i.override_decision,t.decision)='low_priority')::int low_priority
    FROM screening_items i
    JOIN screening_tasks t ON t.run_id=i.run_id AND t.surname=i.surname
    JOIN contact_packages cp ON cp.id=i.package_id AND cp.congregation_id=i.congregation_id
    JOIN zt_segments s ON s.id=cp.segment_id AND s.congregation_id=cp.congregation_id
    JOIN zt_zipcodes z ON z.id=s.zipcode_id AND z.congregation_id=s.congregation_id
    WHERE i.run_id=$1 AND i.congregation_id=$2
    GROUP BY cp.id,z.zipcode,z.city,s.page_start,s.page_end,s.status,s.owner_user_id,s.owner
    ORDER BY cp.id`, [runId, congregationId])
  return result.rows.map(row => ({
    id: Number(row.id), name: row.name, contactCount: Number(row.contact_count),
    segment: { zipcode: row.zipcode, city: row.city ?? "", pageStart: Number(row.page_start), pageEnd: Number(row.page_end) },
    counts: { keep: row.keep, review: row.review, low_priority: row.low_priority },
    status: row.status as string, ownerUserId: row.owner_user_id == null ? null : Number(row.owner_user_id), owner: row.owner || "",
    releasedAt: row.released_at as string | null, releasedFromThisRun: row.released_run_id === runId,
  }))
}

function sameRow(a: { lastName?: string; address?: string } | undefined, b: { lastName?: string; address?: string } | undefined) {
  const key = (value?: string) => (value ?? "").toLocaleLowerCase().replace(/\s+/g, " ").trim()
  return Boolean(a && b) && key(a!.lastName) === key(b!.lastName) && key(a!.address) === key(b!.address)
}

/** Caller owns the transaction and has checked that the actor is a platform owner. */
export async function releaseScreenedPackages(client: PoolClient, input: {
  congregationId: number; actorUserId: number; runId: string; packageIds: number[]; assignToUserId: number | null
}) {
  const run = (await client.query(`SELECT status FROM screening_runs WHERE id=$1 AND congregation_id=$2 FOR UPDATE`,
    [input.runId, input.congregationId])).rows[0]
  if (!run) throw new ScreeningReleaseError("Screening run not found.", 404)
  if (["queued", "running"].includes(run.status)) throw new ScreeningReleaseError("Pause or finish this screening before releasing packages.")

  let assignee: { display_name: string } | null = null
  if (input.assignToUserId) {
    assignee = (await client.query(`SELECT COALESCE(m.display_name,u.display_name) display_name
      FROM congregation_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.congregation_id=$1 AND m.user_id=$2 AND m.status='active'`, [input.congregationId, input.assignToUserId])).rows[0] ?? null
    if (!assignee) throw new ScreeningReleaseError("Member not found.", 404)
  }

  const released: number[] = []
  for (const packageId of [...new Set(input.packageIds)].sort((a, b) => a - b)) {
    const row = (await client.query(`SELECT cp.id,cp.name,cp.contacts,cp.saved_progress,cp.screening IS NOT NULL released,s.id segment_id,s.status,s.owner_user_id,
        s.zipcode_id,s.page_start,s.page_end
      FROM contact_packages cp JOIN zt_segments s ON s.id=cp.segment_id AND s.congregation_id=cp.congregation_id
      WHERE cp.id=$1 AND cp.congregation_id=$2 FOR UPDATE OF cp,s`, [packageId, input.congregationId])).rows[0]
    if (!row) throw new ScreeningReleaseError("A selected package no longer exists. Refresh and try again.", 404)
    const ownerUserId = row.owner_user_id == null ? null : Number(row.owner_user_id)
    // Only unopened packages: unassigned, assigned to you, or assigned through an earlier release.
    if (row.status !== "Not started" || (ownerUserId !== null && ownerUserId !== input.actorUserId && !row.released)) {
      throw new ScreeningReleaseError(`“${row.name}” is already being worked on or is assigned to someone else, so it can't be released.`)
    }
    const items = (await client.query(`SELECT i.source_row,i.contact,COALESCE(i.override_decision,t.decision) decision,
        CASE WHEN t.status='done' THEN t.reason ELSE 'Not researched yet. Check it manually.' END reason,t.origins
      FROM screening_items i JOIN screening_tasks t ON t.run_id=i.run_id AND t.surname=i.surname
      WHERE i.run_id=$1 AND i.congregation_id=$2 AND i.package_id=$3 ORDER BY i.source_row`, [input.runId, input.congregationId, packageId])).rows
    const contacts: { lastName?: string; address?: string }[] = Array.isArray(row.contacts) ? row.contacts : []
    // The package must still hold the exact rows that were screened.
    if (!items.length || items.length !== contacts.length || items.some((item, index) => item.source_row !== index + 1 || !sameRow(item.contact, contacts[index]))) {
      throw new ScreeningReleaseError(`“${row.name}” changed after this screening. Run a new screening for it before releasing.`)
    }
    const labels: ScreeningLabel[] = items.map(item => ({
      decision: item.decision, reason: item.reason,
      origins: (item.origins ?? []).slice(0, MAX_ORIGINS).map((origin: { country: string; sources?: { url: string; title?: string }[] }) => ({
        country: origin.country,
        sources: (origin.sources ?? []).slice(0, MAX_SOURCES).map(source => ({ url: source.url, title: source.title ?? "" })),
      })),
    }))
    const counts = { keep: 0, review: 0, low_priority: 0 } as Record<ScreeningDecision, number>
    for (const label of labels) counts[label.decision] += 1
    const screening: PackageScreening = { runId: input.runId, releasedAt: new Date().toISOString(), releasedByUserId: input.actorUserId, counts, labels }

    // Saved progress from an earlier claim keeps its own rows; add the labels to them.
    const saved = row.saved_progress
    const savedProgress = saved && Array.isArray(saved.contacts) && saved.contacts.length === labels.length
      ? { ...saved, contacts: saved.contacts.map((contact: object, index: number) => ({ ...contact, screening: labels[index] })) }
      : saved
    await client.query(`UPDATE contact_packages SET screening=$3::jsonb,saved_progress=$4::jsonb,visibility='shared',
        assignment_revision=assignment_revision+1,updated_at=NOW() WHERE id=$1 AND congregation_id=$2`,
      [packageId, input.congregationId, JSON.stringify(screening), savedProgress == null ? null : JSON.stringify(savedProgress)])
    if (assignee) {
      await assertNoSegmentConflict(client, { congregationId: input.congregationId, zipcodeId: Number(row.zipcode_id),
        pageStart: Number(row.page_start), pageEnd: Number(row.page_end), excludeSegmentId: Number(row.segment_id) })
      await client.query(`UPDATE zt_segments SET owner=$1,owner_user_id=$2,status='Not started',updated_at=NOW() WHERE id=$3 AND congregation_id=$4`,
        [assignee.display_name, input.assignToUserId, row.segment_id, input.congregationId])
    } else {
      await client.query(`UPDATE zt_segments SET owner='',owner_user_id=NULL,status='Not started',updated_at=NOW() WHERE id=$1 AND congregation_id=$2`,
        [row.segment_id, input.congregationId])
    }
    await insertPackageAudit(client, { actorUserId: input.actorUserId, congregationId: input.congregationId, action: "contact_package.screening_released",
      packageId, metadata: { runId: input.runId, counts, assignedToUserId: input.assignToUserId } })
    released.push(packageId)
  }
  return released
}
