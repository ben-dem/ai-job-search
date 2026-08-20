// RFC 4180 CSV, just enough of it for job_search_tracker.csv.
//
// The tracker is hand-edited in spreadsheets as often as it is written by
// `/apply` and `/outcome`, so the parser has to survive quoted commas, embedded
// newlines in the notes column, escaped quotes, and CRLF line endings. Writing
// goes through the same module so a round-trip through the dashboard never
// corrupts a row a user typed by hand.

/** Split CSV text into rows of raw cell strings. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  // Strip a UTF-8 BOM: Excel writes one, and it would otherwise become part of
  // the first header name.
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      quoted = true
    } else if (ch === ",") {
      row.push(cell)
      cell = ""
    } else if (ch === "\n" || ch === "\r") {
      // Treat CRLF as one terminator.
      if (ch === "\r" && src[i + 1] === "\n") i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
    } else {
      cell += ch
    }
  }
  // A trailing cell only counts as a row if something was actually read; a file
  // ending in a newline must not produce a phantom empty row.
  if (cell !== "" || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

/** Parse into objects keyed by the header row. */
export function parseCsvRecords(text: string): {
  header: string[]
  records: Record<string, string>[]
} {
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ""))
  if (rows.length === 0) return { header: [], records: [] }
  const header = rows[0]!.map((h) => h.trim())
  const records = rows.slice(1).map((row) => {
    const rec: Record<string, string> = {}
    header.forEach((key, i) => {
      rec[key] = (row[i] ?? "").trim()
    })
    return rec
  })
  return { header, records }
}

/** Quote a cell only when it needs it, so hand-edited files stay diff-clean. */
export function escapeCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

/** Serialize records back to CSV using the given column order. */
export function serializeCsv(header: string[], records: Record<string, string>[]): string {
  const lines = [header.map(escapeCell).join(",")]
  for (const rec of records) {
    lines.push(header.map((key) => escapeCell(rec[key] ?? "")).join(","))
  }
  return lines.join("\n") + "\n"
}
