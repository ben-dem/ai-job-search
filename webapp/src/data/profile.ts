// The candidate profile the whole workspace is built around. CLAUDE.md is the
// canonical copy; 01-candidate-profile.md holds the long form. The dashboard
// shows it read-only — editing a profile is /setup's and /expand's job, and a
// half-filled web form is exactly how a profile drifts out of sync.

import { readFile } from "node:fs/promises"
import { paths, type Workspace } from "../config.ts"

export interface ProfileSection {
  heading: string
  body: string
}

export interface Profile {
  /** True while CLAUDE.md still holds the template's [PLACEHOLDER] values. */
  placeholder: boolean
  name: string
  headline: string
  sections: ProfileSection[]
}

/** Split markdown into its `### ` subsections under a given `## ` heading. */
function extractSections(markdown: string, parentHeading: string): ProfileSection[] {
  const lines = markdown.split("\n")
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${parentHeading}`.toLowerCase())
  if (start === -1) return []
  const sections: ProfileSection[] = []
  let current: ProfileSection | null = null
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break
    if (line.startsWith("### ")) {
      if (current) sections.push(current)
      current = { heading: line.slice(4).trim(), body: "" }
    } else if (current) {
      current.body += line + "\n"
    }
  }
  if (current) sections.push(current)
  return sections.map((s) => ({ ...s, body: s.body.trim() }))
}

function firstValue(markdown: string, label: string): string {
  const match = markdown.match(new RegExp(`\\*\\*${label}:\\*\\*\\s*(.+)`, "i"))
  return match ? match[1]!.trim().replace(/^"|"$/g, "") : ""
}

export async function readProfile(ws: Workspace): Promise<Profile | null> {
  let markdown: string
  try {
    markdown = await readFile(paths(ws).profile, "utf-8")
  } catch {
    return null
  }
  const name = firstValue(markdown, "Name")
  return {
    placeholder: /\[YOUR_NAME\]|\[YOUR_CITY\]/.test(markdown),
    name: name || "Candidate",
    headline: firstValue(markdown, "LinkedIn headline"),
    sections: extractSections(markdown, "Candidate Profile"),
  }
}
