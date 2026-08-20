#!/usr/bin/env bun
// Local dashboard for the ai-job-search workspace.
//
//   bun run webapp/src/server.ts           # your workspace, loopback only
//   bun run webapp/src/server.ts --demo    # bundled sample data
//
// Zero runtime dependencies: Bun's built-in server, static files, and the
// repo's own data files. Deployed behind a domain it requires a sign-in — see
// auth.ts and webapp/deploy/.

import { extname, join, resolve, sep } from "node:path"
import { handleApi } from "./api.ts"
import { isConfigError, loadAuthConfig, LoginThrottle, type AuthConfig } from "./auth.ts"
import { currentSession, guard, handleAuthRoutes } from "./auth-routes.ts"
import { isLoopback, PUBLIC_DIR, resolveWorkspace, serverConfig } from "./config.ts"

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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

const PASSWORD_FORM = `<form method="post" action="/auth/login">
        <label class="field">
          <span>Password</span>
          <input type="password" name="password" autocomplete="current-password" autofocus required />
        </label>
        <button class="btn primary" type="submit">Sign in</button>
      </form>`

const GOOGLE_BUTTON = `<a class="btn google" href="/auth/google">Continue with Google</a>`

/** Render public/login.html with the configured sign-in methods filled in. */
async function renderLoginPage(params: {
  error?: string
  hasPassword: boolean
  hasGoogle: boolean
}): Promise<Response> {
  const template = await Bun.file(join(PUBLIC_ROOT, "login.html")).text()
  const html = template
    // The error text can come from a query parameter, so it is escaped, never
    // interpolated raw.
    .replace("<!--ERROR-->", params.error ? `<p class="login-error">${escapeHtml(params.error)}</p>` : "")
    .replace("<!--PASSWORD-->", params.hasPassword ? PASSWORD_FORM : "")
    .replace(
      "<!--GOOGLE-->",
      params.hasGoogle
        ? `${params.hasPassword ? '<div class="login-sep">or</div>' : ""}${GOOGLE_BUTTON}`
        : "",
    )
  return new Response(html, {
    status: params.error ? 401 : 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  })
}

const workspace = resolveWorkspace()
const { port, hostname, publicUrl } = serverConfig()

const auth = loadAuthConfig(process.env)
if (isConfigError(auth)) {
  console.error(`Configuration error: ${auth.error}`)
  process.exit(1)
}
const authConfig: AuthConfig = auth

// The safety interlock: a public bind with no way to sign in would publish
// rejections, salary lookups and draft letters to anyone who finds the host.
if (!isLoopback(hostname) && !authConfig.enabled && !workspace.demo) {
  console.error(
    `Refusing to start: bound to ${hostname} with no authentication and real workspace data.\n` +
      "Set AUTH_PASSWORD_HASH (bun run webapp/src/hash-password.ts) or GOOGLE_CLIENT_ID/SECRET\n" +
      "with AUTH_ALLOWED_EMAILS, or run with --demo to serve the sample data instead.",
  )
  process.exit(1)
}

const throttle = new LoginThrottle()
const authDeps = { cfg: authConfig, publicUrl, throttle, loginPage: renderLoginPage }

const server = Bun.serve({
  port,
  hostname,
  async fetch(req) {
    const url = new URL(req.url)

    // Unauthenticated on purpose: the container healthcheck runs before any
    // human has signed in, and it reveals nothing but liveness.
    if (url.pathname === "/healthz") {
      return Response.json({ ok: true, demo: workspace.demo, auth: authConfig.enabled })
    }

    // Who is signed in, for the sidebar's sign-out control. Lives here rather
    // than in api.ts because auth is a property of the deployment, not of the
    // workspace data the API serves.
    if (url.pathname === "/api/session") {
      const session = authConfig.enabled ? await currentSession(req, authConfig) : null
      return Response.json({ enabled: authConfig.enabled, user: session?.sub ?? null })
    }

    const authResponse = await handleAuthRoutes(req, authDeps, this.requestIP(req)?.address)
    if (authResponse) return authResponse

    const denied = await guard(req, authConfig)
    if (denied) return denied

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
const methods = [authConfig.passwordHash && "password", authConfig.google && "Google"].filter(Boolean)
console.log(`Auth: ${authConfig.enabled ? methods.join(" + ") : "none (local use or demo only)"}`)
if (!isLoopback(hostname) && !authConfig.enabled) {
  console.log(`Warning: bound to ${hostname} with no authentication (demo data).`)
}
