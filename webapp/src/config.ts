// Where the app reads from. Everything is resolved relative to the repo root so
// the server can be started from any directory, and every personal-data file is
// optional — a fresh clone has none of them (they are all gitignored), and the
// dashboard has to render anyway.

import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))

/** The workspace the dashboard reads: the repo root, or the demo fixtures. */
export interface Workspace {
  /** Root the data paths hang off. */
  root: string
  /** True when serving bundled sample data instead of the user's real files. */
  demo: boolean
}

/** Repo root: webapp/src/ -> webapp/ -> repo. */
export const REPO_ROOT = resolve(HERE, "..", "..")

/** Bundled fixtures so the UI is explorable before the first `/scrape`. */
export const DEMO_ROOT = resolve(HERE, "..", "sample-data")

/**
 * Demo mode is opt-in via `--demo` or JOBSEARCH_DEMO=1. It swaps the data root
 * only; nothing outside sample-data/ is read, and writes stay inside it too.
 *
 * JOBSEARCH_ROOT points the dashboard at a workspace elsewhere on disk. A
 * deployed container needs it: the repo is baked into the image at build time,
 * while the personal files live on a mounted volume.
 */
export function resolveWorkspace(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): Workspace {
  const demo = argv.includes("--demo") || env.JOBSEARCH_DEMO === "1"
  if (demo) return { root: DEMO_ROOT, demo: true }
  const override = env.JOBSEARCH_ROOT?.trim()
  return { root: override ? resolve(override) : REPO_ROOT, demo: false }
}

/** Named data files, all optional at runtime. */
export function paths(ws: Workspace) {
  return {
    seenJobs: join(ws.root, "job_scraper", "seen_jobs.json"),
    tracker: join(ws.root, "job_search_tracker.csv"),
    profile: join(ws.root, "CLAUDE.md"),
    candidateProfile: join(
      ws.root,
      ".claude",
      "skills",
      "job-application-assistant",
      "01-candidate-profile.md",
    ),
    cvDir: join(ws.root, "cv"),
    coverLetterDir: join(ws.root, "cover_letters"),
    applicationsDir: join(ws.root, "documents", "applications"),
    upskillDir: join(ws.root, "upskill"),
    // The script ships with the code; its dataset is personal data and lives
    // with the rest of the workspace, so the two can be in different places.
    salaryScript: join(REPO_ROOT, "salary_lookup.py"),
    salaryData: join(ws.root, "salary_data.json"),
  }
}

/**
 * Bind address. Personal data (salary expectations, rejections, draft letters)
 * is served without authentication, so the default is loopback only —
 * overriding HOST exposes it to the network and is the user's explicit call.
 */
export function serverConfig(env: Record<string, string | undefined> = process.env) {
  const port = Number(env.PORT ?? 4317)
  const hostname = env.HOST ?? "127.0.0.1"
  return {
    port: Number.isFinite(port) && port > 0 ? port : 4317,
    hostname,
    /** Absolute base URL of the deployment - the OAuth redirect is built from it. */
    publicUrl: (env.PUBLIC_URL ?? `http://${hostname}:${port}`).replace(/\/+$/, ""),
  }
}

/** Loopback binds are the local, trusted case; anything else is exposed. */
export function isLoopback(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1"
}

export const PUBLIC_DIR = join(HERE, "..", "public")
