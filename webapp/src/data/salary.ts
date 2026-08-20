// Thin wrapper over salary_lookup.py so the dashboard can answer "what does
// this company pay?" next to the posting instead of in a second terminal.
//
// The tool is bring-your-own-data: without salary_data.json it exits 1 with a
// setup message, which is the common case for a fresh clone and is reported as
// "not configured", not as a failure. Same for a container image without a
// Python interpreter — the feature degrades, the dashboard does not.

import { existsSync } from "node:fs"
import { paths, type Workspace } from "../config.ts"

export interface SalaryResult {
  configured: boolean
  results: unknown[]
  message?: string
}

/** Exit code the script uses for "no data file" and "no match" alike. */
const NOT_FOUND = 1

export async function lookupSalary(
  ws: Workspace,
  company: string,
  city?: string,
): Promise<SalaryResult> {
  const { salaryScript, salaryData } = paths(ws)
  if (!existsSync(salaryScript)) {
    return { configured: false, results: [], message: "salary_lookup.py not found" }
  }
  if (!existsSync(salaryData)) {
    return {
      configured: false,
      results: [],
      message:
        "No salary_data.json in the workspace. See tools/README_SALARY_TOOL.md to add your own dataset.",
    }
  }

  // Arguments are passed as an argv array — never interpolated into a shell —
  // so a company name with quotes or semicolons is just a string.
  const args = [salaryScript, company, "--json"]
  if (city) args.push("--city", city)

  let proc
  try {
    proc = Bun.spawn(["python3", ...args], {
      // SALARY_DATA_FILE lets the dataset live away from the script, which is
      // what a container does: code in the image, personal data on a volume.
      env: { ...process.env, SALARY_DATA_FILE: salaryData },
      stdout: "pipe",
      stderr: "pipe",
    })
  } catch {
    return { configured: false, results: [], message: "python3 is not available on this host" }
  }

  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  if (code === NOT_FOUND) {
    return {
      configured: true,
      results: [],
      message: (stdout.trim() || stderr.trim() || "No match").split("\n")[0],
    }
  }
  if (code !== 0) {
    return { configured: true, results: [], message: stderr.trim() || `exit ${code}` }
  }
  try {
    return { configured: true, results: JSON.parse(stdout) as unknown[] }
  } catch {
    return { configured: true, results: [], message: "could not parse salary tool output" }
  }
}
