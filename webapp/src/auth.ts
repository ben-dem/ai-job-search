// Authentication for deployed instances.
//
// The dashboard is loopback-only and unauthenticated by default, which is the
// right shape for a laptop. Behind a public domain it is not: every view here
// is personal data. This module adds two ways in — a password, and Google
// sign-in restricted to an email allowlist — and server.ts refuses to start on
// a non-loopback bind unless one of them is configured.
//
// Sessions are a signed cookie, not server state: HMAC-SHA256 over a small
// payload, so a restart does not log anyone out and there is nothing to
// replicate. No dependencies — Bun's WebCrypto and Argon2 password hashing.

import { timingSafeEqual } from "node:crypto"

export interface GoogleConfig {
  clientId: string
  clientSecret: string
  /** Lowercased emails allowed to sign in. Empty means nobody. */
  allowedEmails: string[]
}

export interface AuthConfig {
  /** False when neither method is configured — the local, open mode. */
  enabled: boolean
  passwordHash?: string
  google?: GoogleConfig
  secret: string
  sessionTtlSeconds: number
  secureCookies: boolean
  /** Read the client IP from X-Forwarded-For (set behind Traefik/nginx). */
  trustProxy: boolean
}

export const SESSION_COOKIE = "jobsearch_session"
const STATE_COOKIE = "jobsearch_oauth_state"
const DEFAULT_TTL = 60 * 60 * 24 * 14 // 14 days

/** Minimum AUTH_SECRET length. Shorter keys are rejected, not stretched. */
export const MIN_SECRET_LENGTH = 32

export interface AuthConfigError {
  error: string
}

/**
 * Build the auth config from the environment. Returns an error object rather
 * than throwing so the server can print one clear line and exit.
 */
export function loadAuthConfig(env: Record<string, string | undefined>): AuthConfig | AuthConfigError {
  const passwordHash = env.AUTH_PASSWORD_HASH?.trim() || undefined
  const clientId = env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim()
  const allowedEmails = (env.AUTH_ALLOWED_EMAILS ?? "")
    .split(/[,\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)

  let google: GoogleConfig | undefined
  if (clientId || clientSecret) {
    if (!clientId || !clientSecret) {
      return { error: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set." }
    }
    if (allowedEmails.length === 0) {
      // Without an allowlist, "sign in with Google" means every Google account
      // on earth — the most dangerous possible default.
      return {
        error:
          "AUTH_ALLOWED_EMAILS is required with Google sign-in: without it any Google account could sign in.",
      }
    }
    google = { clientId, clientSecret, allowedEmails }
  }

  const enabled = Boolean(passwordHash || google)
  const secret = env.AUTH_SECRET?.trim() ?? ""
  if (enabled && secret.length < MIN_SECRET_LENGTH) {
    return {
      error: `AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters (generate one with: openssl rand -base64 48).`,
    }
  }

  const ttl = Number(env.AUTH_SESSION_TTL ?? DEFAULT_TTL)
  return {
    enabled,
    passwordHash,
    google,
    secret,
    sessionTtlSeconds: Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_TTL,
    // Secure cookies unless explicitly disabled — the only reason to turn them
    // off is testing the deployed build over plain HTTP on localhost.
    secureCookies: env.AUTH_COOKIE_SECURE !== "0",
    trustProxy: env.TRUST_PROXY === "1",
  }
}

export function isConfigError(value: AuthConfig | AuthConfigError): value is AuthConfigError {
  return "error" in value
}

/* ------------------------------------------------------------- signatures */

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url")
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message))
  return base64url(new Uint8Array(signature))
}

/** Constant-time string compare that tolerates length mismatch. */
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export interface Session {
  /** Who signed in: an email for Google, "password" for the shared secret. */
  sub: string
  /** Expiry, seconds since the epoch. */
  exp: number
}

export async function signSession(cfg: AuthConfig, sub: string, now = Date.now()): Promise<string> {
  const session: Session = { sub, exp: Math.floor(now / 1000) + cfg.sessionTtlSeconds }
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url")
  return `${payload}.${await hmac(cfg.secret, payload)}`
}

/** Verify a cookie value. Returns null for a bad signature or an expired session. */
export async function verifySession(
  cfg: AuthConfig,
  token: string | undefined,
  now = Date.now(),
): Promise<Session | null> {
  if (!token) return null
  const [payload, signature] = token.split(".")
  if (!payload || !signature) return null
  if (!safeEqual(signature, await hmac(cfg.secret, payload))) return null
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8")) as Session
    if (typeof session.exp !== "number" || session.exp * 1000 < now) return null
    return session
  } catch {
    return null
  }
}

/* ----------------------------------------------------------------- cookies */

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=")
    if (index === -1) continue
    const name = part.slice(0, index).trim()
    if (name) out[name] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return out
}

function cookie(name: string, value: string, cfg: AuthConfig, maxAge: number): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    // Lax keeps the cookie off cross-site POST/PATCH, which is what stands in
    // for CSRF tokens here: a form on another origin cannot reach the API.
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ]
  if (cfg.secureCookies) parts.push("Secure")
  return parts.join("; ")
}

export function sessionCookie(cfg: AuthConfig, token: string): string {
  return cookie(SESSION_COOKIE, token, cfg, cfg.sessionTtlSeconds)
}

export function clearedSessionCookie(cfg: AuthConfig): string {
  return cookie(SESSION_COOKIE, "", cfg, 0)
}

/* ------------------------------------------------------------ rate limits */

interface Attempts {
  count: number
  first: number
}

const WINDOW_MS = 15 * 60 * 1000
const MAX_ATTEMPTS = 8

/**
 * Failed sign-ins per client, in memory. A restart clears it, which is fine:
 * this exists to make online password guessing slow, and Argon2 already makes
 * each attempt expensive.
 */
export class LoginThrottle {
  private readonly attempts = new Map<string, Attempts>()

  /** True when the client has spent its attempts for the current window. */
  blocked(client: string, now = Date.now()): boolean {
    const entry = this.attempts.get(client)
    if (!entry) return false
    if (now - entry.first > WINDOW_MS) {
      this.attempts.delete(client)
      return false
    }
    return entry.count >= MAX_ATTEMPTS
  }

  fail(client: string, now = Date.now()): void {
    const entry = this.attempts.get(client)
    if (!entry || now - entry.first > WINDOW_MS) {
      this.attempts.set(client, { count: 1, first: now })
      return
    }
    entry.count++
  }

  succeed(client: string): void {
    this.attempts.delete(client)
  }
}

/** Client identity for throttling: the proxy's forwarded IP when trusted. */
export function clientId(req: Request, cfg: AuthConfig, socketAddress?: string): string {
  if (cfg.trustProxy) {
    const forwarded = req.headers.get("x-forwarded-for")
    if (forwarded) return forwarded.split(",")[0]!.trim()
  }
  return socketAddress ?? "unknown"
}

/* ------------------------------------------------------------ google oauth */

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"

export function googleRedirectUri(publicUrl: string): string {
  return `${publicUrl.replace(/\/+$/, "")}/auth/google/callback`
}

/** Step 1: the URL to send the browser to, plus the state cookie to set. */
export function googleAuthStart(
  cfg: AuthConfig,
  publicUrl: string,
): { url: string; setCookie: string } {
  const google = cfg.google!
  const state = base64url(crypto.getRandomValues(new Uint8Array(24)))
  const params = new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: googleRedirectUri(publicUrl),
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  })
  return {
    url: `${GOOGLE_AUTH_URL}?${params}`,
    // Short-lived and not HttpOnly-sensitive, but same flags for consistency.
    setCookie: cookie(STATE_COOKIE, state, cfg, 600),
  }
}

/** The `email` claim of an id_token, or null if the token is unusable. */
export function emailFromIdToken(idToken: string): { email: string; verified: boolean } | null {
  const payload = idToken.split(".")[1]
  if (!payload) return null
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8")) as {
      email?: string
      email_verified?: boolean | string
    }
    if (!claims.email) return null
    return {
      email: claims.email.toLowerCase(),
      verified: claims.email_verified === true || claims.email_verified === "true",
    }
  } catch {
    return null
  }
}

export interface GoogleCallbackResult {
  email?: string
  error?: string
}

/**
 * Step 2: exchange the code and check the email against the allowlist.
 *
 * The id_token's signature is not checked, and does not need to be: it comes
 * straight from Google's token endpoint over TLS, authenticated with the
 * client secret — not from the browser. (Google documents exactly this.)
 */
export async function googleCallback(
  cfg: AuthConfig,
  publicUrl: string,
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleCallbackResult> {
  const google = cfg.google!
  let response: Response
  try {
    response = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: google.clientId,
        client_secret: google.clientSecret,
        redirect_uri: googleRedirectUri(publicUrl),
        grant_type: "authorization_code",
      }),
    })
  } catch (e) {
    return { error: `could not reach Google (${e instanceof Error ? e.message : String(e)})` }
  }
  if (!response.ok) return { error: `Google rejected the sign-in (${response.status})` }

  const body = (await response.json().catch(() => null)) as { id_token?: string } | null
  const claims = body?.id_token ? emailFromIdToken(body.id_token) : null
  if (!claims) return { error: "Google returned no usable identity" }
  if (!claims.verified) return { error: "that Google account has no verified email" }
  if (!google.allowedEmails.includes(claims.email)) {
    return { error: "that account is not on the allowlist" }
  }
  return { email: claims.email }
}

export { STATE_COOKIE }
