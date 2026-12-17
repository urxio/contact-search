import { describe, expect, it } from "vitest"
import { claimableExcels } from "@/components/home/ClaimableExcels"
import type { PackageRow } from "@/components/home/PackageDialogs"

const row = (id: number, name: string, extra: Partial<PackageRow>): PackageRow =>
  ({ id, name, zipcode: "22150", visibility: "shared", state: "available", ...extra })

describe("claimable Excels on the Search page", () => {
  it("lists assigned-to-me first, then screened, then the rest by name", () => {
    const rows = claimableExcels([
      row(1, "22150 - Springfield - 11-20", {}),
      row(2, "22150 - Springfield - 1-10", {}),
      row(3, "22151 - Springfield - 1-5", { screening: { counts: { keep: 1, review: 2, low_priority: 3 }, releasedAt: "2026-12-15" } }),
      row(4, "22152 - Springfield - 1-8", { state: "assigned", isAssignedToViewer: true }),
    ])
    expect(rows.map((item) => item.id)).toEqual([4, 3, 2, 1])
  })

  it("hides Excels someone else holds, my own uploads, private, completed and unopenable ones", () => {
    const rows = claimableExcels([
      row(1, "taken", { state: "in_progress" }),
      row(2, "assigned elsewhere", { state: "assigned" }),
      row(3, "mine", { isMine: true }),
      row(4, "private", { visibility: "private" }),
      row(5, "done", { state: "completed" }),
      row(6, "locked", { canOpen: false }),
      row(7, "free", {}),
    ])
    expect(rows.map((item) => item.id)).toEqual([7])
  })
})
