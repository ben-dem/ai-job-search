#!/usr/bin/env bun
// Local dashboard for the ai-job-search workspace.
//
//   bun run webapp/src/server.ts           # your real data
//   bun run webapp/src/server.ts --demo    # bundled sample data
//
// Zero runtime dependencies: Bun's built-in server, static files, and the
// repo's own data files. Loopback-only by default — see config.ts.

import { extname, join, resolve, sep } from "node:path"
import { handleApi } from "./api.ts"
import { PUBLIC_DIR, resolveWorkspace, serverConfig } from "./config.ts"

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
}

const PUBLIC_ROOT = resolve(PUBLIC_DIR)

/** Serve a file from public/, or null if the path escapes it or is missing. */
async function serveStatic(pathname: string): Promise<Response | null> {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "")
  const full = resolve(join(PUBLIC_ROOT, relative))
  if (full !== PUBLIC_ROOT && !full.startsWith(PUBLIC_ROOT + sep)) return null
  const file = Bun.file(full)
  if (!(await file.exists())) return null
  return new Response(file, {
    headers: {
      "Content-Type": STATIC_MIME[extname(full).toLowerCase()] ?? "application/octet-stream",
      "Cache-Control": "no-cache",
    },
  })
}

const workspace = resolveWorkspace()
const { port, hostname } = serverConfig()

const server = Bun.serve({
  port,
  hostname,
  async fetch(req) {
    const url = new URL(req.url)
    const api = await handleApi(req, workspace)
    if (api) return api
    const asset = await serveStatic(url.pathname)
    if (asset) return asset
    return new Response("Not found", { status: 404 })
  },
})

const label = workspace.demo ? "sample data (--demo)" : workspace.root
console.log(`Job search dashboard: http://${server.hostname}:${server.port}`)
console.log(`Reading: ${label}`)
if (hostname !== "127.0.0.1" && hostname !== "localhost") {
  console.log(
    `Warning: bound to ${hostname}. This dashboard has no authentication and serves personal data.`,
  )
}
