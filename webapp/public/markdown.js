// Minimal markdown renderer for the upskill reports and profile sections.
//
// Deliberately small and dependency-free: it covers what the framework's own
// generated markdown uses (headings, lists, tables, code, links, emphasis,
// blockquotes, rules) and escapes everything else. All text is escaped before
// any tag is inserted, so a report containing raw HTML renders as text rather
// than running in the page.

function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

/** Inline spans, applied to already-escaped text. */
function inline(text) {
  return (
    escapeHtml(text)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
      // Only http(s) links become anchors; anything else stays literal text so a
      // javascript: URL in a data file cannot become a clickable link.
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  )
}

function renderTable(rows) {
  const cells = (line) =>
    line
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => c.trim())
  const head = cells(rows[0]).map((c) => `<th>${inline(c)}</th>`).join("")
  const bodyRows = rows
    .slice(2)
    .map((line) => `<tr>${cells(line).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
    .join("")
  return `<div class="table-scroll"><table><thead><tr>${head}</tr></thead><tbody>${bodyRows}</tbody></table></div>`
}

export function renderMarkdown(markdown) {
  const lines = String(markdown ?? "").split("\n")
  const out = []
  let list = null
  let paragraph = []

  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${inline(paragraph.join(" "))}</p>`)
      paragraph = []
    }
  }
  const flushList = () => {
    if (list) {
      out.push(`</${list}>`)
      list = null
    }
  }
  const flushAll = () => {
    flushParagraph()
    flushList()
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()

    if (trimmed.startsWith("```")) {
      flushAll()
      const code = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith("```")) code.push(lines[i++])
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`)
      continue
    }

    if (trimmed === "") {
      flushAll()
      continue
    }

    if (/^\|.*\|$/.test(trimmed) && /^\|[\s:|-]+\|$/.test((lines[i + 1] ?? "").trim())) {
      flushAll()
      const table = []
      while (i < lines.length && /^\|.*\|$/.test(lines[i].trim())) table.push(lines[i++].trim())
      i--
      out.push(renderTable(table))
      continue
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      flushAll()
      const level = Math.min(heading[1].length + 1, 6)
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      continue
    }

    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      flushAll()
      out.push("<hr>")
      continue
    }

    if (trimmed.startsWith("> ")) {
      flushAll()
      out.push(`<blockquote>${inline(trimmed.slice(2))}</blockquote>`)
      continue
    }

    const bullet = trimmed.match(/^[-*]\s+(.*)$/)
    const numbered = trimmed.match(/^\d+\.\s+(.*)$/)
    if (bullet || numbered) {
      flushParagraph()
      const wanted = bullet ? "ul" : "ol"
      if (list !== wanted) {
        flushList()
        out.push(`<${wanted}>`)
        list = wanted
      }
      // Task-list checkboxes from outcome.md render as symbols, not inputs.
      const raw = (bullet ?? numbered)[1]
      const task = raw.match(/^\[([ xX])\]\s*(.*)$/)
      const content = task ? `<span class="task">${task[1].trim() ? "✓" : "○"}</span> ${inline(task[2])}` : inline(raw)
      out.push(`<li>${content}</li>`)
      continue
    }

    flushList()
    paragraph.push(trimmed)
  }
  flushAll()
  return out.join("\n")
}
