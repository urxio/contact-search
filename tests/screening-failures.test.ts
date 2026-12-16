import { afterEach, describe, expect, it } from "vitest"
import { classifyResearchFailure, screeningGlobalConcurrency } from "@/lib/screening-failures"
import { originResearchRequest, parseRetryAfter, SurnameResearchHttpError } from "@/lib/surname-research"

describe("screening provider failure classification", () => {
  afterEach(() => { delete process.env.SCREENING_GLOBAL_CONCURRENCY })
  it("treats rate limits as transient and honours a bounded Retry-After", () => {
    expect(classifyResearchFailure(new SurnameResearchHttpError(429, 12))).toEqual({ outcome: "rate_limited", httpStatus: 429, transient: true, delaySeconds: 12 })
    expect(classifyResearchFailure(new SurnameResearchHttpError(429, null)).delaySeconds).toBe(60)
    expect(classifyResearchFailure(new SurnameResearchHttpError(429, 9999)).delaySeconds).toBe(300)
    expect(classifyResearchFailure(new SurnameResearchHttpError(429, 0)).delaySeconds).toBe(5)
  })
  it("retries server errors, timeouts and network failures later", () => {
    expect(classifyResearchFailure(new SurnameResearchHttpError(503, null))).toMatchObject({ outcome: "provider_error", transient: true, delaySeconds: 30 })
    expect(classifyResearchFailure(new SurnameResearchHttpError(408, null))).toMatchObject({ transient: true })
    expect(classifyResearchFailure(new DOMException("timed out", "TimeoutError"))).toMatchObject({ outcome: "timeout", transient: true })
    expect(classifyResearchFailure(new TypeError("fetch failed"))).toMatchObject({ outcome: "network_error", transient: true })
  })
  it("does not delay client errors or invalid responses", () => {
    expect(classifyResearchFailure(new SurnameResearchHttpError(401, null))).toMatchObject({ outcome: "http_error", transient: false, delaySeconds: 0 })
    expect(classifyResearchFailure(new Error("Incomplete origin research"))).toMatchObject({ outcome: "invalid_response", transient: false })
  })
  it("keeps the original error message for the manual research route", () => {
    expect(new SurnameResearchHttpError(502, null).message).toBe("OpenRouter origin research returned HTTP 502")
  })
  it("parses Retry-After seconds and dates", () => {
    expect(parseRetryAfter("17")).toBe(17)
    expect(parseRetryAfter(new Date(Date.UTC(2026, 0, 1, 0, 0, 30)).toUTCString(), Date.UTC(2026, 0, 1))).toBe(30)
    expect(parseRetryAfter("soon")).toBeNull()
    expect(parseRetryAfter(null)).toBeNull()
  })
  it("researches with Luna using Parallel fast web search and sends only the surname", () => {
    const body = originResearchRequest("example", 8)
    expect(body.model).toBe("openai/gpt-6-luna")
    expect(body.tools[0].parameters).toMatchObject({ engine: "parallel", mode: "fast", max_uses: 2 })
    expect(body.input).toBe(JSON.stringify({ surname: "example" }))
  })
  it("bounds the shared concurrency setting", () => {
    expect(screeningGlobalConcurrency()).toBe(3)
    process.env.SCREENING_GLOBAL_CONCURRENCY = "50"; expect(screeningGlobalConcurrency()).toBe(10)
    process.env.SCREENING_GLOBAL_CONCURRENCY = "0"; expect(screeningGlobalConcurrency()).toBe(1)
    process.env.SCREENING_GLOBAL_CONCURRENCY = "x"; expect(screeningGlobalConcurrency()).toBe(3)
  })
})
