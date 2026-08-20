# Job Search Dashboard

A local web app over this workspace. The Claude Code commands (`/scrape`,
`/rank`, `/apply`, `/outcome`, `/upskill`) do the work and own the files; this
dashboard is the read-mostly view of what they produced — the pipeline at a
glance, the ranked shortlist, the application ledger, the drafted documents and
the skill-gap reports, without opening five files in five tabs.

```bash
bun run webapp/src/server.ts          # your workspace, at http://127.0.0.1:4317
bun run webapp/src/server.ts --demo   # bundled sample data, read-only
```

No install step and no runtime dependencies: it uses Bun's built-in server and
plain ES modules in the browser. `bun install` inside `webapp/` is only needed
for `bun run typecheck` and `bun test`.

## What it shows

| View | Reads | Notes |
|---|---|---|
| **Dashboard** | everything below | Pipeline counts, deadlines inside 7 days, status breakdowns, a 30-day activity strip |
| **Jobs** | `job_scraper/seen_jobs.json` | Filter by status, fit and rank score; a row opens a drawer with `/rank`'s strengths and gaps |
| **Applications** | `job_search_tracker.csv` | Add a row or edit one; open/closed filter follows the status enum in `documents/README.md` |
| **Documents** | `cv/`, `cover_letters/`, `documents/applications/`, `upskill/` | View `.tex` and `.md` inline, open compiled PDFs in a tab |
| **Upskill** | `upskill/*.md` | Rendered skill-gap reports |
| **Profile** | `CLAUDE.md` | Read-only view of the candidate profile |

A job drawer also runs `salary_lookup.py` for that company when
`salary_data.json` exists (see `tools/README_SALARY_TOOL.md`); without it, the
panel says the tool is not configured instead of failing.

## What it writes

Two things, both to files the framework already owns:

- **A job's `status`** in `seen_jobs.json` — triage only. Scores and verdicts
  stay `/rank`'s job, so the dashboard cannot put un-earned numbers in front of
  `/apply`. Unknown fields in an entry are preserved on write.
- **Rows in `job_search_tracker.csv`** — add and edit. The file's own header
  order wins, including columns you added by hand, and quoting round-trips
  through an RFC 4180 parser so a note with a comma in it survives.

Everything else is read-only. The profile is deliberately not editable here:
`/setup` and `/expand` own it, and a half-filled web form is how a profile
drifts out of sync with the CV and cover-letter templates that read it.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4317` | Listening port |
| `HOST` | `127.0.0.1` | Bind address |
| `JOBSEARCH_ROOT` | the repo | Workspace to read; a deployment points this at a mounted volume |
| `JOBSEARCH_DEMO` | unset | `1` is the same as `--demo` |
| `PUBLIC_URL` | `http://<host>:<port>` | Absolute base URL; the Google redirect URI is built from it |
| `AUTH_SECRET` | — | Signs session cookies (32+ chars). Required once a sign-in method is set |
| `AUTH_PASSWORD_HASH` | — | Argon2 hash from `bun run webapp/src/hash-password.ts` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | — | Google sign-in |
| `AUTH_ALLOWED_EMAILS` | — | Comma-separated allowlist, **required** with Google |
| `AUTH_SESSION_TTL` | `1209600` | Session lifetime, seconds |
| `TRUST_PROXY` | unset | `1` behind a reverse proxy, so the login throttle counts the real client IP |

Locally the dashboard has **no authentication**: it binds to loopback, which is
the only thing keeping personal data — salary lookups, rejections, draft
letters — private. That is fine on a laptop and not fine on a domain, so the
server **refuses to start** when bound to a non-loopback address with real data
and no sign-in configured. Configure `AUTH_PASSWORD_HASH` or the Google
variables (or run `--demo`) to bind publicly.

## Deploying

`deploy/` holds a Docker image, Traefik-labelled compose files, and a GitHub
Actions workflow that builds to GHCR and pulls on the host — the same shape as
the aubaine stack. See [`deploy/README.md`](deploy/README.md), which also
states the threat model plainly, including what this setup does *not* protect
against.

## Demo mode

`--demo` reads `webapp/sample-data/` instead of the workspace: twelve invented
postings, seven tracker rows, two skill-gap reports and a fictional profile, so
the UI is explorable before your first `/scrape`. The fixture dates are rebased
on read (`src/data/demo.ts`), so the sample set always looks like it was
collected today. Demo mode refuses writes — the fixtures are checked into the
repo and rebased on read, so writing back would both dirty the working tree and
bake the rebase in.

## Development

```bash
cd webapp
bun install        # typescript + @types/bun, dev only
bun run dev        # --watch
bun test           # data layer, CSV round-trips, API routes, path traversal
bun run typecheck
```

Layout:

```
webapp/
├── src/
│   ├── server.ts        # Bun.serve: API + static files
│   ├── api.ts           # (Request, Workspace) -> Response, testable without a socket
│   ├── auth.ts          # sessions, password + Google sign-in, throttle
│   ├── auth-routes.ts   # login page, /auth/*, the route guard
│   ├── config.ts        # paths, demo workspace, bind address
│   ├── lib/csv.ts       # RFC 4180 parse/serialize for the tracker
│   └── data/            # one module per file the framework owns
├── public/              # index.html, login.html, app.js, markdown.js, styles.css
├── sample-data/         # demo fixtures
├── deploy/              # Dockerfile, compose (Traefik), Makefile, .env.example
└── tests/               # bun test
```

Both file-serving paths resolve requests against a fixed set of roots and refuse
anything that escapes them, and served documents carry `Content-Security-Policy:
sandbox` so a `.tex` or `.md` file can never execute in the dashboard's origin.
The front-end builds its DOM with a small `h()` helper rather than `innerHTML`,
so a job title or a note from a data file is inserted as text.
