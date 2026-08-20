// Pipeline numbers for the dashboard: how much the scraper found, how much of
// it survived ranking, how many applications are live, and what resolved.
//
// Everything is derived from the same files the commands own — the dashboard
// keeps no state of its own, so it can never disagree with `/scrape` output.

import { listJobs, type Job } from "./jobs.ts"
import { listApplications, FINAL_STATUSES, type Application } from "./tracker.ts"
import type { Workspace } from "../config.ts"

/** Score at which /rank's bands call a posting a Good Fit or better. */
export const SHORTLIST_SCORE = 60

/** A deadline this close is flagged urgent, matching /rank's 🔥 marker. */
export const URGENT_DAYS = 7

export interface Summary {
  jobs: {
    total: number
    byStatus: Record<string, number>
    byFit: Record<string, number>
    shortlisted: number
    unranked: number
    urgent: { key: string; title: string; company: string; deadline: string; days: number }[]
  }
  applications: {
    total: number
    open: number
    byStatus: Record<string, number>
    interviewRate: number | null
    offers: number
  }
  activity: { date: string; jobs: number; applications: number }[]
}

function tally(values: (string | undefined)[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const value of values) {
    const key = (value ?? "unknown").toLowerCase().trim() || "unknown"
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

/** Whole days from today to an ISO date; negative once it is past. */
export function daysUntil(iso: string, today = new Date()): number {
  const target = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(target)) return Number.NaN
  const start = Date.parse(`${today.toISOString().slice(0, 10)}T00:00:00Z`)
  return Math.round((target - start) / 86_400_000)
}

function urgentDeadlines(jobs: Job[], today: Date) {
  return jobs
    .filter((job) => typeof job.deadline === "string" && job.status !== "expired")
    .map((job) => ({
      key: job.key,
      title: job.title ?? "(untitled)",
      company: job.company ?? "",
      deadline: job.deadline as string,
      days: daysUntil(job.deadline as string, today),
    }))
    .filter((d) => !Number.isNaN(d.days) && d.days >= 0 && d.days <= URGENT_DAYS)
    .sort((a, b) => a.days - b.days)
}

/** Jobs seen and applications sent per day, oldest first, for the trend strip. */
function activity(jobs: Job[], apps: Application[]) {
  const byDate = new Map<string, { jobs: number; applications: number }>()
  const bump = (date: string | undefined, field: "jobs" | "applications") => {
    const day = (date ?? "").slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return
    const entry = byDate.get(day) ?? { jobs: 0, applications: 0 }
    entry[field]++
    byDate.set(day, entry)
  }
  for (const job of jobs) bump(job.first_seen, "jobs")
  for (const app of apps) bump(app.date, "applications")
  return [...byDate.entries()]
    .map(([date, counts]) => ({ date, ...counts }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-30)
}

export async function buildSummary(ws: Workspace, today = new Date()): Promise<Summary> {
  const [jobs, apps] = await Promise.all([listJobs(ws), listApplications(ws)])
  const byAppStatus = tally(apps.map((a) => a.status))
  const applied = apps.length
  // "Reached a human": anything past a plain applied/no-response state.
  const interviewed = apps.filter((a) => {
    const status = (a.status ?? "").toLowerCase()
    return ["in_progress", "interview_only", "hired", "offer_declined"].includes(status)
  }).length

  return {
    jobs: {
      total: jobs.length,
      byStatus: tally(jobs.map((j) => j.status)),
      byFit: tally(jobs.map((j) => j.fit)),
      shortlisted: jobs.filter((j) => (j.rank_score ?? 0) >= SHORTLIST_SCORE).length,
      unranked: jobs.filter((j) => j.rank_score === undefined && j.status !== "expired").length,
      urgent: urgentDeadlines(jobs, today),
    },
    applications: {
      total: applied,
      open: apps.filter((a) => !(FINAL_STATUSES as readonly string[]).includes((a.status ?? "").toLowerCase()))
        .length,
      byStatus: byAppStatus,
      interviewRate: applied > 0 ? Math.round((interviewed / applied) * 100) : null,
      offers: (byAppStatus.hired ?? 0) + (byAppStatus.offer_declined ?? 0),
    },
    activity: activity(jobs, apps),
  }
}
