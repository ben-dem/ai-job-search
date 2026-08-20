// Reads and writes job_search_tracker.csv — the application ledger that
// /scrape and /rank use for dedup and /outcome updates on resolution.
//
// Writes preserve the file's own column order and any extra columns a user
// added by hand: the header on disk wins over the canonical one below, which is
// only used when the file has to be created from scratch.

import { readFile, writeFile } from "node:fs/promises"
import { parseCsvRecords, serializeCsv } from "../lib/csv.ts"
import { paths, type Workspace } from "../config.ts"
import { rebaseDemoDates } from "./demo.ts"

/** The header `/outcome` creates the file with. */
export const TRACKER_COLUMNS = [
  "date",
  "company",
  "sector",
  "role",
  "role_type",
  "channel",
  "status",
  "contact_person",
  "fit_rating",
  "notes",
  "cv_file",
  "cover_letter_file",
  "source",
] as const

/**
 * Statuses the framework recognises. The first three are open states; the rest
 * are the resolutions `/setup` calibrates on (documents/README.md).
 */
export const OPEN_STATUSES = ["applied", "in_progress", "interview_only"] as const
export const FINAL_STATUSES = ["hired", "offer_declined", "rejected", "no_response"] as const
export const TRACKER_STATUSES = [...OPEN_STATUSES, ...FINAL_STATUSES] as const

export interface Application extends Record<string, string> {
  /** Row index in the file, 0-based over data rows — the edit handle. */
  id: string
}

interface TrackerFile {
  header: string[]
  records: Record<string, string>[]
}

async function readTracker(ws: Workspace): Promise<TrackerFile> {
  try {
    const raw = await readFile(paths(ws).tracker, "utf-8")
    const parsed = parseCsvRecords(ws.demo ? rebaseDemoDates(raw) : raw)
    if (parsed.header.length === 0) return { header: [...TRACKER_COLUMNS], records: [] }
    return parsed
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return { header: [...TRACKER_COLUMNS], records: [] }
    }
    throw e
  }
}

async function writeTracker(ws: Workspace, file: TrackerFile): Promise<void> {
  await writeFile(paths(ws).tracker, serializeCsv(file.header, file.records), "utf-8")
}

function withIds(file: TrackerFile): Application[] {
  return file.records.map((rec, i) => ({ ...rec, id: String(i) }) as Application)
}

/** Every tracked application, most recently applied first. */
export async function listApplications(ws: Workspace): Promise<Application[]> {
  const rows = withIds(await readTracker(ws))
  return rows.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))
}

/** Append a row. Unknown keys are dropped so the CSV shape stays stable. */
export async function addApplication(
  ws: Workspace,
  values: Record<string, string>,
): Promise<Application> {
  const file = await readTracker(ws)
  const record: Record<string, string> = {}
  for (const column of file.header) record[column] = (values[column] ?? "").trim()
  if (!record.date) record.date = new Date().toISOString().slice(0, 10)
  if (!record.status) record.status = "applied"
  file.records.push(record)
  await writeTracker(ws, file)
  return { ...record, id: String(file.records.length - 1) } as Application
}

/** Patch one row in place. Returns null when the row is gone (stale UI). */
export async function updateApplication(
  ws: Workspace,
  id: string,
  values: Record<string, string>,
): Promise<Application | null> {
  const file = await readTracker(ws)
  const index = Number(id)
  const record = Number.isInteger(index) ? file.records[index] : undefined
  if (!record) return null
  for (const [key, value] of Object.entries(values)) {
    // Only columns the file already has: a typo in the UI must not silently
    // add a column to everyone's spreadsheet.
    if (file.header.includes(key)) record[key] = String(value).trim()
  }
  await writeTracker(ws, file)
  return { ...record, id } as Application
}

/** True when the application is still live (no final resolution recorded). */
export function isOpen(app: Record<string, string>): boolean {
  const status = (app.status ?? "").toLowerCase().trim()
  return !(FINAL_STATUSES as readonly string[]).includes(status)
}
