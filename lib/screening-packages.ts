import type { PoolClient } from "pg"

// All screening queries use cp/s/z and $2 for the viewing/executing admin.
// Submission history remains relevant after a completed package is released.
export const SCREENING_PACKAGE_ELIGIBILITY = `s.status<>'Completed'
  AND (s.owner_user_id=$2 OR (s.owner_user_id IS NULL AND trim(s.owner)=''))
  AND NOT EXISTS (
    SELECT 1 FROM submissions submitted
    CROSS JOIN LATERAL regexp_match(trim(submitted.territory_page_range),
      '^([0-9]+)[[:space:]]*(-|–|—|to)[[:space:]]*([0-9]+)$','i') AS pages(bounds)
    WHERE submitted.congregation_id=cp.congregation_id
      AND trim(submitted.territory_zipcode)=z.zipcode
      AND (pages.bounds)[1]::numeric>=1
      AND (pages.bounds)[3]::numeric>=(pages.bounds)[1]::numeric
      AND (pages.bounds)[1]::numeric<=COALESCE(s.page_end,z.total_pages)
      AND (pages.bounds)[3]::numeric>=s.page_start
  )
  AND NOT EXISTS (
    SELECT 1 FROM audit_events submitted
    WHERE submitted.congregation_id=cp.congregation_id AND submitted.action='submission.created'
      AND submitted.metadata->'completedSegmentIds' @> jsonb_build_array(s.id)
  )`

export const SCREENING_PACKAGE_JOINS = `FROM contact_packages cp
  JOIN zt_segments s ON s.id=cp.segment_id AND s.congregation_id=cp.congregation_id
  JOIN zt_zipcodes z ON z.id=s.zipcode_id AND z.congregation_id=s.congregation_id`

export const SCREENING_UNAVAILABLE_MESSAGE = "A selected ZIP package was submitted, completed, removed, or assigned to another user. Refresh and choose eligible packages."

export async function eligibleScreeningPackageIds(db: Pick<PoolClient, "query">, congregationId: number, userId: number, packageIds: number[], lock = false) {
  const result = await db.query(`SELECT cp.id ${SCREENING_PACKAGE_JOINS}
    WHERE cp.congregation_id=$1 AND ${SCREENING_PACKAGE_ELIGIBILITY} AND cp.id=ANY($3::bigint[])
    ORDER BY cp.id ${lock ? "FOR SHARE OF cp,s" : ""}`, [congregationId,userId,packageIds])
  return result.rows.map(row => Number(row.id))
}
