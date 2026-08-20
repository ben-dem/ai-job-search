// Dashboard front-end: no framework, no build step. The DOM is built with a
// small hyperscript helper rather than innerHTML, so job titles, notes and
// company names from the data files are inserted as text and can never become
// markup.

import { renderMarkdown } from "/markdown.js"

/* ---------------------------------------------------------------- helpers */

/** h("div", {class: "x"}, ...children) -> HTMLElement */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue
    if (key === "class") el.className = value
    else if (key === "text") el.textContent = value
    else if (key === "html") el.innerHTML = value
    else if (key.startsWith("on")) el.addEventListener(key.slice(2).toLowerCase(), value)
    else if (key === "dataset") Object.assign(el.dataset, value)
    else if (value === true) el.setAttribute(key, "")
    else el.setAttribute(key, String(value))
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    el.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return el
}

const fmt = {
  /** Percent-of-max width for the bar charts. */
  pct: (value, max) => (max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0),
  date: (iso) => (iso ? String(iso).slice(0, 10) : "—"),
  label: (value) => String(value ?? "").replace(/_/g, " "),
  bytes: (n) => (n > 1024 * 1024 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`),
}

/** Chip tone for fit / verdict / status words. */
function tone(value) {
  const v = String(value ?? "").toLowerCase()
  if (/(high|strong|hired|good fit|offer)/.test(v)) return "good"
  if (/(medium|moderate|in_progress|applied|interview)/.test(v)) return "warn"
  if (/(low|weak|poor|rejected|expired|no_response|skipped)/.test(v)) return "bad"
  return ""
}

function scoreClass(score) {
  if (score === undefined || score === null) return ""
  if (score >= 75) return "good"
  if (score >= 60) return "warn"
  return "bad"
}

async function api(path, options) {
  const res = await fetch(path, {
    ...options,
    headers: options?.body ? { "Content-Type": "application/json" } : undefined,
  })
  if (res.status === 401) {
    // The session expired while the page was open; the login page is the only
    // useful next step.
    location.href = "/login"
    throw new Error("session expired")
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`)
  return data
}

let toastTimer
function toast(message, isError = false) {
  const el = document.getElementById("toast")
  el.textContent = message
  el.className = isError ? "toast error" : "toast"
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (el.hidden = true), 3200)
}

function empty(title, ...lines) {
  return h("div", { class: "empty" }, h("strong", { text: title }), ...lines.map((l) => h("p", {}, l)))
}

/* ------------------------------------------------------------------ state */

const state = {
  view: "dashboard",
  meta: null,
  summary: null,
  jobs: [],
  applications: [],
  documents: [],
  reports: [],
  profile: null,
  session: { enabled: false, user: null },
  jobFilters: { search: "", status: "all", fit: "all", minScore: 0, sort: "score" },
  appFilter: "open",
}

async function loadAll() {
  const [meta, summary, jobs, applications, documents, reports] = await Promise.all([
    api("/api/meta"),
    api("/api/summary"),
    api("/api/jobs"),
    api("/api/applications"),
    api("/api/documents"),
    api("/api/upskill"),
  ])
  state.meta = meta
  state.summary = summary
  state.jobs = jobs.jobs
  state.applications = applications.applications
  state.documents = documents.documents
  state.reports = reports.reports
  state.profile = await api("/api/profile").then((d) => d.profile).catch(() => null)
  state.session = await api("/api/session").catch(() => ({ enabled: false, user: null }))
  renderSessionControl()

  document.getElementById("brand-sub").textContent = meta.demo
    ? "sample data"
    : state.profile?.name && !state.profile.placeholder
      ? state.profile.name
      : "workspace"
  document.getElementById("nav-jobs").textContent = state.jobs.length || ""
  document.getElementById("nav-apps").textContent = summary.applications.open || ""
}

/** Sign-out control, shown only on deployments that require a sign-in. */
function renderSessionControl() {
  const foot = document.querySelector(".sidebar-foot")
  document.getElementById("signout")?.remove()
  if (!state.session?.enabled) return
  const form = h(
    "form",
    { id: "signout", method: "post", action: "/auth/logout" },
    h("button", {
      class: "ghost-btn",
      type: "submit",
      style: "width:100%",
      title: state.session.user ? `Signed in as ${state.session.user}` : "Sign out",
      text: "⏻ Sign out",
    }),
  )
  foot.insertBefore(form, foot.firstChild)
}

/* ------------------------------------------------------------- dashboard */

function statCard(label, value, sub) {
  return h(
    "div",
    { class: "card stat" },
    h("div", { class: "value", text: String(value) }),
    h("div", { class: "label", text: label }),
    sub ? h("div", { class: "sub", text: sub }) : null,
  )
}

function barList(counts, emptyText) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1])
  if (entries.length === 0) return h("p", { class: "muted", text: emptyText })
  const max = Math.max(...entries.map(([, n]) => n))
  return h(
    "div",
    { class: "bars" },
    entries.map(([key, count]) =>
      h(
        "div",
        { class: "bar-row" },
        h("span", { text: fmt.label(key) }),
        h("div", { class: "bar-track" }, h("div", { class: "bar-fill", style: `width:${fmt.pct(count, max)}%` })),
        h("span", { class: "count", text: String(count) }),
      ),
    ),
  )
}

function renderDashboard() {
  const s = state.summary
  const view = h("div", { class: "view-inner" })
  const parts = []

  if (state.meta?.demo) {
    parts.push(
      h("div", { class: "banner" }, "Demo mode — showing bundled sample data, not your workspace files."),
    )
  }
  if (state.profile?.placeholder) {
    parts.push(
      h("div", { class: "banner" }, "CLAUDE.md still has template placeholders. Run /setup in Claude Code to fill in your profile."),
    )
  }

  parts.push(
    h(
      "div",
      { class: "grid stats" },
      statCard("Jobs seen", s.jobs.total, `${s.jobs.unranked} not yet ranked`),
      statCard("Shortlisted", s.jobs.shortlisted, "rank score 60+"),
      statCard("Open applications", s.applications.open, `${s.applications.total} sent in total`),
      statCard(
        "Reached interview",
        s.applications.interviewRate === null ? "—" : `${s.applications.interviewRate}%`,
        `${s.applications.offers} offer${s.applications.offers === 1 ? "" : "s"}`,
      ),
    ),
  )

  const deadlines = s.jobs.urgent.length
    ? h(
        "div",
        { class: "stack" },
        s.jobs.urgent.slice(0, 6).map((d) =>
          h(
            "div",
            { class: "row-item" },
            h(
              "div",
              {},
              h("strong", { text: d.title }),
              h("div", { class: "sub", text: d.company }),
            ),
            h("span", { class: `chip ${d.days <= 2 ? "bad" : "warn"}` }, d.days === 0 ? "today" : `${d.days}d left`),
          ),
        ),
      )
    : h("p", { class: "muted", text: "No deadlines within the next 7 days." })

  parts.push(
    h(
      "div",
      { class: "grid two" },
      h("div", { class: "card" }, h("h2", { text: "Deadlines this week" }), deadlines),
      h("div", { class: "card" }, h("h2", { text: "Jobs by status" }), barList(s.jobs.byStatus, "Run /scrape to collect postings.")),
      h("div", { class: "card" }, h("h2", { text: "Applications by status" }), barList(s.applications.byStatus, "No applications tracked yet.")),
      h("div", { class: "card span-all" }, h("h2", { text: "Activity (last 30 days with data)" }), activityChart(s.activity)),
    ),
  )

  view.append(...parts)
  return view
}

function activityChart(activity) {
  if (activity.length === 0) return h("p", { class: "muted", text: "Nothing recorded yet." })
  const max = Math.max(...activity.map((a) => a.jobs + a.applications))
  return h(
    "div",
    {},
    h(
      "div",
      { class: "spark" },
      activity.map((a) =>
        h(
          "div",
          {
            style: `height:${fmt.pct(a.jobs + a.applications, max)}%`,
            title: `${a.date}: ${a.jobs} job(s) seen, ${a.applications} application(s)`,
          },
          a.applications ? h("span", { class: "cap", style: `height:${fmt.pct(a.applications, a.jobs + a.applications)}%` }) : null,
        ),
      ),
    ),
    h("p", { class: "muted", style: "font-size:11.5px;margin:8px 0 0" }, `${activity[0].date} → ${activity[activity.length - 1].date} · solid = applications sent`),
  )
}

/* ------------------------------------------------------------------ jobs */

function filteredJobs() {
  const f = state.jobFilters
  const needle = f.search.toLowerCase().trim()
  const jobs = state.jobs.filter((job) => {
    if (f.status !== "all" && (job.status ?? "new") !== f.status) return false
    if (f.fit !== "all" && (job.fit ?? "").toLowerCase() !== f.fit) return false
    if (f.minScore > 0 && (job.rank_score ?? 0) < f.minScore) return false
    if (!needle) return true
    return [job.title, job.company, job.location, job.rank_verdict]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(needle))
  })
  const sorters = {
    score: (a, b) => (b.rank_score ?? -1) - (a.rank_score ?? -1),
    date: (a, b) => String(b.first_seen ?? "").localeCompare(String(a.first_seen ?? "")),
    deadline: (a, b) => String(a.deadline ?? "9999").localeCompare(String(b.deadline ?? "9999")),
    company: (a, b) => String(a.company ?? "").localeCompare(String(b.company ?? "")),
  }
  return jobs.sort(sorters[state.jobFilters.sort] ?? sorters.score)
}

function renderJobs() {
  const jobs = filteredJobs()
  const f = state.jobFilters

  const filters = h(
    "div",
    { class: "card filters" },
    h("input", {
      type: "search",
      placeholder: "Search title, company, location…",
      value: f.search,
      oninput: (e) => {
        f.search = e.target.value
        rerenderView()
      },
    }),
    select("Status", ["all", ...(state.meta?.jobStatuses ?? [])], f.status, (v) => {
      f.status = v
      rerenderView()
    }),
    select("Fit", ["all", "high", "medium", "low"], f.fit, (v) => {
      f.fit = v
      rerenderView()
    }),
    select("Min score", ["0", "45", "60", "75"], String(f.minScore), (v) => {
      f.minScore = Number(v)
      rerenderView()
    }),
    select("Sort", ["score", "date", "deadline", "company"], f.sort, (v) => {
      f.sort = v
      rerenderView()
    }),
  )

  if (state.jobs.length === 0) {
    return h(
      "div",
      { class: "stack" },
      filters,
      empty(
        "No jobs collected yet",
        "Run /scrape in Claude Code to search the installed job portals.",
        "Then /rank scores them, and the shortlist shows up here.",
      ),
    )
  }

  const rows = jobs.map((job) =>
    h(
      "tr",
      { class: "clickable", onclick: () => openJobDrawer(job) },
      h(
        "td",
        {},
        h("strong", { text: job.title ?? "(untitled)" }),
        h("span", { class: "sub", text: [job.company, job.location].filter(Boolean).join(" · ") || "—" }),
      ),
      h(
        "td",
        { class: "nowrap" },
        job.rank_score === undefined
          ? h("span", { class: "muted", text: "—" })
          : h("span", { class: `score ${scoreClass(job.rank_score)}`, text: String(job.rank_score) }),
      ),
      h("td", { class: "nowrap" }, job.rank_verdict ? h("span", { class: `chip ${tone(job.rank_verdict)}`, text: job.rank_verdict }) : "—"),
      h("td", { class: "nowrap" }, job.fit ? h("span", { class: `chip ${tone(job.fit)}`, text: job.fit }) : "—"),
      h("td", { class: "nowrap" }, h("span", { class: `chip ${tone(job.status)}`, text: fmt.label(job.status ?? "new") })),
      h("td", { class: "nowrap", text: fmt.date(job.deadline) }),
      h("td", { class: "nowrap", text: fmt.date(job.first_seen) }),
    ),
  )

  const table = h(
    "div",
    { class: "card" },
    h(
      "div",
      { class: "table-scroll" },
      h(
        "table",
        {},
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { text: "Role" }),
            h("th", { text: "Score" }),
            h("th", { text: "Verdict" }),
            h("th", { text: "Fit" }),
            h("th", { text: "Status" }),
            h("th", { text: "Deadline" }),
            h("th", { text: "Seen" }),
          ),
        ),
        h("tbody", {}, rows.length ? rows : h("tr", {}, h("td", { colspan: "7", class: "muted", text: "No jobs match these filters." }))),
      ),
    ),
  )

  return h("div", { class: "stack" }, filters, table)
}

function select(label, options, value, onChange) {
  return h(
    "label",
    { class: "chip", style: "padding:2px 4px 2px 10px;gap:6px" },
    label,
    h(
      "select",
      { style: "border:0;background:transparent;padding:4px 6px", onchange: (e) => onChange(e.target.value) },
      options.map((opt) => h("option", { value: opt, selected: String(opt) === String(value) }, fmt.label(opt))),
    ),
  )
}

/* ---------------------------------------------------------------- drawer */

function openDrawer(title, body) {
  document.getElementById("drawer-title").textContent = title
  const container = document.getElementById("drawer-body")
  container.replaceChildren(body)
  document.getElementById("drawer").hidden = false
}

function closeDrawer() {
  document.getElementById("drawer").hidden = true
}

function kv(pairs) {
  return h(
    "dl",
    { class: "kv" },
    pairs.flatMap(([key, value]) =>
      value === null || value === undefined || value === "" ? [] : [h("dt", { text: key }), h("dd", {}, value)],
    ),
  )
}

function openJobDrawer(job) {
  const body = h("div", {})

  body.append(
    kv([
      ["Company", job.company],
      ["Location", job.location],
      ["Deadline", job.deadline ? fmt.date(job.deadline) : null],
      ["First seen", fmt.date(job.first_seen)],
      ["Ranked", job.rank_date ? fmt.date(job.rank_date) : null],
      ["Score", job.rank_score === undefined ? null : h("span", { class: `score ${scoreClass(job.rank_score)}`, text: String(job.rank_score) })],
      ["Verdict", job.rank_verdict],
      ["Fit", job.fit],
      ["Posting", job.url ? h("a", { href: job.url, target: "_blank", rel: "noopener noreferrer", text: "Open original posting ↗" }) : null],
    ]),
  )

  for (const [heading, key] of [
    ["Strengths", "strengths"],
    ["Gaps", "gaps"],
    ["Notes", "notes"],
  ]) {
    const value = job[key]
    if (!value) continue
    const items = Array.isArray(value) ? value : [String(value)]
    body.append(
      h(
        "div",
        { class: "drawer-section" },
        h("h3", { text: heading }),
        h("ul", { class: "markdown" }, items.map((item) => h("li", { text: String(item) }))),
      ),
    )
  }

  // Status control — the only job field the dashboard writes.
  const statusSelect = h(
    "select",
    {},
    (state.meta?.jobStatuses ?? []).map((s) =>
      h("option", { value: s, selected: (job.status ?? "new") === s }, fmt.label(s)),
    ),
  )
  body.append(
    h(
      "div",
      { class: "drawer-section" },
      h("h3", { text: "Triage" }),
      h(
        "div",
        { class: "filters" },
        statusSelect,
        h("button", {
          class: "btn",
          text: "Save status",
          onclick: async () => {
            try {
              await api(`/api/jobs/${encodeURIComponent(job.key)}`, {
                method: "PATCH",
                body: JSON.stringify({ status: statusSelect.value }),
              })
              toast("Status updated")
              closeDrawer()
              await refresh()
            } catch (e) {
              toast(e.message, true)
            }
          },
        }),
        h("button", {
          class: "btn primary",
          text: "Track application",
          onclick: () =>
            openApplicationForm({
              company: job.company ?? "",
              role: job.title ?? "",
              source: job.url ?? "",
              fit_rating: job.rank_score !== undefined ? String(job.rank_score) : (job.fit ?? ""),
              channel: "job portal",
            }),
        }),
      ),
      h("p", { class: "hint", style: "margin-left:0" }, "Scores and verdicts are written by /rank — the dashboard only moves a posting through triage."),
    ),
  )

  body.append(salarySection(job.company ?? ""))
  openDrawer(job.title ?? "Job", body)
}

function salarySection(company) {
  const output = h("div", { class: "muted", text: "Look up benchmark pay for this company." })
  const input = h("input", { type: "text", value: company, placeholder: "Company name" })
  const section = h(
    "div",
    { class: "drawer-section" },
    h("h3", { text: "Salary benchmark" }),
    h(
      "div",
      { class: "filters" },
      input,
      h("button", {
        class: "btn",
        text: "Look up",
        onclick: async () => {
          output.replaceChildren(document.createTextNode("Looking up…"))
          try {
            const data = await api(`/api/salary?company=${encodeURIComponent(input.value)}`)
            if (!data.configured || data.results.length === 0) {
              output.replaceChildren(h("p", { class: "muted", text: data.message ?? "No match." }))
              return
            }
            output.replaceChildren(
              ...data.results.slice(0, 5).map((entry) =>
                h(
                  "div",
                  { class: "row-item" },
                  h("div", {}, h("strong", { text: entry.company ?? "" }), h("div", { class: "sub", text: entry.city ?? "" })),
                  h("span", { class: "chip accent", text: formatSalary(entry) }),
                ),
              ),
            )
          } catch (e) {
            output.replaceChildren(h("p", { class: "muted", text: e.message }))
          }
        },
      }),
    ),
    output,
  )
  return section
}

/** The salary dataset is user-supplied; show whichever pay fields it carries. */
function formatSalary(entry) {
  const candidates = ["median", "salary", "avg", "average", "mean", "total", "p50"]
  for (const key of Object.keys(entry ?? {})) {
    if (candidates.includes(key.toLowerCase()) && entry[key] !== null && entry[key] !== "") {
      return `${key}: ${entry[key]}`
    }
  }
  return "see dataset"
}

/* ---------------------------------------------------------- applications */

function renderApplications() {
  const apps = state.applications.filter((app) => {
    if (state.appFilter === "all") return true
    const open = !["hired", "offer_declined", "rejected", "no_response"].includes(
      (app.status ?? "").toLowerCase(),
    )
    return state.appFilter === "open" ? open : !open
  })

  const filters = h(
    "div",
    { class: "card filters" },
    select("Show", ["open", "closed", "all"], state.appFilter, (v) => {
      state.appFilter = v
      rerenderView()
    }),
    h("span", { class: "muted", text: `${apps.length} of ${state.applications.length}` }),
  )

  if (state.applications.length === 0) {
    return h(
      "div",
      { class: "stack" },
      filters,
      empty(
        "No applications tracked",
        "job_search_tracker.csv is written by /apply and /outcome — or add a row here with “New application”.",
      ),
    )
  }

  const rows = apps.map((app) =>
    h(
      "tr",
      { class: "clickable", onclick: () => openApplicationForm(app) },
      h("td", { class: "nowrap", text: fmt.date(app.date) }),
      h("td", {}, h("strong", { text: app.company || "—" }), h("span", { class: "sub", text: app.sector || "" })),
      h("td", {}, app.role || "—", app.role_type ? h("span", { class: "sub", text: app.role_type }) : null),
      h("td", { class: "nowrap" }, h("span", { class: `chip ${tone(app.status)}`, text: fmt.label(app.status || "—") })),
      h("td", { class: "nowrap", text: app.channel || "—" }),
      h("td", { text: app.notes || "" }),
    ),
  )

  const table = h(
    "div",
    { class: "card" },
    h(
      "div",
      { class: "table-scroll" },
      h(
        "table",
        {},
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { text: "Applied" }),
            h("th", { text: "Company" }),
            h("th", { text: "Role" }),
            h("th", { text: "Status" }),
            h("th", { text: "Channel" }),
            h("th", { text: "Notes" }),
          ),
        ),
        h("tbody", {}, rows.length ? rows : h("tr", {}, h("td", { colspan: "6", class: "muted", text: "Nothing here." })),
        ),
      ),
    ),
  )

  return h("div", { class: "stack" }, filters, table)
}

/** Create or edit a tracker row. `app.id` present means edit. */
function openApplicationForm(app = {}) {
  const editing = app.id !== undefined
  const fields = [
    ["date", "Date applied", "date"],
    ["company", "Company", "text"],
    ["role", "Role", "text"],
    ["sector", "Sector", "text"],
    ["role_type", "Role type", "text"],
    ["channel", "Channel", "text"],
    ["contact_person", "Contact person", "text"],
    ["fit_rating", "Fit rating", "text"],
    ["cv_file", "CV file", "text"],
    ["cover_letter_file", "Cover letter file", "text"],
    ["source", "Posting URL", "text"],
  ]
  const inputs = {}
  const form = h("div", { class: "form-grid" })
  for (const [key, label, type] of fields) {
    inputs[key] = h("input", { type, value: app[key] ?? (key === "date" && !editing ? today() : "") })
    form.append(h("div", { class: "field" }, h("label", { text: label }), inputs[key]))
  }

  inputs.status = h(
    "select",
    {},
    (state.meta?.trackerStatuses ?? []).map((s) =>
      h("option", { value: s, selected: (app.status ?? "applied") === s }, fmt.label(s)),
    ),
  )
  inputs.notes = h("textarea", { rows: "3" }, app.notes ?? "")

  const body = h(
    "div",
    {},
    h("div", { class: "field" }, h("label", { text: "Status" }), inputs.status),
    form,
    h("div", { class: "field" }, h("label", { text: "Notes" }), inputs.notes),
    h(
      "div",
      { class: "filters" },
      h("button", {
        class: "btn primary",
        text: editing ? "Save changes" : "Add to tracker",
        onclick: async () => {
          const values = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]))
          try {
            if (editing) {
              await api(`/api/applications/${encodeURIComponent(app.id)}`, {
                method: "PATCH",
                body: JSON.stringify(values),
              })
            } else {
              await api("/api/applications", { method: "POST", body: JSON.stringify(values) })
            }
            toast(editing ? "Application updated" : "Added to tracker")
            closeDrawer()
            await refresh()
            show("applications")
          } catch (e) {
            toast(e.message, true)
          }
        },
      }),
      h("button", { class: "btn", text: "Cancel", onclick: closeDrawer }),
    ),
    h(
      "p",
      { class: "hint", style: "margin-left:0" },
      "Writes straight to job_search_tracker.csv — the same file /scrape and /rank read for dedup.",
    ),
  )

  openDrawer(editing ? `${app.company || "Application"} — ${app.role || ""}` : "New application", body)
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

/* -------------------------------------------------------------- documents */

const KIND_LABEL = { cv: "CV", cover_letter: "Cover letter", application: "Archive", upskill: "Report" }

function renderDocuments() {
  if (state.documents.length === 0) {
    return empty(
      "No documents yet",
      "Tailored CVs and cover letters appear here once /apply has drafted and compiled them.",
    )
  }
  const groups = new Map()
  for (const doc of state.documents) {
    const key = KIND_LABEL[doc.kind] ?? doc.kind
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(doc)
  }
  return h(
    "div",
    { class: "grid two" },
    [...groups.entries()].map(([label, docs]) =>
      h(
        "div",
        { class: "card" },
        h("h2", { text: `${label} (${docs.length})` }),
        h(
          "div",
          { class: "stack" },
          docs.map((doc) =>
            h(
              "div",
              { class: "row-item" },
              h(
                "div",
                { style: "min-width:0" },
                h("strong", { text: doc.name }),
                h("div", { class: "sub", text: [doc.group, fmt.date(doc.modified), fmt.bytes(doc.size)].filter(Boolean).join(" · ") }),
              ),
              h(
                "div",
                { class: "filters" },
                doc.ext === ".pdf"
                  ? h("a", { class: "btn", href: `/api/documents/raw?path=${encodeURIComponent(doc.path)}`, target: "_blank", rel: "noopener noreferrer", text: "Open PDF ↗" })
                  : h("button", { class: "btn", text: "View", onclick: () => openDocument(doc) }),
              ),
            ),
          ),
        ),
      ),
    ),
  )
}

async function openDocument(doc) {
  try {
    const res = await fetch(`/api/documents/raw?path=${encodeURIComponent(doc.path)}`)
    if (!res.ok) throw new Error("could not read document")
    const text = await res.text()
    const body =
      doc.ext === ".md"
        ? h("div", { class: "markdown", html: renderMarkdown(text) })
        : h("pre", { class: "markdown" }, h("code", { text }))
    openDrawer(doc.name, body)
  } catch (e) {
    toast(e.message, true)
  }
}

/* ---------------------------------------------------------------- upskill */

function renderUpskill() {
  if (state.reports.length === 0) {
    return empty(
      "No upskill reports",
      "Run /upskill in Claude Code to compare tracked postings against your profile and get a prioritised learning plan.",
    )
  }
  return h(
    "div",
    { class: "stack" },
    state.reports.map((report) =>
      h(
        "div",
        { class: "row-item" },
        h("div", {}, h("strong", { text: report.title }), h("div", { class: "sub", text: `${report.name} · ${fmt.date(report.modified)}` })),
        h("button", {
          class: "btn",
          text: "Read",
          onclick: async () => {
            try {
              const { markdown } = await api(`/api/upskill/${encodeURIComponent(report.name)}`)
              // The drawer header already shows the report's own H1.
              const body = markdown.replace(/^#\s+.*(\r?\n)+/, "")
              openDrawer(report.title, h("div", { class: "markdown", html: renderMarkdown(body) }))
            } catch (e) {
              toast(e.message, true)
            }
          },
        }),
      ),
    ),
  )
}

/* ---------------------------------------------------------------- profile */

function renderProfile() {
  const profile = state.profile
  if (!profile) return empty("No profile found", "CLAUDE.md is missing from the workspace root.")
  return h(
    "div",
    { class: "stack" },
    profile.placeholder
      ? h("div", { class: "banner" }, "This profile still contains template placeholders. Run /setup to personalise it.")
      : null,
    profile.headline ? h("div", { class: "card" }, h("h2", { text: "Headline" }), h("p", { text: profile.headline })) : null,
    h(
      "div",
      { class: "grid two" },
      profile.sections.map((section) =>
        h("div", { class: "card" }, h("h2", { text: section.heading }), h("div", { class: "markdown", html: renderMarkdown(section.body) })),
      ),
    ),
    h("p", { class: "hint", style: "margin-left:0" }, "Read-only by design: /setup and /expand own the profile so the CV, cover-letter and ranking commands stay consistent with it."),
  )
}

/* ------------------------------------------------------------------ shell */

const VIEWS = {
  dashboard: { title: "Dashboard", sub: "Pipeline at a glance", render: renderDashboard },
  jobs: { title: "Jobs", sub: "Everything /scrape found and /rank scored", render: renderJobs },
  applications: { title: "Applications", sub: "job_search_tracker.csv", render: renderApplications },
  documents: { title: "Documents", sub: "Tailored CVs, cover letters and archived applications", render: renderDocuments },
  upskill: { title: "Upskill", sub: "Skill-gap reports from /upskill", render: renderUpskill },
  profile: { title: "Profile", sub: "The candidate profile every command reads", render: renderProfile },
}

function viewActions() {
  const actions = []
  if (state.view === "applications") {
    actions.push(h("button", { class: "btn primary", text: "New application", onclick: () => openApplicationForm() }))
  }
  if (state.view === "jobs") {
    const shown = filteredJobs().length
    actions.push(h("span", { class: "muted", text: `${shown} of ${state.jobs.length} shown` }))
  }
  return actions
}

function rerenderView() {
  const config = VIEWS[state.view] ?? VIEWS.dashboard
  document.getElementById("view-title").textContent = config.title
  document.getElementById("view-sub").textContent = config.sub
  document.getElementById("view").replaceChildren(config.render())
  document.getElementById("view-actions").replaceChildren(...viewActions())
  for (const btn of document.querySelectorAll(".nav-item")) {
    btn.classList.toggle("active", btn.dataset.view === state.view)
  }
}

function show(view) {
  // A drawer left open across a view change would sit on top of the new view.
  closeDrawer()
  state.view = view
  location.hash = view
  rerenderView()
}

async function refresh() {
  try {
    await loadAll()
    rerenderView()
  } catch (e) {
    document.getElementById("view").replaceChildren(empty("Could not load workspace data", e.message))
  }
}

function initTheme() {
  const stored = localStorage.getItem("theme")
  const initial = stored ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
  document.documentElement.dataset.theme = initial
  document.getElementById("theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark"
    document.documentElement.dataset.theme = next
    localStorage.setItem("theme", next)
  })
}

function init() {
  initTheme()
  for (const btn of document.querySelectorAll(".nav-item")) {
    btn.addEventListener("click", () => show(btn.dataset.view))
  }
  document.getElementById("refresh").addEventListener("click", async () => {
    await refresh()
    toast("Reloaded from disk")
  })
  for (const el of document.querySelectorAll("[data-close]")) el.addEventListener("click", closeDrawer)
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer()
  })
  addEventListener("hashchange", () => {
    const view = location.hash.slice(1)
    if (VIEWS[view]) show(view)
  })
  const initialView = location.hash.slice(1)
  state.view = VIEWS[initialView] ? initialView : "dashboard"
  refresh()
}

init()
