import { describe, expect, test } from "bun:test"
import { rebaseDemoDates, SAMPLE_ANCHOR } from "../src/data/demo.ts"

describe("rebaseDemoDates", () => {
  test("is a no-op on the anchor day", () => {
    const text = `{"first_seen": "${SAMPLE_ANCHOR}"}`
    expect(rebaseDemoDates(text, new Date(`${SAMPLE_ANCHOR}T09:00:00Z`))).toBe(text)
  })

  test("shifts every date by the same number of days", () => {
    // Anchor + 10 days: a deadline 4 days after the anchor stays 4 days ahead.
    const today = new Date("2026-08-30T00:00:00Z")
    const out = rebaseDemoDates(`seen 2026-08-20, deadline 2026-08-24`, today)
    expect(out).toBe("seen 2026-08-30, deadline 2026-09-03")
  })

  test("leaves non-date numbers alone", () => {
    expect(rebaseDemoDates('{"rank_score": 81}', new Date("2026-09-01T00:00:00Z"))).toBe(
      '{"rank_score": 81}',
    )
  })
})
