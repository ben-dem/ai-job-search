// Data-layer tests against a throwaway workspace, so nothing here touches the
// user's real files.

import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Workspace } from "../src/config.ts"
import { listJobs, updateJobStatus } from "../src/data/jobs.ts"
import { addApplication, listApplications, updateApplication } from "../src/data/tracker.ts"
import { listDocuments, resolveDocument } from "../src/data/documents.ts"
import { listReports, readReport } from "../src/data/upskill.ts"
import { readProfile } from "../src/data/profile.ts"
import { buildSummary, daysUntil } from "../src/data/summary.ts"

let ws: Workspace

beforeEach(async () => {
  ws = { root: await mkdtemp(join(tmpdir(), "jobsearch-test-")), demo: false }
})

afterEach(async () => {
  await rm(ws.root, { recursive: true, force: true })
})

async function seedJobs(seen: Record<string, unknown>) {
  await mkdir(join(ws.root, "job_scraper"), { recursive: true })
  await writeFile(join(ws.root, "job_scraper", "seen_jobs.json"), JSON.stringify({ seen }))
}

describe("jobs", () => {
  test("an empty workspace lists nothing instead of failing", async () => {
    expect(await listJobs(ws)).toEqual([])
  })

  test("sorts by first_seen, then rank score", async () => {
    await seedJobs({
      old: { title: "Old", first_seen: "2026-08-01", rank_score: 90 },
      newLow: { title: "New low", first_seen: "2026-08-10", rank_score: 40 },
      newHigh: { title: "New high", first_seen: "2026-08-10", rank_score: 80 },
    })
    expect((await listJobs(ws)).map((j) => j.key)).toEqual(["newHigh", "newLow", "old"])
  })

  test("status updates preserve unknown fields the commands own", async () => {
    await seedJobs({ a: { title: "A", rank_score: 71, custom_field: "keep me" } })
    await updateJobStatus(ws, "a", "skipped")
    const [job] = await listJobs(ws)
    expect(job!.status).toBe("skipped")
    expect(job!.rank_score).toBe(71)
    expect(job!.custom_field).toBe("keep me")
  })

  test("rejects a status outside the scraper's schema", async () => {
    await seedJobs({ a: { title: "A" } })
    expect(updateJobStatus(ws, "a", "applied")).rejects.toThrow(/unknown status/)
  })

  test("returns null for an unknown key", async () => {
    await seedJobs({ a: { title: "A" } })
    expect(await updateJobStatus(ws, "missing", "new")).toBeNull()
  })
})

describe("tracker", () => {
  test("creates the file with the canonical header on first write", async () => {
    await addApplication(ws, { company: "Acme", role: "Data Scientist" })
    const csv = await readFile(join(ws.root, "job_search_tracker.csv"), "utf-8")
    expect(csv.split("\n")[0]).toBe(
      "date,company,sector,role,role_type,channel,status,contact_person,fit_rating,notes,cv_file,cover_letter_file,source",
    )
    const [app] = await listApplications(ws)
    expect(app!.company).toBe("Acme")
    expect(app!.status).toBe("applied")
    expect(app!.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  test("keeps a hand-added column and its values", async () => {
    await writeFile(
      join(ws.root, "job_search_tracker.csv"),
      "date,company,role,status,my_column\n2026-08-01,Acme,DS,applied,mine\n",
    )
    await addApplication(ws, { company: "Beta", role: "MLE" })
    const csv = await readFile(join(ws.root, "job_search_tracker.csv"), "utf-8")
    expect(csv.split("\n")[0]).toBe("date,company,role,status,my_column")
    expect(csv).toContain("mine")
  })

  test("patches one row and ignores unknown columns", async () => {
    await addApplication(ws, { company: "Acme", role: "DS", notes: "first" })
    const updated = await updateApplication(ws, "0", { status: "rejected", bogus: "x" })
    expect(updated!.status).toBe("rejected")
    expect(updated!.notes).toBe("first")
    const csv = await readFile(join(ws.root, "job_search_tracker.csv"), "utf-8")
    expect(csv).not.toContain("bogus")
  })

  test("a row with a comma in the notes survives a round-trip", async () => {
    await addApplication(ws, { company: "Acme", role: "DS", notes: "phone screen, then case" })
    await updateApplication(ws, "0", { status: "in_progress" })
    const [app] = await listApplications(ws)
    expect(app!.notes).toBe("phone screen, then case")
  })

  test("returns null for a row index that no longer exists", async () => {
    expect(await updateApplication(ws, "7", { status: "hired" })).toBeNull()
  })
})

describe("documents", () => {
  beforeEach(async () => {
    await mkdir(join(ws.root, "cv"), { recursive: true })
    await mkdir(join(ws.root, "documents", "applications", "acme_ds"), { recursive: true })
    await writeFile(join(ws.root, "cv", "main_acme.tex"), "\\documentclass{moderncv}")
    await writeFile(join(ws.root, "documents", "applications", "acme_ds", "outcome.md"), "# Outcome")
    await writeFile(join(ws.root, "secret.txt"), "not part of the workspace views")
  })

  test("ignores a stray file next to the application folders", async () => {
    // documents/applications/ ships a .gitkeep; readdir'ing it would be ENOTDIR.
    await writeFile(join(ws.root, "documents", "applications", ".gitkeep"), "")
    const docs = await listDocuments(ws)
    expect(docs.map((d) => d.name)).toContain("outcome.md")
  })

  test("lists documents with their kind and archive group", async () => {
    const docs = await listDocuments(ws)
    expect(docs.map((d) => d.name).sort()).toEqual(["main_acme.tex", "outcome.md"])
    expect(docs.find((d) => d.name === "outcome.md")!.group).toBe("acme_ds")
    expect(docs.find((d) => d.name === "main_acme.tex")!.kind).toBe("cv")
  })

  test("resolves a path inside an allowed root", async () => {
    expect(await resolveDocument(ws, "cv/main_acme.tex")).not.toBeNull()
  })

  test("refuses traversal out of the allowed roots", async () => {
    expect(await resolveDocument(ws, "../../etc/passwd")).toBeNull()
    expect(await resolveDocument(ws, "cv/../../etc/passwd")).toBeNull()
    expect(await resolveDocument(ws, "/etc/passwd")).toBeNull()
  })

  test("refuses files outside the document roots even inside the workspace", async () => {
    expect(await resolveDocument(ws, "secret.txt")).toBeNull()
  })
})

describe("upskill", () => {
  test("lists reports newest first and titles them from the heading", async () => {
    await mkdir(join(ws.root, "upskill"), { recursive: true })
    await writeFile(join(ws.root, "upskill", "a.md"), "# Report A\n")
    await writeFile(join(ws.root, "upskill", "notes.txt"), "ignored")
    const reports = await listReports(ws)
    expect(reports).toHaveLength(1)
    expect(reports[0]!.title).toBe("Report A")
  })

  test("refuses a traversal filename", async () => {
    expect(await readReport(ws, "../../CLAUDE.md")).toBeNull()
  })
})

describe("profile", () => {
  test("parses identity and flags template placeholders", async () => {
    await writeFile(
      join(ws.root, "CLAUDE.md"),
      "## Candidate Profile\n\n### Identity\n- **Name:** [YOUR_NAME]\n- **LinkedIn headline:** \"Builder\"\n\n### Education\n- MSc\n",
    )
    const profile = await readProfile(ws)
    expect(profile!.placeholder).toBe(true)
    expect(profile!.headline).toBe("Builder")
    expect(profile!.sections.map((s) => s.heading)).toEqual(["Identity", "Education"])
  })

  test("returns null when CLAUDE.md is absent", async () => {
    expect(await readProfile(ws)).toBeNull()
  })
})

describe("summary", () => {
  test("counts the pipeline and surfaces deadlines inside the window", async () => {
    const today = new Date("2026-08-20T12:00:00Z")
    await seedJobs({
      a: { title: "A", status: "ranked", fit: "high", rank_score: 80, deadline: "2026-08-23" },
      b: { title: "B", status: "new", fit: "medium" },
      c: { title: "C", status: "expired", fit: "low", deadline: "2026-08-22" },
      d: { title: "D", status: "ranked", fit: "low", rank_score: 30, deadline: "2026-09-30" },
    })
    await writeFile(
      join(ws.root, "job_search_tracker.csv"),
      "date,company,role,status\n2026-08-01,Acme,DS,applied\n2026-08-02,Beta,MLE,rejected\n2026-08-03,Gamma,DS,in_progress\n",
    )
    const summary = await buildSummary(ws, today)
    expect(summary.jobs.total).toBe(4)
    expect(summary.jobs.shortlisted).toBe(1)
    expect(summary.jobs.unranked).toBe(1)
    // Only A: C is expired and D is beyond the 7-day window.
    expect(summary.jobs.urgent.map((u) => u.title)).toEqual(["A"])
    expect(summary.applications.total).toBe(3)
    expect(summary.applications.open).toBe(2)
    expect(summary.applications.interviewRate).toBe(33)
  })

  test("daysUntil counts whole days from today", () => {
    const today = new Date("2026-08-20T23:30:00Z")
    expect(daysUntil("2026-08-20", today)).toBe(0)
    expect(daysUntil("2026-08-27", today)).toBe(7)
    expect(daysUntil("2026-08-19", today)).toBe(-1)
  })
})
