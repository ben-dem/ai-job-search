import { describe, expect, test } from "bun:test"
import { escapeCell, parseCsv, parseCsvRecords, serializeCsv } from "../src/lib/csv.ts"

describe("parseCsv", () => {
  test("splits plain rows", () => {
    expect(parseCsv("a,b\n1,2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ])
  })

  test("keeps commas and newlines inside quoted cells", () => {
    const rows = parseCsv('a,b\n"one, two","line1\nline2"\n')
    expect(rows[1]).toEqual(["one, two", "line1\nline2"])
  })

  test("unescapes doubled quotes", () => {
    expect(parseCsv('a\n"he said ""hi"""\n')[1]).toEqual(['he said "hi"'])
  })

  test("handles CRLF and a leading BOM", () => {
    expect(parseCsv("﻿a,b\r\n1,2\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ])
  })

  test("a trailing newline does not create a phantom row", () => {
    expect(parseCsv("a\n1\n")).toHaveLength(2)
  })
})

describe("parseCsvRecords", () => {
  test("keys cells by header and trims", () => {
    const { header, records } = parseCsvRecords("date, company\n2026-01-01, Acme\n")
    expect(header).toEqual(["date", "company"])
    expect(records).toEqual([{ date: "2026-01-01", company: "Acme" }])
  })

  test("missing trailing cells become empty strings", () => {
    const { records } = parseCsvRecords("a,b,c\n1,2\n")
    expect(records[0]).toEqual({ a: "1", b: "2", c: "" })
  })
})

describe("serializeCsv", () => {
  test("quotes only what needs quoting", () => {
    expect(escapeCell("plain")).toBe("plain")
    expect(escapeCell("with, comma")).toBe('"with, comma"')
    expect(escapeCell('say "hi"')).toBe('"say ""hi"""')
  })

  test("round-trips a row with commas, quotes and newlines", () => {
    const header = ["a", "b"]
    const records = [{ a: 'x, "y"', b: "line1\nline2" }]
    const parsed = parseCsvRecords(serializeCsv(header, records))
    // parseCsvRecords trims, so compare against the trimmed source values.
    expect(parsed.records[0]!.a).toBe('x, "y"')
    expect(parsed.records[0]!.b).toBe("line1\nline2")
  })

  test("writes columns in header order and fills gaps", () => {
    expect(serializeCsv(["a", "b"], [{ b: "2" }])).toBe("a,b\n,2\n")
  })
})
