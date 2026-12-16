// Research models an admin may choose per run. Each was checked against this app's
// web-search + strict JSON request before being listed; add new ones only after a comparison.
export const SCREENING_RESEARCH_MODELS = [
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna", description: "Recommended. Most accurate and fastest in testing." },
  { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", description: "Accurate in testing, but slower, about 1.5× the cost per lookup, and may list countries where a name is common today." },
] as const
export type ScreeningResearchModel = typeof SCREENING_RESEARCH_MODELS[number]["id"]
export const DEFAULT_SCREENING_MODEL: ScreeningResearchModel = "openai/gpt-6-luna"

export function screeningResearchModel(value: unknown): ScreeningResearchModel | null {
  if (value === undefined || value === null) return DEFAULT_SCREENING_MODEL
  return SCREENING_RESEARCH_MODELS.find(model => model.id === value)?.id ?? null
}
