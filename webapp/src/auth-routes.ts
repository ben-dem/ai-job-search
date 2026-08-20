// The HTTP surface of authentication: the login page, the two sign-in flows,
// logout, and the guard every other route passes through.
//
// Kept apart from server.ts so it can be exercised without a listening socket,
// the same way api.ts is.

import {
  clearedSessionCookie,
  clientId,
  googleAuthStart,
  googleCallback,
  LoginThrottle,
  parseCookies,
  SESSION_COOKIE,
  sessionCookie,
  signSession,
  STATE_COOKIE,
  verifySession,
  type AuthConfig,
} from "./auth.ts"

/** Paths reachable without a session. Everything else needs one. */
const PUBLIC_PATHS = new Set(["/login", "/healthz", "/styles.css", "/login.js"])
const AUTH_PREFIX = "/auth/"

export interface AuthDeps {
  cfg: AuthConfig
  publicUrl: string
  throttle: LoginThrottle
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch
  /** Renders the login page; server.ts passes the file-backed one. */
  loginPage: (params: { error?: string; hasPassword: boolean; hasGoogle: boolean }) => Promise<Response>
}

function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { Location: location, ...headers } })
}

/** The session on this request, or null. */
export async function currentSession(req: Request, cfg: AuthConfig) {
  const token = parseCookies(req.headers.get("cookie"))[SESSION_COOKIE]
  return verifySession(cfg, token)
}

/**
 * Guard: null when the request may proceed, otherwise the response to send.
 * API routes get a 401 (the front-end turns that into a redirect); page loads
 * get a redirect to /login so a bookmarked URL lands somewhere useful.
 */
export async function guard(req: Request, cfg: AuthConfig): Promise<Response | null> {
  if (!cfg.enabled) return null
  const path = new URL(req.url).pathname
  if (PUBLIC_PATHS.has(path) || path.startsWith(AUTH_PREFIX)) return null
  if (await currentSession(req, cfg)) return null
  if (path.startsWith("/api/")) {
    return new Response(JSON.stringify({ error: "authentication required" }), {
      status: 401,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    })
  }
  return redirect("/login")
}

/**
 * Handle /login and /auth/*. Returns null when the path is not ours.
 */
export async function handleAuthRoutes(
  req: Request,
  deps: AuthDeps,
  socketAddress?: string,
): Promise<Response | null> {
  const { cfg } = deps
  const url = new URL(req.url)
  const path = url.pathname
  const method = req.method.toUpperCase()

  if (!cfg.enabled) {
    // With no auth configured these routes do not exist; /login would otherwise
    // offer a form that cannot authenticate anything.
    return path === "/login" || path.startsWith(AUTH_PREFIX) ? redirect("/") : null
  }

  const hasPassword = Boolean(cfg.passwordHash)
  const hasGoogle = Boolean(cfg.google)

  if (path === "/login" && method === "GET") {
    if (await currentSession(req, cfg)) return redirect("/")
    return deps.loginPage({ error: url.searchParams.get("error") ?? undefined, hasPassword, hasGoogle })
  }

  if (path === "/auth/login" && method === "POST") {
    if (!hasPassword) return redirect("/login?error=Password%20sign-in%20is%20not%20enabled")
    const client = clientId(req, cfg, socketAddress)
    if (deps.throttle.blocked(client)) {
      return deps.loginPage({
        error: "Too many attempts. Try again in a few minutes.",
        hasPassword,
        hasGoogle,
      })
    }
    const form = await req.formData().catch(() => null)
    const password = String(form?.get("password") ?? "")
    // Argon2 verification is deliberately slow, which is what makes guessing
    // expensive; the throttle above caps how often it can be paid for.
    const ok = password ? await Bun.password.verify(password, cfg.passwordHash!).catch(() => false) : false
    if (!ok) {
      deps.throttle.fail(client)
      return deps.loginPage({ error: "Wrong password.", hasPassword, hasGoogle })
    }
    deps.throttle.succeed(client)
    return redirect("/", { "Set-Cookie": sessionCookie(cfg, await signSession(cfg, "password")) })
  }

  if (path === "/auth/logout" && (method === "POST" || method === "GET")) {
    return redirect("/login", { "Set-Cookie": clearedSessionCookie(cfg) })
  }

  if (path === "/auth/google" && method === "GET") {
    if (!hasGoogle) return redirect("/login?error=Google%20sign-in%20is%20not%20enabled")
    const { url: authUrl, setCookie } = googleAuthStart(cfg, deps.publicUrl)
    return redirect(authUrl, { "Set-Cookie": setCookie })
  }

  if (path === "/auth/google/callback" && method === "GET") {
    if (!hasGoogle) return redirect("/login")
    const cookies = parseCookies(req.headers.get("cookie"))
    const state = url.searchParams.get("state")
    // The state cookie is the CSRF check: a callback the browser did not start
    // carries no matching cookie.
    if (!state || !cookies[STATE_COOKIE] || state !== cookies[STATE_COOKIE]) {
      return redirect("/login?error=Sign-in%20expired,%20please%20try%20again")
    }
    const code = url.searchParams.get("code")
    if (!code) return redirect("/login?error=Google%20returned%20no%20code")
    const result = await googleCallback(cfg, deps.publicUrl, code, deps.fetchImpl)
    if (!result.email) {
      return redirect(`/login?error=${encodeURIComponent(result.error ?? "Sign-in failed")}`)
    }
    return redirect("/", {
      "Set-Cookie": sessionCookie(cfg, await signSession(cfg, result.email)),
    })
  }

  return null
}

export { PUBLIC_PATHS }
