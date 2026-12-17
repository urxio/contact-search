function normalizeCountryName(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
}

const countryCodes = new Map<string, string>()

// Retired or placeholder codes that share a name with a current country
// (for example SU "Russia" or YU "Serbia"); they must never win the lookup.
const retiredCodes = new Set(["AN", "BU", "CS", "DD", "DY", "EZ", "FX", "HV", "NH", "QO", "RH", "SU",
  "TP", "UK", "VD", "XA", "XB", "YD", "YU", "ZR", "ZZ"])

if (typeof Intl.DisplayNames === "function") {
  const regionNames = new Intl.DisplayNames(["en"], { type: "region" })
  for (let first = 65; first <= 90; first++) {
    for (let second = 65; second <= 90; second++) {
      const code = String.fromCharCode(first, second)
      if (retiredCodes.has(code)) continue
      const name = regionNames.of(code)
      if (name && name !== code) countryCodes.set(normalizeCountryName(name), code)
    }
  }
}

for (const [name, code] of Object.entries({
  france: "FR", vietnam: "VN", china: "CN", "united states": "US",
  "united kingdom": "GB", "united states of america": "US", usa: "US", uk: "GB",
  "great britain": "GB", "czech republic": "CZ", "ivory coast": "CI",
  "cote d ivoire": "CI", turkey: "TR", "viet nam": "VN", burma: "MM",
})) countryCodes.set(name, code)

const subdivisionCodes: Record<string, string> = {
  england: "gb-eng",
  scotland: "gb-sct",
  wales: "gb-wls",
  "northern ireland": "gb-nir",
}

/** Lowercase flag file code, e.g. "fr" or "gb-eng", or null when unknown. */
export function flagCodeForCountry(country: string): string | null {
  const normalized = normalizeCountryName(country)
  const subdivision = subdivisionCodes[normalized]
  if (subdivision) return subdivision
  return countryCodes.get(normalized)?.toLowerCase() ?? null
}

/** Image path of the flag. Images, not emoji: Windows has no flag emoji. */
export function flagImageForCountry(country: string): string | null {
  const code = flagCodeForCountry(country)
  return code ? `/flags/${code}.svg` : null
}
