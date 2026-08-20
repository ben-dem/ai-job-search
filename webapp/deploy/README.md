# Deploying the dashboard

Runs the job search dashboard on a domain — `bendata.fr` in the examples —
behind Traefik with automatic TLS, requiring a sign-in.

**Read this first.** Every view in this dashboard is personal data: rejections,
salary lookups, draft letters, the full application history. On a laptop it
binds to loopback and needs no password. On a public domain that is not enough,
so the server **refuses to start** when it is bound to a public address with
real workspace data and no sign-in configured. The two ways to satisfy it are
a password and Google sign-in; either or both.

---

## What goes where

| Piece | Lives | Contains |
|---|---|---|
| Image `ghcr.io/ben-dem/ai-job-search/webapp` | GHCR, built by CI | Source only — no personal data ([`.dockerignore`](../../.dockerignore) allowlists the build context, and CI fails the build if a personal-data file appears in the image) |
| `DATA_DIR` on the host | the server's disk | The real workspace: `seen_jobs.json`, the tracker, CVs, cover letters, archives, reports |
| `webapp/deploy/.env` | the server's disk, gitignored | Domain, data path, auth secrets |

The container mounts `DATA_DIR` at `/data` read-write, because the dashboard
writes job triage status and tracker rows.

---

## First deploy

### 1. DNS

Point `bendata.fr` at the host (A record, and AAAA if it has IPv6) **before**
the first start — Let's Encrypt validates over HTTP and cannot issue a
certificate for a name that does not resolve here yet.

### 2. Clone the repo on the host

```bash
sudo mkdir -p /srv/jobsearch && sudo chown "$USER" /srv/jobsearch
git clone https://github.com/ben-dem/ai-job-search /srv/jobsearch/app
cd /srv/jobsearch/app
```

The clone is what CI updates on each deploy: it supplies the compose files, and
is pinned to the commit the image was built from.

### 3. Configure

```bash
cp webapp/deploy/.env.example webapp/deploy/.env
openssl rand -base64 48                    # -> AUTH_SECRET
bun run webapp/src/hash-password.ts        # -> AUTH_PASSWORD_HASH (prompts)
$EDITOR webapp/deploy/.env
```

Set at minimum `DOMAIN`, `DATA_DIR`, `AUTH_SECRET`, and one sign-in method.

For Google sign-in, create an OAuth 2.0 Client ID ("Web application") in the
Google Cloud Console with the authorised redirect URI
`https://bendata.fr/auth/google/callback`, then set `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET` and — always — `AUTH_ALLOWED_EMAILS`. Without the
allowlist the server refuses to start, because "sign in with Google" otherwise
means every Google account on earth.

### 4. Traefik

If a Traefik already runs on this host (the aubaine stack's does, and owns
`:80`/`:443` plus the `traefik-public` network), skip this — the dashboard's
compose file joins that network and Traefik picks up its labels. Two Traefiks
cannot both hold `:443`.

Otherwise, bring up the bundled one, once:

```bash
make -C webapp/deploy traefik
```

### 5. Sync the workspace

The data never goes through git. From your machine:

```bash
rsync -av --relative \
  CLAUDE.md job_scraper/seen_jobs.json job_search_tracker.csv salary_data.json \
  cv/ cover_letters/ documents/applications/ upskill/ \
  bendata:/srv/jobsearch/data/
```

The container runs as the image's unprivileged `bun` user (uid 1000), so the
data directory has to be writable by it — otherwise triage and tracker edits
fail with a permission error:

```bash
sudo mkdir -p /srv/jobsearch/data && sudo chown -R 1000:1000 /srv/jobsearch/data
```

Every file is optional — a missing one renders as an empty view. Re-run the
sync whenever `/scrape`, `/rank` or `/apply` has produced something worth
seeing remotely. Note that this is a one-way copy: edits made in the deployed
dashboard (triage status, tracker rows) live on the server and would be
overwritten by the next `rsync` unless you pull them back first.

### 6. Start

```bash
make -C webapp/deploy up      # builds from source on this host
# or, once CI has published an image:
make -C webapp/deploy deploy  # pulls ghcr.io/...:latest
```

Then open `https://bendata.fr`. The first request may take a few seconds while
Traefik obtains the certificate.

---

## Continuous deployment

`.github/workflows/deploy-webapp.yml` runs on pushes to `master` that touch
`webapp/`: it typechecks, tests, builds the image, checks the image for
personal-data files, pushes it to GHCR tagged with the commit SHA, then SSHes
to the host, pins the clone to that SHA and pulls the image.

Repository secrets it needs (Settings → Secrets and variables → Actions):

| Secret | Meaning |
|---|---|
| `DEPLOY_HOST` | Hostname or IP of the server |
| `DEPLOY_USER` | SSH user (must be in the `docker` group) |
| `DEPLOY_SSH_KEY` | Private key, in full, for that user |
| `DEPLOY_PATH` | Path of the clone, e.g. `/srv/jobsearch/app` |
| `DEPLOY_SSH_PORT` | Optional, defaults to 22 |
| `DEPLOY_KNOWN_HOSTS` | Optional but recommended: `ssh-keyscan -H <host>` output. Without it the workflow trusts the host key on first use and says so. |

Until `DEPLOY_HOST` and `DEPLOY_SSH_KEY` exist the deploy step is skipped with
a warning and the image is still published, so the workflow is safe to merge
before the server is ready.

**Rollback** is a pull of an older tag:

```bash
IMAGE_TAG=<previous-sha> make -C webapp/deploy deploy
```

---

## Operating it

```bash
make -C webapp/deploy logs     # follow the logs
make -C webapp/deploy ps       # container status
make -C webapp/deploy check    # .env present, compose files valid
make -C webapp/deploy down     # stop
```

Health: `https://bendata.fr/healthz` answers without a session (liveness only,
no data). Docker healthchecks the container on the same route.

Sessions are signed cookies, not server state, so restarts and redeploys do not
log anyone out. Rotating `AUTH_SECRET` invalidates all of them at once — that
is the way to force everyone out.

---

## Threat model, honestly

What this setup does:

- **No anonymous access.** Every route except `/healthz`, `/login` and its
  assets requires a valid session cookie signed with `AUTH_SECRET`.
- **Password guessing is slow.** Argon2id hashing plus a per-client throttle
  (8 failures per 15 minutes, counted against the real client IP via
  `X-Forwarded-For` since `TRUST_PROXY=1` behind Traefik).
- **Google sign-in is allowlisted.** An email outside `AUTH_ALLOWED_EMAILS`, or
  one Google reports as unverified, is refused; the OAuth callback is bound to a
  state cookie, so a callback the browser did not start is rejected.
- **Cookies are `HttpOnly`, `Secure`, `SameSite=Lax`.** Lax is what stands in
  for CSRF tokens: a form on another origin cannot make an authenticated
  `POST`/`PATCH` to the API.
- **The image carries no personal data**, and CI fails the build if that stops
  being true.
- **HSTS, nosniff, `frameDeny`, referrer policy** via the Traefik middleware in
  the compose file.

What it does not do:

- **No multi-user model.** A session is a session; the password is shared by
  whoever knows it, and any allowlisted Google account has full access,
  including writes to the tracker.
- **No audit log.** Traefik's access log records requests; the app logs nothing
  about who signed in when.
- **No rate limiting on the API itself**, only on sign-in.
- **No brute-force protection at the edge.** If this host runs CrowdSec (the
  aubaine stack does), put its bouncer in front via `JOBSEARCH_MIDDLEWARES` —
  see `.env.example`.
- **Data at rest is unencrypted** on the server's disk, and a host compromise
  means the workspace is compromised. If that matters more than remote access
  does, the safer shape is not to deploy at all: run it locally, or expose the
  local instance through a Cloudflare Tunnel so the files never leave your
  machine.
