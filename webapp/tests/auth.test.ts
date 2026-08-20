// Auth tests: configuration guards, session signing, the login flows, and the
// route guard. No sockets and no network — the Google token endpoint is stubbed.

import { describe, expect, test } from "bun:test"
import {
  clearedSessionCookie,
  clientId,
  emailFromIdToken,
  googleAuthStart,
  googleCallback,
  googleRedirectUri,
  isConfigError,
  loadAuthConfig,
  LoginThrottle,
  parseCookies,
  SESSION_COOKIE,
  sessionCookie,
  signSession,
  STATE_COOKIE,
  verifySession,
  type AuthConfig,
} from "../src/auth.ts"
import { guard, handleAuthRoutes } from "../src/auth-routes.ts"

const SECRET = "x".repeat(40)

function config(overrides: Partial<AuthConfig> = {}): AuthConfig {
  return {
    enabled: true,
    secret: SECRET,
    sessionTtlSeconds: 3600,
    secureCookies: true,
    trustProxy: false,
    ...overrides,
  }
}

/** A password hash for "correct horse battery staple", computed once. */
const PASSWORD = "correct horse battery staple"
const passwordHash = await Bun.password.hash(PASSWORD)

describe("loadAuthConfig", () => {
  test("no credentials means auth is off (the local case)", () => {
    const cfg = loadAuthConfig({})
    expect(isConfigError(cfg)).toBe(false)
    expect((cfg as AuthConfig).enabled).toBe(false)
  })

  test("requires a long secret once a method is configured", () => {
    const cfg = loadAuthConfig({ AUTH_PASSWORD_HASH: passwordHash, AUTH_SECRET: "short" })
    expect(isConfigError(cfg)).toBe(true)
  })

  test("rejects Google config without an email allowlist", () => {
    const cfg = loadAuthConfig({
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
      AUTH_SECRET: SECRET,
    })
    expect(isConfigError(cfg)).toBe(true)
    expect((cfg as { error: string }).error).toMatch(/AUTH_ALLOWED_EMAILS/)
  })

  test("rejects half-configured Google credentials", () => {
    expect(isConfigError(loadAuthConfig({ GOOGLE_CLIENT_ID: "id", AUTH_SECRET: SECRET }))).toBe(true)
  })

  test("accepts both methods together and normalises the allowlist", () => {
    const cfg = loadAuthConfig({
      AUTH_PASSWORD_HASH: passwordHash,
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
      AUTH_ALLOWED_EMAILS: "Me@Example.com, other@example.com",
      AUTH_SECRET: SECRET,
    }) as AuthConfig
    expect(cfg.enabled).toBe(true)
    expect(cfg.google!.allowedEmails).toEqual(["me@example.com", "other@example.com"])
  })
})

describe("sessions", () => {
  test("round-trips a signed session", async () => {
    const cfg = config()
    const session = await verifySession(cfg, await signSession(cfg, "me@example.com"))
    expect(session!.sub).toBe("me@example.com")
  })

  test("rejects a tampered payload", async () => {
    const cfg = config()
    const [, signature] = (await signSession(cfg, "me@example.com")).split(".")
    const forged = Buffer.from(JSON.stringify({ sub: "attacker", exp: 2 ** 40 })).toString("base64url")
    expect(await verifySession(cfg, `${forged}.${signature}`)).toBeNull()
  })

  test("rejects a session signed with another secret", async () => {
    const token = await signSession(config({ secret: "y".repeat(40) }), "me")
    expect(await verifySession(config(), token)).toBeNull()
  })

  test("rejects an expired session", async () => {
    const cfg = config({ sessionTtlSeconds: 60 })
    const token = await signSession(cfg, "me", Date.now())
    expect(await verifySession(cfg, token, Date.now() + 61_000)).toBeNull()
  })

  test("rejects garbage and missing cookies", async () => {
    expect(await verifySession(config(), undefined)).toBeNull()
    expect(await verifySession(config(), "not-a-token")).toBeNull()
  })

  test("cookies are HttpOnly, SameSite=Lax and Secure", () => {
    const value = sessionCookie(config(), "token")
    expect(value).toContain("HttpOnly")
    expect(value).toContain("SameSite=Lax")
    expect(value).toContain("Secure")
    expect(clearedSessionCookie(config())).toContain("Max-Age=0")
  })

  test("Secure is dropped when explicitly disabled for local HTTP", () => {
    expect(sessionCookie(config({ secureCookies: false }), "t")).not.toContain("Secure")
  })
})

describe("parseCookies", () => {
  test("parses multiple cookies and decodes values", () => {
    expect(parseCookies("a=1; b=hello%20world")).toEqual({ a: "1", b: "hello world" })
  })
  test("tolerates an absent header", () => {
    expect(parseCookies(null)).toEqual({})
  })
})

describe("LoginThrottle", () => {
  test("blocks after repeated failures and clears on success", () => {
    const throttle = new LoginThrottle()
    for (let i = 0; i < 8; i++) throttle.fail("1.2.3.4")
    expect(throttle.blocked("1.2.3.4")).toBe(true)
    expect(throttle.blocked("5.6.7.8")).toBe(false)
    throttle.succeed("1.2.3.4")
    expect(throttle.blocked("1.2.3.4")).toBe(false)
  })

  test("the window expires", () => {
    const throttle = new LoginThrottle()
    const now = Date.now()
    for (let i = 0; i < 8; i++) throttle.fail("1.2.3.4", now)
    expect(throttle.blocked("1.2.3.4", now + 16 * 60 * 1000)).toBe(false)
  })
})

describe("clientId", () => {
  const req = (headers: Record<string, string>) => new Request("http://x/", { headers })

  test("uses the forwarded IP only when the proxy is trusted", () => {
    const forwarded = req({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" })
    expect(clientId(forwarded, config({ trustProxy: true }), "10.0.0.1")).toBe("9.9.9.9")
    expect(clientId(forwarded, config({ trustProxy: false }), "10.0.0.1")).toBe("10.0.0.1")
  })
})

describe("guard", () => {
  const cfg = config({ passwordHash })

  test("lets everything through when auth is off", async () => {
    expect(await guard(new Request("http://x/api/jobs"), config({ enabled: false }))).toBeNull()
  })

  test("401s an unauthenticated API request", async () => {
    const res = await guard(new Request("http://x/api/jobs"), cfg)
    expect(res!.status).toBe(401)
  })

  test("redirects an unauthenticated page load to /login", async () => {
    const res = await guard(new Request("http://x/"), cfg)
    expect(res!.status).toBe(302)
    expect(res!.headers.get("Location")).toBe("/login")
  })

  test("leaves the login page and healthcheck public", async () => {
    expect(await guard(new Request("http://x/login"), cfg)).toBeNull()
    expect(await guard(new Request("http://x/healthz"), cfg)).toBeNull()
    expect(await guard(new Request("http://x/auth/google"), cfg)).toBeNull()
  })

  test("admits a request carrying a valid session", async () => {
    const token = await signSession(cfg, "password")
    const req = new Request("http://x/api/jobs", {
      headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` },
    })
    expect(await guard(req, cfg)).toBeNull()
  })
})

describe("password sign-in", () => {
  const deps = (cfg: AuthConfig, throttle = new LoginThrottle()) => ({
    cfg,
    publicUrl: "https://bendata.fr",
    throttle,
    loginPage: async (p: { error?: string }) =>
      new Response(p.error ?? "login", { status: p.error ? 401 : 200 }),
  })

  const post = (password: string) =>
    new Request("http://x/auth/login", {
      method: "POST",
      body: new URLSearchParams({ password }),
    })

  test("the right password sets a session cookie", async () => {
    const res = await handleAuthRoutes(post(PASSWORD), deps(config({ passwordHash })))
    expect(res!.status).toBe(302)
    expect(res!.headers.get("Location")).toBe("/")
    expect(res!.headers.get("Set-Cookie")).toContain(SESSION_COOKIE)
  })

  test("a wrong password sets no cookie", async () => {
    const res = await handleAuthRoutes(post("nope"), deps(config({ passwordHash })))
    expect(res!.status).toBe(401)
    expect(res!.headers.get("Set-Cookie")).toBeNull()
  })

  test("repeated failures start being refused without checking the password", async () => {
    const throttle = new LoginThrottle()
    const d = deps(config({ passwordHash }), throttle)
    for (let i = 0; i < 8; i++) await handleAuthRoutes(post("nope"), d, "1.2.3.4")
    // Even the correct password is refused while the client is throttled.
    const res = await handleAuthRoutes(post(PASSWORD), d, "1.2.3.4")
    expect(res!.headers.get("Set-Cookie")).toBeNull()
  })

  test("logout clears the cookie", async () => {
    const res = await handleAuthRoutes(
      new Request("http://x/auth/logout", { method: "POST" }),
      deps(config({ passwordHash })),
    )
    expect(res!.headers.get("Set-Cookie")).toContain("Max-Age=0")
  })

  test("auth routes disappear when auth is off", async () => {
    const res = await handleAuthRoutes(post(PASSWORD), deps(config({ enabled: false })))
    expect(res!.status).toBe(302)
    expect(res!.headers.get("Location")).toBe("/")
  })
})

describe("google sign-in", () => {
  const google = { clientId: "cid", clientSecret: "csecret", allowedEmails: ["me@example.com"] }
  const cfg = config({ google })
  const publicUrl = "https://bendata.fr"

  function idToken(payload: Record<string, unknown>): string {
    return `header.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`
  }

  function stubToken(payload: Record<string, unknown> | null, ok = true): typeof fetch {
    return (async () =>
      new Response(payload ? JSON.stringify({ id_token: idToken(payload) }) : "{}", {
        status: ok ? 200 : 400,
      })) as unknown as typeof fetch
  }

  test("the redirect URI is derived from the public URL", () => {
    expect(googleRedirectUri("https://bendata.fr/")).toBe("https://bendata.fr/auth/google/callback")
  })

  test("start sets a state cookie matching the state parameter", () => {
    const { url, setCookie } = googleAuthStart(cfg, publicUrl)
    const state = new URL(url).searchParams.get("state")!
    expect(setCookie).toContain(encodeURIComponent(state))
    expect(new URL(url).searchParams.get("client_id")).toBe("cid")
  })

  test("an allowlisted verified email signs in", async () => {
    const result = await googleCallback(
      cfg,
      publicUrl,
      "code",
      stubToken({ email: "Me@example.com", email_verified: true }),
    )
    expect(result.email).toBe("me@example.com")
  })

  test("an email outside the allowlist is refused", async () => {
    const result = await googleCallback(
      cfg,
      publicUrl,
      "code",
      stubToken({ email: "someone@else.com", email_verified: true }),
    )
    expect(result.email).toBeUndefined()
    expect(result.error).toMatch(/allowlist/)
  })

  test("an unverified email is refused", async () => {
    const result = await googleCallback(
      cfg,
      publicUrl,
      "code",
      stubToken({ email: "me@example.com", email_verified: false }),
    )
    expect(result.error).toMatch(/verified/)
  })

  test("a rejected code exchange is an error, not a sign-in", async () => {
    const result = await googleCallback(cfg, publicUrl, "code", stubToken(null, false))
    expect(result.email).toBeUndefined()
  })

  test("emailFromIdToken tolerates junk", () => {
    expect(emailFromIdToken("not-a-jwt")).toBeNull()
    expect(emailFromIdToken("a.!!!.c")).toBeNull()
  })

  test("a callback without the state cookie is refused (CSRF)", async () => {
    const deps = {
      cfg,
      publicUrl,
      throttle: new LoginThrottle(),
      fetchImpl: stubToken({ email: "me@example.com", email_verified: true }),
      loginPage: async () => new Response("login"),
    }
    const res = await handleAuthRoutes(
      new Request("http://x/auth/google/callback?code=c&state=abc"),
      deps,
    )
    expect(res!.headers.get("Location")).toMatch(/error=/)
    expect(res!.headers.get("Set-Cookie")).toBeNull()
  })

  test("a callback with a matching state cookie signs in", async () => {
    const deps = {
      cfg,
      publicUrl,
      throttle: new LoginThrottle(),
      fetchImpl: stubToken({ email: "me@example.com", email_verified: true }),
      loginPage: async () => new Response("login"),
    }
    const res = await handleAuthRoutes(
      new Request("http://x/auth/google/callback?code=c&state=abc", {
        headers: { cookie: `${STATE_COOKIE}=abc` },
      }),
      deps,
    )
    expect(res!.headers.get("Location")).toBe("/")
    expect(res!.headers.get("Set-Cookie")).toContain(SESSION_COOKIE)
  })
})
