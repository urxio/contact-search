import { describe, expect, it } from "vitest"
import { countryKey, dictionaryMatches, safeCsvCell, screenSurname, screeningTargets } from "@/lib/screening-policy"

const origin = (country: string) => ({ country, explanation: "Example surname evidence", sources: [{ title: "Example", url: "https://example.test/source" }] })
describe("surname screening policy", () => {
  it("keeps normalized dictionary surnames even when other evidence points outside the target countries", () => {
    expect(screenSurname({ surname: "Dupré", dictionary: new Set(["dupre"]), targets: ["France"], evidence: { kind: "origin", origins: [origin("Germany")] } }).decision).toBe("keep")
    expect(dictionaryMatches("de Villiers", new Set(["villiers"]))).toBe(true)
    expect(dictionaryMatches("D’Angelo", new Set(["d'angelo"]))).toBe(true)
    expect(dictionaryMatches("Martin-Smith", new Set(["martin"]))).toBe(false)
  })
  it("keeps a supported target association even when it is not the first reported country", () => {
    expect(screenSurname({ surname: "Example", dictionary: new Set(), targets: ["Côte d’Ivoire"], evidence: { kind: "origin", origins: [origin("Germany"), origin("Ivory Coast")] } }).decision).toBe("keep")
    expect(countryKey("DR Congo")).toBe(countryKey("Democratic Republic of the Congo"))
  })
  it("keeps absent and inconclusive research in review rather than manufacturing a zero percentage", () => {
    for (const surname of ["", "Example"]) expect(screenSurname({ surname, dictionary: new Set(), targets: ["France"] }).decision).toBe("review")
    expect(screenSurname({ surname: "Example", dictionary: new Set(), targets: ["France"], evidence: { kind: "origin", origins: [] } }).decision).toBe("review")
  })
  it("makes outside-scope evidence a reversible low-priority suggestion", () => {
    const result = screenSurname({ surname: "Example", dictionary: new Set(), targets: ["France"], evidence: { kind: "origin", origins: [origin("Germany")] } })
    expect(result.decision).toBe("low_priority")
    expect(result.reason).toContain("reversible")
  })
  it("validates country policy and protects exports from spreadsheet formulas", () => {
    expect(screeningTargets(["France", "France", "Haiti"])).toEqual(["France", "Haiti"])
    expect(screeningTargets([])).toBeNull()
    expect(screeningTargets(["Made up"])).toBeNull()
    expect(safeCsvCell('=HYPERLINK("https://example.test")')).toBe('"\'=HYPERLINK(""https://example.test"")"')
    expect(safeCsvCell("\t+1555")).toBe('"\'\t+1555"')
    expect(safeCsvCell('Plain "name"')).toBe('"Plain ""name"""')
  })
})
