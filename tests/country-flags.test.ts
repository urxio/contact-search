import { existsSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { flagCodeForCountry, flagImageForCountry } from "@/lib/country-flags"

describe("country flags", () => {
  it("finds flags for country names and common variants", () => {
    expect(flagImageForCountry("France")).toBe("/flags/fr.svg")
    expect(flagCodeForCountry("Viet Nam")).toBe("vn")
    expect(flagCodeForCountry("Ivory Coast")).toBe("ci")
    expect(flagCodeForCountry("Côte d'Ivoire")).toBe("ci")
    expect(flagCodeForCountry("United Kingdom")).toBe("gb")
  })

  it("uses subdivision flags for England, Scotland, Wales and Northern Ireland", () => {
    expect(flagCodeForCountry("England")).toBe("gb-eng")
    expect(flagCodeForCountry("Scotland")).toBe("gb-sct")
    expect(flagCodeForCountry("Wales")).toBe("gb-wls")
    expect(flagCodeForCountry("Northern Ireland")).toBe("gb-nir")
  })

  it("does not guess a flag for ambiguous or historical names", () => {
    expect(flagImageForCountry("Congo")).toBeNull()
    expect(flagImageForCountry("Prussia")).toBeNull()
  })

  it("ships an image for common origin countries", () => {
    const names = ["France", "England", "Scotland", "Wales", "Ireland", "Germany", "Italy", "Spain",
      "Portugal", "Belgium", "Switzerland", "Netherlands", "Canada", "Haiti", "United States",
      "Vietnam", "China", "Poland", "Russia", "Mexico", "Lebanon", "Morocco", "Algeria", "Benin", "Burkina Faso", "Serbia", "Timor-Leste", "Congo - Kinshasa"]
    for (const name of names) {
      const image = flagImageForCountry(name)
      expect(image, name).not.toBeNull()
      expect(existsSync(path.join(process.cwd(), "public", image!)), name).toBe(true)
    }
  })
})
