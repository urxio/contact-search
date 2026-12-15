import { sleep } from "workflow"
import type { ScreeningStep } from "@/lib/screening-jobs"

// Lanes per run. Actual provider calls are also bounded by the shared cap
// (SCREENING_GLOBAL_CONCURRENCY) enforced in Postgres across all runs.
export const SCREENING_LANES = 3

async function processStep(runId: string, generation: number) {
  "use step"
  const { processScreeningStep } = await import("@/lib/screening-jobs")
  return processScreeningStep(runId, generation)
}

// Plain orchestration helper; it runs inside the workflow and only calls steps and sleep.
export async function runScreeningLanes(lanes: number, step: () => Promise<ScreeningStep>, wait: (ms: number) => Promise<void>) {
  async function lane(index: number) {
    while (true) {
      const result = await step()
      if (result.action === "stop") return
      if (result.action === "next") continue
      // When only in-flight surnames remain, extra lanes finish; lane 0 keeps watch.
      if (result.action === "idle" && index > 0) return
      await wait(result.waitMs)
    }
  }
  const running: Promise<void>[] = []
  for (let index = 0; index < lanes; index++) running.push(lane(index))
  await Promise.all(running)
}

export async function screenPackageRun(runId: string, generation: number) {
  "use workflow"
  await runScreeningLanes(SCREENING_LANES, () => processStep(runId, generation), ms => sleep(ms))
}
