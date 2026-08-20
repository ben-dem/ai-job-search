// Lists the application artefacts on disk: tailored CVs, cover letters, their
// compiled PDFs, and the per-application archives /outcome maintains.
//
// File contents are served through readDocument(), which resolves every request
// against a fixed set of roots — a path outside them is refused, so a crafted
// `?path=` cannot walk out of the workspace into the rest of the filesystem.

import { readdir, readFile, stat } from "node:fs/promises"
import { extname, join, relative, resolve, sep } from "node:path"
import { paths, type Workspace } from "../config.ts"

export type DocumentKind = "cv" | "cover_letter" | "application" | "upskill"

export interface DocumentEntry {
  /** Workspace-relative path; the handle the raw endpoint takes. */
  path: string
  name: string
  kind: DocumentKind
  ext: string
  size: number
  modified: string
  /** For archive files: the <company>_<role> folder they belong to. */
  group?: string
}

const READABLE_EXTENSIONS = new Set([".tex", ".pdf", ".md", ".txt", ".cls", ".csv", ".json"])

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return []
    throw e
  }
}

/** Subdirectory names only — documents/applications/ also holds a .gitkeep. */
async function listSubdirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return []
    throw e
  }
}

async function describe(
  ws: Workspace,
  fullPath: string,
  kind: DocumentKind,
  group?: string,
): Promise<DocumentEntry | null> {
  let info
  try {
    info = await stat(fullPath)
  } catch {
    return null
  }
  if (!info.isFile()) return null
  const ext = extname(fullPath).toLowerCase()
  if (!READABLE_EXTENSIONS.has(ext)) return null
  return {
    path: relative(ws.root, fullPath).split(sep).join("/"),
    name: fullPath.split(sep).pop() ?? "",
    kind,
    ext,
    size: info.size,
    modified: info.mtime.toISOString(),
    ...(group ? { group } : {}),
  }
}

/** Every document the dashboard offers, newest first. */
export async function listDocuments(ws: Workspace): Promise<DocumentEntry[]> {
  const p = paths(ws)
  const found: DocumentEntry[] = []

  for (const [dir, kind] of [
    [p.cvDir, "cv"],
    [p.coverLetterDir, "cover_letter"],
    [p.upskillDir, "upskill"],
  ] as const) {
    for (const name of await listDir(dir)) {
      const entry = await describe(ws, join(dir, name), kind)
      if (entry) found.push(entry)
    }
  }

  // documents/applications/<company>_<role>/* — one level of nesting.
  for (const group of await listSubdirs(p.applicationsDir)) {
    const groupDir = join(p.applicationsDir, group)
    for (const name of await listDir(groupDir)) {
      const entry = await describe(ws, join(groupDir, name), "application", group)
      if (entry) found.push(entry)
    }
  }

  found.sort((a, b) => b.modified.localeCompare(a.modified))
  return found
}

/** Roots a raw document request may resolve inside. */
function allowedRoots(ws: Workspace): string[] {
  const p = paths(ws)
  return [p.cvDir, p.coverLetterDir, p.upskillDir, p.applicationsDir].map((d) => resolve(d))
}

export interface RawDocument {
  fullPath: string
  ext: string
}

/**
 * Resolve a workspace-relative path to a real file, or null if it escapes the
 * allowed roots, has an extension we do not serve, or does not exist.
 */
export async function resolveDocument(
  ws: Workspace,
  requested: string,
): Promise<RawDocument | null> {
  const fullPath = resolve(ws.root, requested)
  const inRoot = allowedRoots(ws).some(
    (root) => fullPath === root || fullPath.startsWith(root + sep),
  )
  if (!inRoot) return null
  const ext = extname(fullPath).toLowerCase()
  if (!READABLE_EXTENSIONS.has(ext)) return null
  try {
    const info = await stat(fullPath)
    if (!info.isFile()) return null
  } catch {
    return null
  }
  return { fullPath, ext }
}

/** Text contents of a resolved document (callers handle PDFs as binary). */
export async function readDocumentText(doc: RawDocument): Promise<string> {
  return readFile(doc.fullPath, "utf-8")
}

const MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".md": "text/markdown; charset=utf-8",
  ".tex": "text/plain; charset=utf-8",
  ".cls": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json",
}

export function mimeFor(ext: string): string {
  return MIME[ext] ?? "application/octet-stream"
}
