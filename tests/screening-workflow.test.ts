import { describe, expect, it, vi } from "vitest"
import type { ScreeningStep } from "@/lib/screening-jobs"
import { runScreeningLanes } from "@/workflows/screening"

describe("screening workflow lanes", () => {
  it("runs lanes in parallel, retires extra lanes when idle and sleeps for the requested wait", async () => {
    const results: ScreeningStep[] = [
      { action: "next" }, { action: "idle", waitMs: 10_000 }, { action: "idle", waitMs: 10_000 },
      { action: "wait", waitMs: 30_000 }, { action: "idle", waitMs: 10_000 }, { action: "stop" },
    ]
    const step = vi.fn(async () => results.shift() ?? { action: "stop" as const })
    const wait = vi.fn(async (_ms: number) => {})
    await runScreeningLanes(3, step, wait)
    expect(wait.mock.calls.map(call => call[0])).toEqual([30_000, 10_000])
    expect(step).toHaveBeenCalledTimes(6)
  })
  it("ends every lane when the run stops", async () => {
    const step = vi.fn(async (): Promise<ScreeningStep> => ({ action: "stop" }))
    await runScreeningLanes(3, step, async () => {})
    expect(step).toHaveBeenCalledTimes(3)
  })
})
