import { describe, expect, it } from "vitest"
import { countryKey, dictionaryMatches, safeCsvCell, screenSurname, screeningTargets } from "@/lib/screening-policy"

const origin = (country: string, sources = 2) => ({ country, explanation: "Example surname evidence",
  sources: Array.from({ length: sources }, (_, index) => ({ title: "Example", url: `https://example.test/source-${index}` })) })
describe("surname screening policy", () => {
  it("keeps normalized dictionary surnames even when other evidence points outside the target countries", () => {
    expect(screenSurname({ surname: "Dupré", dictionary: new Set(["dupre"]), targets: ["France"], evidence: { kind: "origin", origins: [origin("Germany")] } }).decision).toBe("keep")
    expect(dictionaryMatches("de Villiers", new Set(["villiers"]))).toBe(true)
    expect(dictionaryMatches("D’Angelo", new Set(["d'angelo"]))).toBe(true)
    // Hyphenated surnames match when the whole name or any part is in the dictionary.
    expect(dictionaryMatches("Martin-Smith", new Set(["martin"]))).toBe(true)
    expect(dictionaryMatches("Jean-Baptiste", new Set(["baptiste"]))).toBe(true)
    expect(dictionaryMatches("Saint-Louis", new Set(["saint-louis"]))).toBe(true)
    expect(dictionaryMatches("Marie Jean-Baptiste", new Set(["jean-baptiste"]))).toBe(true)
    expect(dictionaryMatches("Smith-Jones", new Set(["martin"]))).toBe(false)
    expect(dictionaryMatches("B-Smith", new Set(["b"]))).toBe(false)
  })
  it("sends mixed evidence to review when a target association is weaker than the strongest origin", () => {
    const mixed = screenSurname({ surname: "Example", dictionary: new Set(), targets: ["Côte d’Ivoire"], evidence: { kind: "origin", origins: [origin("Germany"), origin("Ivory Coast")] } })
    expect(mixed).toMatchObject({ decision: "review", flag: "mixed_evidence" })
    expect(mixed.reason).toContain("Germany")
    expect(screenSurname({ surname: "Example", dictionary: new Set(), targets: ["Côte d’Ivoire"], evidence: { kind: "origin", origins: [origin("Ivory Coast"), origin("Germany")] } }))
      .toMatchObject({ decision: "keep", flag: null })
    expect(countryKey("DR Congo")).toBe(countryKey("Democratic Republic of the Congo"))
  })
  it("never lowers priority on a single source", () => {
    expect(screenSurname({ surname: "Example", dictionary: new Set(), targets: ["Burkina Faso"], evidence: { kind: "origin", origins: [origin("India", 1)] } }))
      .toMatchObject({ decision: "review", flag: "thin_evidence" })
    expect(screenSurname({ surname: "Example", dictionary: new Set(), targets: ["Burkina Faso"], evidence: { kind: "origin", origins: [origin("India", 0)] } }).reason).toContain("No source")
    // A single source is still enough to keep a target association.
    expect(screenSurname({ surname: "Example", dictionary: new Set(), targets: ["France"], evidence: { kind: "origin", origins: [origin("France", 1)] } }).decision).toBe("keep")
  })
  it("trusts reviewed associations without the source rules", () => {
    expect(screenSurname({ surname: "Example", dictionary: new Set(), targets: ["France"], evidence: { kind: "manual", origins: [origin("Germany", 0)] } }))
      .toMatchObject({ decision: "low_priority", flag: null })
    expect(screenSurname({ surname: "Example", dictionary: new Set(), targets: ["France"], evidence: { kind: "manual", origins: [origin("Germany", 0), origin("France", 0)] } }).decision).toBe("keep")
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
