// /upskill writes one markdown report per run into upskill/. The dashboard
// lists them newest-first and serves the raw markdown for client-side rendering.

import { readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { paths, type Workspace } from "../config.ts"

export interface Report {
  name: string
  title: string
  modified: string
}

/** First markdown heading, falling back to the filename. */
function titleOf(markdown: string, fallback: string): string {
  const heading = markdown.split("\n").find((line) => line.startsWith("# "))
  return heading ? heading.slice(2).trim() : fallback
}

export async function listReports(ws: Workspace): Promise<Report[]> {
  const dir = paths(ws).upskillDir
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return []
    throw e
  }
  const reports: Report[] = []
  for (const name of names.filter((n) => n.toLowerCase().endsWith(".md"))) {
    const full = join(dir, name)
    const [info, text] = await Promise.all([stat(full), readFile(full, "utf-8")])
    reports.push({
      name,
      title: titleOf(text, name.replace(/\.md$/i, "")),
      modified: info.mtime.toISOString(),
    })
  }
  reports.sort((a, b) => b.modified.localeCompare(a.modified))
  return reports
}

/** Raw markdown of one report. Rejects any name that is not a plain filename. */
export async function readReport(ws: Workspace, name: string): Promise<string | null> {
  if (!/^[\w.\- ]+\.md$/i.test(name) || name.includes("..")) return null
  try {
    return await readFile(join(paths(ws).upskillDir, name), "utf-8")
  } catch {
    return null
  }
}
