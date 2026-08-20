// Demo-mode date handling.
//
// The bundled sample data is written around a fixed authoring date. Left alone,
// every demo deadline would be in the past a month later and the "deadlines this
// week" card would look broken. In demo mode only, every ISO date in the sample
// files is shifted by the same offset, so the sample set always reads as if it
// were collected today. Real workspace files are never touched by this.

/** The day the sample data was authored — its "today". */
export const SAMPLE_ANCHOR = "2026-08-20"

const DAY_MS = 86_400_000
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g

/** Shift every ISO date in `text` by (today - SAMPLE_ANCHOR), in whole days. */
export function rebaseDemoDates(text: string, today = new Date()): string {
  const anchor = Date.parse(`${SAMPLE_ANCHOR}T00:00:00Z`)
  const now = Date.parse(`${today.toISOString().slice(0, 10)}T00:00:00Z`)
  const offset = Math.round((now - anchor) / DAY_MS)
  if (offset === 0) return text
  return text.replace(ISO_DATE, (match) => {
    const parsed = Date.parse(`${match}T00:00:00Z`)
    if (Number.isNaN(parsed)) return match
    return new Date(parsed + offset * DAY_MS).toISOString().slice(0, 10)
  })
}
