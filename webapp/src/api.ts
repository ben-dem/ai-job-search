// JSON API over the workspace files. One handler per route, all of them plain
// (Request, Workspace) -> Response so they can be tested without a live server.

import { listJobs, updateJobStatus, JOB_STATUSES } from "./data/jobs.ts"
import {
  addApplication,
  listApplications,
  updateApplication,
  TRACKER_COLUMNS,
  TRACKER_STATUSES,
} from "./data/tracker.ts"
import { listDocuments, mimeFor, readDocumentText, resolveDocument } from "./data/documents.ts"
import { listReports, readReport } from "./data/upskill.ts"
import { readProfile } from "./data/profile.ts"
import { lookupSalary } from "./data/salary.ts"
import { buildSummary } from "./data/summary.ts"
import type { Workspace } from "./config.ts"

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  })
}

function fail(message: string, status: number): Response {
  return json({ error: message }, status)
}

/** Parse a JSON body, tolerating an empty one. */
async function body(req: Request): Promise<Record<string, string>> {
  try {
    const parsed = (await req.json()) as unknown
    if (!parsed || typeof parsed !== "object") return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === null || value === undefined) continue
      out[key] = String(value)
    }
    return out
  } catch {
    return {}
  }
}

/**
 * Route an /api/* request. Returns null when the path is not an API route, so
 * the caller can fall through to static files.
 */
export async function handleApi(req: Request, ws: Workspace): Promise<Response | null> {
  const url = new URL(req.url)
  const path = url.pathname
  if (!path.startsWith("/api/")) return null
  const method = req.method.toUpperCase()

  // Demo mode is read-only: the sample files are checked into the repo, and
  // their dates are rebased on read, so writing back would both dirty the
  // working tree and bake the rebase in permanently.
  if (ws.demo && method !== "GET") {
    return fail("Demo mode is read-only. Restart without --demo to write to your workspace.", 403)
  }

  try {
    if (path === "/api/meta" && method === "GET") {
      return json({
        demo: ws.demo,
        jobStatuses: JOB_STATUSES,
        trackerStatuses: TRACKER_STATUSES,
        trackerColumns: TRACKER_COLUMNS,
      })
    }

    if (path === "/api/summary" && method === "GET") {
      return json(await buildSummary(ws))
    }

    if (path === "/api/jobs" && method === "GET") {
      return json({ jobs: await listJobs(ws) })
    }

    // /api/jobs/<key> — keys are URLs, so they arrive percent-encoded.
    const jobMatch = path.match(/^\/api\/jobs\/(.+)$/)
    if (jobMatch && method === "PATCH") {
      const key = decodeURIComponent(jobMatch[1]!)
      const values = await body(req)
      if (!values.status) return fail("status is required", 400)
      let job
      try {
        job = await updateJobStatus(ws, key, values.status)
      } catch (e) {
        return fail((e as Error).message, 400)
      }
      return job ? json({ job }) : fail("job not found", 404)
    }

    if (path === "/api/applications" && method === "GET") {
      return json({ applications: await listApplications(ws) })
    }
    if (path === "/api/applications" && method === "POST") {
      const values = await body(req)
      if (!values.company?.trim() || !values.role?.trim()) {
        return fail("company and role are required", 400)
      }
      return json({ application: await addApplication(ws, values) }, 201)
    }

    const appMatch = path.match(/^\/api\/applications\/([^/]+)$/)
    if (appMatch && method === "PATCH") {
      const updated = await updateApplication(ws, decodeURIComponent(appMatch[1]!), await body(req))
      return updated ? json({ application: updated }) : fail("application not found", 404)
    }

    if (path === "/api/documents" && method === "GET") {
      return json({ documents: await listDocuments(ws) })
    }

    if (path === "/api/documents/raw" && method === "GET") {
      const requested = url.searchParams.get("path") ?? ""
      const doc = await resolveDocument(ws, requested)
      if (!doc) return fail("document not found", 404)
      const headers = {
        "Content-Type": mimeFor(doc.ext),
        // Never let a served document run as a page in the dashboard's origin.
        "Content-Security-Policy": "sandbox",
        "X-Content-Type-Options": "nosniff",
      }
      if (doc.ext === ".pdf") {
        return new Response(Bun.file(doc.fullPath), { headers })
      }
      return new Response(await readDocumentText(doc), { headers })
    }

    if (path === "/api/upskill" && method === "GET") {
      return json({ reports: await listReports(ws) })
    }
    const reportMatch = path.match(/^\/api\/upskill\/(.+)$/)
    if (reportMatch && method === "GET") {
      const markdown = await readReport(ws, decodeURIComponent(reportMatch[1]!))
      return markdown === null ? fail("report not found", 404) : json({ markdown })
    }

    if (path === "/api/profile" && method === "GET") {
      const profile = await readProfile(ws)
      return profile ? json({ profile }) : fail("CLAUDE.md not found", 404)
    }

    if (path === "/api/salary" && method === "GET") {
      const company = url.searchParams.get("company")?.trim()
      if (!company) return fail("company is required", 400)
      const city = url.searchParams.get("city")?.trim() || undefined
      return json(await lookupSalary(ws, company, city))
    }

    return fail("unknown endpoint", 404)
  } catch (e) {
    // A malformed data file should show up in the UI as a readable message,
    // not as a blank page with a stack trace in the terminal.
    return fail((e as Error).message || "internal error", 500)
  }
}
