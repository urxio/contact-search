import { afterEach, describe, expect, it, vi } from "vitest"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe("browser dictionary loading", () => {
  it("loads the platform dictionary and refreshes it after the short cache expires", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-08-22T12:00:00Z"))
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ lines: ["dupont"] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ lines: ["martin"] }), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const dictionary = await import("@/utils/french-name-detection")
    await dictionary.loadDictionaryIfNeeded()
    expect(dictionary.isPotentiallyFrench("Jean Dupont")).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(59_000)
    await dictionary.loadDictionaryIfNeeded()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(2_000)
    await dictionary.loadDictionaryIfNeeded()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(dictionary.isPotentiallyFrench("Jean Dupont")).toBe(false)
    expect(dictionary.isPotentiallyFrench("Jean Martin")).toBe(true)
  })

  it("matches hyphenated surnames by their parts and whole form", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ lines: ["baptiste", "saint-louis"] }), { status: 200 })))
    const dictionary = await import("@/utils/french-name-detection")
    await dictionary.loadDictionaryIfNeeded()
    expect(dictionary.isPotentiallyFrench("Alex Jean-Baptiste")).toBe(true)
    expect(dictionary.isPotentiallyFrench("Alex Saint-Louis")).toBe(true)
    expect(dictionary.isPotentiallyFrench("Alex Smith-Jones")).toBe(false)
    expect(dictionary.dictionaryCandidates("marie jean-baptiste")).toEqual(["marie jean-baptiste", "marie", "jean-baptiste", "jean", "baptiste"])
  })
  it("keeps the last successful dictionary when a refresh temporarily fails", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-08-22T12:00:00Z"))
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ lines: ["dupont"] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    vi.stubGlobal("fetch", fetchMock)
    vi.spyOn(console, "warn").mockImplementation(() => undefined)

    const dictionary = await import("@/utils/french-name-detection")
    await dictionary.loadDictionaryIfNeeded()
    vi.advanceTimersByTime(61_000)
    await dictionary.loadDictionaryIfNeeded()

    expect(dictionary.isPotentiallyFrench("Jean Dupont")).toBe(true)
  })

  it("can force a fresh dictionary fetch for a new Excel import", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-08-22T12:00:00Z"))
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ lines: ["dupont"] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ lines: ["martin"] }), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const dictionary = await import("@/utils/french-name-detection")
    await dictionary.loadDictionaryIfNeeded()
    await dictionary.loadDictionaryIfNeeded(true)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(dictionary.isPotentiallyFrench("Jean Martin")).toBe(true)
    expect(dictionary.isPotentiallyFrench("Jean Dupont")).toBe(false)
  })
})
