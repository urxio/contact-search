import { afterEach, describe, expect, it, vi } from "vitest"
import { changeDictionary, surnamesToAdd, surnamesToRemove } from "@/lib/dictionary-client"

describe("platform owner quick dictionary edits", () => {
  afterEach(() => vi.unstubAllGlobals())
  it("adds whole surnames only, normalized and without duplicates", () => {
    expect(surnamesToAdd(["Aman", "AMAN", "Jean-Baptiste", "D’Arcy", "Lefèvre", "  ", "X"])).toEqual(["aman", "jean-baptiste", "d'arcy", "lefevre"])
  })
  it("removes every form that could have matched, so a hyphen part match is covered", () => {
    expect(surnamesToRemove(["Aman"])).toEqual(["aman"])
    expect(surnamesToRemove(["Saint-Louis"]).sort()).toEqual(["louis", "saint", "saint-louis"])
  })
  it("returns what the server changed and surfaces its errors", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ applied: ["aman"] }) })
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: "Not found" }) })
    vi.stubGlobal("fetch", fetch)
    expect(await changeDictionary("remove", ["aman"])).toEqual(["aman"])
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ action: "remove", names: ["aman"] })
    await expect(changeDictionary("add", ["aman"])).rejects.toThrow("Not found")
  })
})
