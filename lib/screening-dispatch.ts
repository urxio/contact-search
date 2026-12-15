import { start } from "workflow/api"
import { screenPackageRun } from "@/workflows/screening"
import { pool } from "@/lib/db"

export async function dispatchScreeningRun(id: string, generation: number) {
  try {
    const workflow = await start(screenPackageRun, [id, generation])
    await pool.query(`UPDATE screening_runs SET workflow_id=$3 WHERE id=$1 AND generation=$2`, [id, generation, workflow.runId])
  } catch {
    // The persisted run is recoverable even when initial workflow delivery is uncertain.
    // A resume increments generation, so an old delivery cannot continue dispatching.
    await pool.query(`UPDATE screening_runs SET status='paused',last_error='Background processing could not start. Resume to retry.',updated_at=NOW()
      WHERE id=$1 AND generation=$2 AND status IN ('queued','running')`, [id, generation])
  }
}
