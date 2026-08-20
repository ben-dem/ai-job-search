// Reads job_scraper/seen_jobs.json — the state file `/scrape` writes and `/rank`
// extends. The schema is additive by contract (see .claude/skills/job-scraper/
// SKILL.md), so unknown fields are preserved on write and never dropped.

import { readFile, writeFile, mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import { paths, type Workspace } from "../config.ts"
import { rebaseDemoDates } from "./demo.ts"

/** Statuses the scraper and /rank assign. */
export const JOB_STATUSES = ["new", "ranked", "evaluated", "skipped", "expired"] as const
export type JobStatus = (typeof JOB_STATUSES)[number]

export interface SeenJob {
  title?: string
  company?: string
  url?: string
  location?: string
  deadline?: string | null
  first_seen?: string
  fit?: string
  status?: string
  rank_score?: number
  rank_verdict?: string
  rank_date?: string
  /** Anything a future command adds; carried through untouched on write. */
  [key: string]: unknown
}

export interface Job extends SeenJob {
  key: string
}

interface SeenJobsFile {
  seen: Record<string, SeenJob>
  [key: string]: unknown
}

async function readSeenFile(ws: Workspace): Promise<SeenJobsFile> {
  try {
    const raw = await readFile(paths(ws).seenJobs, "utf-8")
    const parsed = JSON.parse(ws.demo ? rebaseDemoDates(raw) : raw) as SeenJobsFile
    if (!parsed || typeof parsed !== "object" || typeof parsed.seen !== "object") {
      return { seen: {} }
    }
    return parsed
  } catch (e) {
    // Missing file is the normal state before the first /scrape — not an error.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { seen: {} }
    throw e
  }
}

/** All seen jobs, newest first (rank score breaks ties within a day). */
export async function listJobs(ws: Workspace): Promise<Job[]> {
  const file = await readSeenFile(ws)
  const jobs = Object.entries(file.seen).map(([key, job]) => ({ ...job, key }))
  jobs.sort((a, b) => {
    const date = (b.first_seen ?? "").localeCompare(a.first_seen ?? "")
    if (date !== 0) return date
    return (b.rank_score ?? -1) - (a.rank_score ?? -1)
  })
  return jobs
}

/**
 * Update one job's status. Only `status` is writable from the UI: scores and
 * verdicts belong to `/rank`, which owns the scoring framework, and a dashboard
 * that let you hand-edit them would put un-earned numbers in front of `/apply`.
 */
export async function updateJobStatus(
  ws: Workspace,
  key: string,
  status: string,
): Promise<Job | null> {
  if (!(JOB_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`unknown status: ${status}`)
  }
  const file = await readSeenFile(ws)
  const job = file.seen[key]
  if (!job) return null
  job.status = status
  const target = paths(ws).seenJobs
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, JSON.stringify(file, null, 2) + "\n", "utf-8")
  return { ...job, key }
}
