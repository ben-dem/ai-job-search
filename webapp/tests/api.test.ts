// API tests drive handleApi directly — no listening socket, no ports.

import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { handleApi } from "../src/api.ts"
import { DEMO_ROOT, type Workspace } from "../src/config.ts"

let ws: Workspace

beforeEach(async () => {
  ws = { root: await mkdtemp(join(tmpdir(), "jobsearch-api-")), demo: false }
  await mkdir(join(ws.root, "job_scraper"), { recursive: true })
  await writeFile(
    join(ws.root, "job_scraper", "seen_jobs.json"),
    JSON.stringify({ seen: { "job-1": { title: "Data Scientist", company: "Acme", status: "new" } } }),
  )
})

afterEach(async () => {
  await rm(ws.root, { recursive: true, force: true })
})

function req(path: string, init?: RequestInit) {
  return new Request(`http://localhost${path}`, init)
}

async function call(path: string, init?: RequestInit, workspace = ws) {
  const res = await handleApi(req(path, init), workspace)
  expect(res).not.toBeNull()
  return res!
}

describe("routing", () => {
  test("non-API paths fall through to the static handler", async () => {
    expect(await handleApi(req("/index.html"), ws)).toBeNull()
  })

  test("unknown API paths are 404 JSON", async () => {
    const res = await call("/api/nope")
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: "unknown endpoint" })
  })
})

describe("jobs", () => {
  test("lists jobs with their key", async () => {
    const { jobs } = (await (await call("/api/jobs")).json()) as { jobs: { key: string }[] }
    expect(jobs).toHaveLength(1)
    expect(jobs[0]!.key).toBe("job-1")
  })

  test("PATCH updates the status", async () => {
    const res = await call("/api/jobs/job-1", {
      method: "PATCH",
      body: JSON.stringify({ status: "skipped" }),
    })
    expect(res.status).toBe(200)
    const { jobs } = (await (await call("/api/jobs")).json()) as { jobs: { status: string }[] }
    expect(jobs[0]!.status).toBe("skipped")
  })

  test("PATCH without a status is a 400", async () => {
    const res = await call("/api/jobs/job-1", { method: "PATCH", body: JSON.stringify({}) })
    expect(res.status).toBe(400)
  })

  test("PATCH with an invalid status is a 400, not a 500", async () => {
    const res = await call("/api/jobs/job-1", {
      method: "PATCH",
      body: JSON.stringify({ status: "hired" }),
    })
    expect(res.status).toBe(400)
  })

  test("a URL key round-trips through percent-encoding", async () => {
    await writeFile(
      join(ws.root, "job_scraper", "seen_jobs.json"),
      JSON.stringify({ seen: { "https://example.com/jobs/1?a=b": { title: "X" } } }),
    )
    const res = await call(`/api/jobs/${encodeURIComponent("https://example.com/jobs/1?a=b")}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "ranked" }),
    })
    expect(res.status).toBe(200)
  })
})

describe("applications", () => {
  test("POST requires company and role", async () => {
    const res = await call("/api/applications", {
      method: "POST",
      body: JSON.stringify({ company: "Acme" }),
    })
    expect(res.status).toBe(400)
  })

  test("POST then PATCH round-trips through the CSV", async () => {
    const created = await call("/api/applications", {
      method: "POST",
      body: JSON.stringify({ company: "Acme", role: "Data Scientist", notes: "via portal, fast" }),
    })
    expect(created.status).toBe(201)
    const patched = await call("/api/applications/0", {
      method: "PATCH",
      body: JSON.stringify({ status: "in_progress" }),
    })
    expect(patched.status).toBe(200)
    const { applications } = (await (await call("/api/applications")).json()) as {
      applications: Record<string, string>[]
    }
    expect(applications[0]!.status).toBe("in_progress")
    expect(applications[0]!.notes).toBe("via portal, fast")
  })

  test("PATCH on a missing row is a 404", async () => {
    const res = await call("/api/applications/9", { method: "PATCH", body: JSON.stringify({}) })
    expect(res.status).toBe(404)
  })
})

describe("documents", () => {
  test("raw refuses a path outside the document roots", async () => {
    const res = await call("/api/documents/raw?path=" + encodeURIComponent("../../etc/passwd"))
    expect(res.status).toBe(404)
  })

  test("raw serves a document as sandboxed text", async () => {
    await mkdir(join(ws.root, "cv"), { recursive: true })
    await writeFile(join(ws.root, "cv", "main_acme.tex"), "\\section{Profile}")
    const res = await call("/api/documents/raw?path=cv/main_acme.tex")
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Security-Policy")).toBe("sandbox")
    expect(await res.text()).toContain("\\section{Profile}")
  })
})

describe("demo mode", () => {
  const demo: Workspace = { root: DEMO_ROOT, demo: true }

  test("serves the bundled sample data", async () => {
    const { jobs } = (await (await call("/api/jobs", undefined, demo)).json()) as { jobs: unknown[] }
    expect(jobs.length).toBeGreaterThan(5)
  })

  test("summary of the sample set has live deadlines whatever the date", async () => {
    const summary = (await (await call("/api/summary", undefined, demo)).json()) as {
      jobs: { urgent: unknown[] }
    }
    expect(summary.jobs.urgent.length).toBeGreaterThan(0)
  })

  test("writes are refused", async () => {
    const res = await call(
      "/api/applications",
      { method: "POST", body: JSON.stringify({ company: "A", role: "B" }) },
      demo,
    )
    expect(res.status).toBe(403)
  })
})

describe("salary", () => {
  test("requires a company", async () => {
    expect((await call("/api/salary")).status).toBe(400)
  })

  test("reports missing salary data as not configured rather than failing", async () => {
    const res = await call("/api/salary?company=Acme")
    const body = (await res.json()) as { configured: boolean; message?: string }
    expect(res.status).toBe(200)
    // The repo ships without salary_data.json (it is gitignored personal data).
    if (!body.configured) expect(body.message).toBeTruthy()
  })
})
