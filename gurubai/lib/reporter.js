function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function severityOrder(sev) {
  const order = { Critical: 0, High: 1, Medium: 2, Low: 3, Info: 4 };
  return order[sev] ?? 5;
}

function renderMarkdown(run) {
  const badFindings = (run.results || [])
    .filter((r) => r.verdict === "Bad")
    .sort((a, b) => severityOrder(a.severity) - severityOrder(b.severity));

  const lines = [];
  lines.push(`# GuruBai Findings Report`);
  lines.push("");
  lines.push(`- **Endpoint:** \`${run.endpoint.method} ${run.endpoint.url}\``);
  lines.push(`- **Run ID:** \`${run.id}\``);
  lines.push(`- **Started:** ${run.startedAt}`);
  lines.push(`- **Finished:** ${run.finishedAt || "In progress"}`);
  lines.push(`- **Baseline:** HTTP ${run.baseline?.status ?? "N/A"} (${run.baseline?.durationMs ?? 0} ms)`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(`| Total Cases | Good | Bad | Red Alerts | Critical | High | Medium | Low |`);
  lines.push(`|---:|---:|---:|---:|---:|---:|---:|---:|`);
  const s = run.summary || {};
  const sev = s.bySeverity || {};
  lines.push(
    `| ${run.completedCases || 0} | ${s.good || 0} | ${s.bad || 0} | ${s.redAlerts || 0} | ${sev.Critical || 0} | ${sev.High || 0} | ${sev.Medium || 0} | ${sev.Low || 0} |`
  );
  lines.push("");

  // Coverage table
  if (run.coverage && run.coverage.fields.length > 0) {
    lines.push("## Key Coverage Matrix");
    lines.push("");
    const cats = run.coverage.categories;
    lines.push(`| Field | ${cats.join(" | ")} |`);
    lines.push(`|---|${cats.map(() => "---").join("|")}|`);
    for (const f of run.coverage.fields) {
      const cells = cats.map((c) => {
        const cell = run.coverage.matrix[f]?.[c];
        if (!cell || cell.total === 0) return "-";
        if (cell.redAlerts > 0) return `ALERT (${cell.redAlerts}/${cell.total})`;
        if (cell.bad > 0) return `BAD (${cell.bad}/${cell.total})`;
        return `OK (${cell.good}/${cell.total})`;
      });
      lines.push(`| \`${f}\` | ${cells.join(" | ")} |`);
    }
    lines.push("");
  }


  // Requirements Traceability
  if (Array.isArray(run.requirementsTraceability) && run.requirementsTraceability.length > 0) {
    lines.push("## Requirements Traceability");
    lines.push("");
    lines.push("| Req ID | Document & Location | Status | Passed / Failed | Quoted Requirement |");
    lines.push("|---|---|---|---:|---|");
    for (const rt of run.requirementsTraceability) {
      const loc = [rt.docName, rt.section, rt.page ? "p." + rt.page : rt.line ? "L." + rt.line : ""].filter(Boolean).join(" · ");
      const q = String(rt.quote || "").replace(/\|/g, "\\|").slice(0, 120);
      lines.push(`| \`${rt.reqId}\` | ${loc} | **${rt.status}** | ${rt.passed} / ${rt.failed} | ${q} |`);
    }
    lines.push("");
  }

  lines.push(`## Findings (${badFindings.length})`);
  lines.push("");
  if (badFindings.length === 0) {
    lines.push("No Bad findings were flagged in this run.");
  } else {
    for (const f of badFindings) {
      lines.push(`### [${f.severity.toUpperCase()}] ${f.label}`);
      lines.push("");
      lines.push(`- **Field:** \`${f.field}\``);
      lines.push(`- **Category:** \`${f.category}\``);
      lines.push(`- **Status:** HTTP ${f.response.status} (${f.response.durationMs} ms)`);
      lines.push(`- **Why it is bad:** ${f.reason}`);
      if (f.suggestedFix) lines.push(`- **Suggested fix:** ${f.suggestedFix}`);
      lines.push("");
      lines.push("**Request Body:**");
      lines.push("```json");
      lines.push(f.request.bodyText || "");
      lines.push("```");
      lines.push("");
      lines.push("**Response Body:**");
      lines.push("```json");
      lines.push(f.response.bodyText || "");
      lines.push("```");
      lines.push("");
    }
  }

  return lines.join("\n");
}

function renderHtml(run) {
  const badFindings = (run.results || [])
    .filter((r) => r.verdict === "Bad")
    .sort((a, b) => severityOrder(a.severity) - severityOrder(b.severity));
  const s = run.summary || {};
  const sev = s.bySeverity || {};

  let coverageHtml = "";
  if (run.coverage && run.coverage.fields.length > 0) {
    const cats = run.coverage.categories;
    coverageHtml = `
      <h2>Key Coverage Matrix</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Field</th>
              ${cats.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${run.coverage.fields
              .map((f) => {
                const cells = cats
                  .map((c) => {
                    const cell = run.coverage.matrix[f]?.[c];
                    if (!cell || cell.total === 0) return '<td class="muted">—</td>';
                    if (cell.redAlerts > 0) return `<td class="cell-alert">🔴 ${cell.redAlerts}/${cell.total}</td>`;
                    if (cell.bad > 0) return `<td class="cell-bad">⚠ ${cell.bad}/${cell.total}</td>`;
                    return `<td class="cell-good">✓ ${cell.good}/${cell.total}</td>`;
                  })
                  .join("");
                return `<tr><td><code>${escapeHtml(f)}</code></td>${cells}</tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }


  let traceHtml = "";
  if (Array.isArray(run.requirementsTraceability) && run.requirementsTraceability.length > 0) {
    traceHtml = `
      <h2>Requirements Traceability</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Req ID</th><th>Document &amp; Location</th><th>Status</th><th>Tests (Pass / Fail)</th><th>Requirement Quote</th></tr>
          </thead>
          <tbody>
            ${run.requirementsTraceability
              .map((rt) => {
                const loc = [rt.docName, rt.section, rt.page ? "p." + rt.page : rt.line ? "L." + rt.line : ""].filter(Boolean).join(" · ");
                const cls = rt.status === "Fail" ? "cell-alert" : "cell-good";
                const testList = rt.tests.map((t) => `<div>${t.verdict === "Good" ? "✓" : "🔴"} ${escapeHtml(t.label)} (HTTP ${t.status})</div>`).join("");
                return `<tr>
                  <td><code>${escapeHtml(rt.reqId)}</code></td>
                  <td>${escapeHtml(loc)}</td>
                  <td class="${cls}">${escapeHtml(rt.status)}</td>
                  <td style="white-space:normal;">${testList}</td>
                  <td style="white-space:normal;max-width:340px;">${escapeHtml(rt.quote)}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  const findingsHtml =
    badFindings.length === 0
      ? "<p>No Bad findings were flagged in this run.</p>"
      : badFindings
          .map(
            (f) => `
      <div class="finding sev-${escapeHtml(f.severity.toLowerCase())}">
        <div class="finding-head">
          <span class="badge badge-${escapeHtml(f.severity.toLowerCase())}">${escapeHtml(f.severity)}</span>
          <strong>${escapeHtml(f.label)}</strong>
          <span class="muted">HTTP ${f.response.status} · ${f.response.durationMs}ms</span>
        </div>
        <p class="reason">${escapeHtml(f.reason)}</p>
        <p class="meta"><strong>Field:</strong> <code>${escapeHtml(f.field)}</code> · <strong>Category:</strong> <code>${escapeHtml(f.category)}</code></p>
        ${f.suggestedFix ? `<p class="fix"><strong>Suggested fix:</strong> ${escapeHtml(f.suggestedFix)}</p>` : ""}
        <div class="code-grid">
          <div>
            <div class="code-label">Request (${escapeHtml(f.request.method)} ${escapeHtml(f.request.url)})</div>
            <pre>${escapeHtml(f.request.bodyText)}</pre>
          </div>
          <div>
            <div class="code-label">Response (HTTP ${f.response.status})</div>
            <pre>${escapeHtml(f.response.bodyText)}</pre>
          </div>
        </div>
      </div>
    `
          )
          .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>GuruBai Report — ${escapeHtml(run.name)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; background: #fff; margin: 0; padding: 32px; line-height: 1.5; }
    h1 { margin: 0 0 8px; font-size: 24px; }
    h2 { margin: 28px 0 12px; font-size: 18px; border-bottom: 1px solid #e5e7eb; padding-bottom: 6px; }
    .meta-bar { color: #4b5563; font-size: 13px; margin-bottom: 20px; }
    .stats { display: grid; grid-template-columns: repeat(6, minmax(100px, 1fr)); gap: 10px; margin: 16px 0; }
    .stat { border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px; }
    .stat .num { font-size: 22px; font-weight: 700; }
    .stat .lbl { font-size: 12px; color: #6b7280; }
    .stat.alert { border-color: #fca5a5; background: #fef2f2; color: #991b1b; }
    .stat.good { border-color: #86efac; background: #f0fdf4; color: #166534; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #e5e7eb; padding: 6px 8px; text-align: left; white-space: nowrap; }
    th { background: #f9fafb; }
    .cell-alert { background: #fef2f2; color: #b91c1c; font-weight: 600; }
    .cell-bad { background: #fffbeb; color: #b45309; font-weight: 600; }
    .cell-good { background: #f0fdf4; color: #15803d; }
    .muted { color: #6b7280; }
    .finding { border: 1px solid #e5e7eb; border-left: 4px solid #dc2626; border-radius: 8px; padding: 14px; margin-bottom: 14px; break-inside: avoid; }
    .finding.sev-critical { border-left-color: #991b1b; background: #fef2f2; }
    .finding.sev-high { border-left-color: #dc2626; }
    .finding.sev-medium { border-left-color: #d97706; }
    .finding-head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 6px; }
    .badge { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; color: #fff; background: #6b7280; }
    .badge-critical { background: #991b1b; }
    .badge-high { background: #dc2626; }
    .badge-medium { background: #d97706; }
    .badge-low { background: #2563eb; }
    .reason { font-weight: 600; margin: 6px 0; }
    .fix { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 8px 10px; font-size: 13px; }
    .code-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 10px; }
    .code-label { font-size: 11px; font-weight: 600; color: #4b5563; margin-bottom: 4px; }
    pre { margin: 0; background: #111827; color: #f3f4f6; padding: 10px; border-radius: 6px; font-size: 11px; overflow-x: auto; white-space: pre-wrap; word-break: break-word; max-height: 220px; }
    @media print {
      body { padding: 12px; }
      .no-print { display: none; }
      pre { background: #f3f4f6; color: #111827; border: 1px solid #d1d5db; max-height: none; }
    }
  </style>
</head>
<body>
  <div style="display:flex;justify-content:space-between;align-items:center;">
    <h1>GuruBai — Findings Report</h1>
    <button class="no-print" onclick="window.print()" style="padding:8px 14px;border-radius:6px;border:1px solid #d1d5db;background:#111827;color:#fff;cursor:pointer;">Print / Save as PDF</button>
  </div>
  <div class="meta-bar">
    <strong>Endpoint:</strong> <code>${escapeHtml(run.endpoint.method)} ${escapeHtml(run.endpoint.url)}</code> ·
    <strong>Run ID:</strong> <code>${escapeHtml(run.id)}</code> ·
    <strong>Baseline:</strong> HTTP ${run.baseline?.status ?? "N/A"} (${run.baseline?.durationMs ?? 0}ms) ·
    <strong>Date:</strong> ${escapeHtml(run.startedAt)}
  </div>
  <div class="stats">
    <div class="stat"><div class="num">${run.completedCases || 0}</div><div class="lbl">Total Cases</div></div>
    <div class="stat good"><div class="num">${s.good || 0}</div><div class="lbl">Good</div></div>
    <div class="stat alert"><div class="num">${s.redAlerts || 0}</div><div class="lbl">Red Alerts</div></div>
    <div class="stat"><div class="num">${sev.Critical || 0}</div><div class="lbl">Critical</div></div>
    <div class="stat"><div class="num">${sev.High || 0}</div><div class="lbl">High</div></div>
    <div class="stat"><div class="num">${sev.Medium || 0}</div><div class="lbl">Medium</div></div>
  </div>
  ${coverageHtml}
  ${traceHtml}
  <h2>Findings (${badFindings.length})</h2>
  ${findingsHtml}
</body>
</html>`;
}


function csvCell(v) {
  const s = String(v ?? "");
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function renderRequirementsCsv(reqData) {
  const headers = [
    "Test ID",
    "Req ID",
    "Document",
    "Section",
    "Page/Line",
    "Test Title",
    "Kind",
    "OWASP / Category",
    "Severity",
    "Mapped Field",
    "Mode",
    "Expected Result",
    "Status",
    "Notes",
    "Quoted Requirement",
  ];
  const rows = [headers.map(csvCell).join(",")];
  for (const t of reqData.tests || []) {
    const loc = t.page ? "p." + t.page : t.line ? "L." + t.line : "";
    rows.push(
      [
        t.id,
        t.reqId,
        t.docName,
        t.section,
        loc,
        t.title,
        t.kind,
        t.category,
        t.severity,
        t.mappedField || "",
        t.executable ? "Executable" : "Manual",
        t.expectedResult,
        t.manualStatus || "untested",
        t.notes || "",
        t.quote,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  return rows.join("\r\n") + "\r\n";
}

module.exports = {
  renderMarkdown,
  renderHtml,
  renderRequirementsCsv,
};
