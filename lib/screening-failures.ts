// Classifies provider failures by status and error type only. Provider bodies,
// keys and contact data never reach this module or the stored outcome.
export type ResearchFailure = {
  outcome: "rate_limited" | "timeout" | "network_error" | "provider_error" | "http_error" | "invalid_response"
  httpStatus: number | null
  transient: boolean
  delaySeconds: number
}

export const SCREENING_MAX_ATTEMPTS = 2
const MIN_DELAY = 5
const MAX_DELAY = 300

function clampDelay(seconds: number) {
  return Math.min(MAX_DELAY, Math.max(MIN_DELAY, Math.ceil(seconds)))
}

export function classifyResearchFailure(error: unknown): ResearchFailure {
  const value = error as { name?: unknown; status?: unknown; retryAfterSeconds?: unknown; cause?: unknown } | null
  const status = value && value.name === "SurnameResearchHttpError" && typeof value.status === "number" ? value.status : null
  const retryAfter = value && typeof value.retryAfterSeconds === "number" && Number.isFinite(value.retryAfterSeconds) ? value.retryAfterSeconds : null
  if (status === 429) return { outcome: "rate_limited", httpStatus: status, transient: true, delaySeconds: clampDelay(retryAfter ?? 60) }
  if (status !== null && (status === 408 || status >= 500)) {
    return { outcome: "provider_error", httpStatus: status, transient: true, delaySeconds: clampDelay(retryAfter ?? 30) }
  }
  if (status !== null) return { outcome: "http_error", httpStatus: status, transient: false, delaySeconds: 0 }
  const name = value && typeof value.name === "string" ? value.name : ""
  if (name === "TimeoutError" || name === "AbortError") return { outcome: "timeout", httpStatus: null, transient: true, delaySeconds: 30 }
  // undici reports connection failures as TypeError("fetch failed").
  if (error instanceof TypeError) return { outcome: "network_error", httpStatus: null, transient: true, delaySeconds: 20 }
  return { outcome: "invalid_response", httpStatus: null, transient: false, delaySeconds: 0 }
}

// Shared across all runs and workspaces: at most this many provider calls in flight.
export function screeningGlobalConcurrency() {
  const value = Number(process.env.SCREENING_GLOBAL_CONCURRENCY ?? 3)
  return Number.isInteger(value) ? Math.min(10, Math.max(1, value)) : 3
}
