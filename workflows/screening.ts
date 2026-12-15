import { sleep } from "workflow"

async function processItem(runId: string, generation: number) {
  "use step"
  const { processScreeningItem } = await import("@/lib/screening-jobs")
  return processScreeningItem(runId, generation)
}

export async function screenPackageRun(runId: string, generation: number) {
  "use workflow"
  while (true) {
    const result = await processItem(runId, generation)
    if (result === "stop") return
    if (result === "wait") await sleep("10s")
  }
}
