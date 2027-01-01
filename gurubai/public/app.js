(function () {
  "use strict";

  const state = {
    version: null,
    meta: null,
    currentView: "import",
    currentImportTab: "openapi",
    endpoint: {
      name: "",
      method: "POST",
      url: "",
      headers: { "Content-Type": "application/json" },
      body: null,
    },
    fields: [], // [{ path, type, required }]
    successRules: [],
    failureRules: [],
    selectedCategories: new Set(),
    customPayloads: [],
    activeRunId: null,
    activeEventSource: null,
    currentRun: null,
    chatMessages: [],
    selectedCompareIds: new Set(),
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showStatus(el, ok, text) {
    el.className = "status-msg " + (ok ? "ok" : "err");
    el.textContent = text;
    el.classList.remove("hidden");
  }

  // --- Theme Toggle ---
  function initTheme() {
    const saved = localStorage.getItem("api-abuse-theme") || "light";
    document.documentElement.setAttribute("data-theme", saved);
    $("#theme-toggle").textContent = saved === "dark" ? "Light" : "Dark";
    $("#theme-toggle").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      const next = cur === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("api-abuse-theme", next);
      $("#theme-toggle").textContent = next === "dark" ? "Light" : "Dark";
    });
  }

  // --- Stale Tab Version Recovery (reload once on version mismatch) ---
  async function checkAppVersion() {
    try {
      const res = await fetch("/health", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (state.version && data.version && data.version !== state.version) {
        if (!sessionStorage.getItem("api-abuse-reloaded-for-" + data.version)) {
          sessionStorage.setItem("api-abuse-reloaded-for-" + data.version, "1");
          window.location.reload();
        }
      } else if (data.version) {
        state.version = data.version;
      }
    } catch {}
  }

  window.addEventListener("focus", checkAppVersion);

  // --- Navigation & Single-Form Autofocus ---
  function applyAutofocus() {
    requestAnimationFrame(() => {
      if (state.currentView === "ai-connect") {
        const el = $("#ai-base-url");
        if (el) el.focus();
      } else if (state.currentView === "import" && state.currentImportTab === "curl") {
        const el = $("#curl-input");
        if (el) el.focus();
      }
    });
  }

  function navigate(view) {
    state.currentView = view;
    $$(".view").forEach((v) => v.classList.add("hidden"));
    const target = $("#view-" + view);
    if (target) target.classList.remove("hidden");

    $$(".step-btn, .nav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view);
    });

    if (view === "history") loadHistory();
    if (view === "requirements") loadRequirementsData();
    if (view === "ai-connect") loadAiConfig();
    if (view === "import") loadProjects();

    applyAutofocus();
  }

  function switchImportTab(tab) {
    state.currentImportTab = tab;
    $$(".tab-btn[data-import-tab]").forEach((b) => b.classList.toggle("active", b.dataset.importTab === tab));
    $$(".import-tab").forEach((el) => el.classList.add("hidden"));
    const target = $("#import-tab-" + tab);
    if (target) target.classList.remove("hidden");
    applyAutofocus();
  }

  // --- Headers / Body Helpers ---
  function headersToText(obj) {
    return Object.entries(obj || {})
      .map(([k, v]) => k + ": " + v)
      .join("\n");
  }

  function parseHeadersText(text) {
    const out = {};
    for (const line of String(text || "").split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k) out[k] = v;
      }
    }
    return out;
  }

  function discoverFieldsClient(obj, prefix = "", depth = 0) {
    if (depth > 6 || obj === null || obj === undefined || typeof obj !== "object") return [];
    const out = [];
    if (Array.isArray(obj)) {
      if (obj.length > 0) {
        const p = prefix ? prefix + "[0]" : "[0]";
        const t = obj[0] === null ? "null" : Array.isArray(obj[0]) ? "array" : typeof obj[0];
        out.push({ path: p, type: t, required: false });
        out.push(...discoverFieldsClient(obj[0], p, depth + 1));
      }
      return out;
    }
    for (const [k, v] of Object.entries(obj)) {
      const p = prefix ? prefix + "." + k : k;
      const t = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
      out.push({ path: p, type: t, required: false });
      if (v && typeof v === "object") out.push(...discoverFieldsClient(v, p, depth + 1));
    }
    return out;
  }

  function loadEndpointIntoConfigure(ep, fieldsFromImport) {
    state.endpoint = {
      name: ep.name || ep.summary || (ep.method + " " + ep.url),
      method: (ep.method || "POST").toUpperCase(),
      url: ep.url || "",
      headers: ep.headers || { "Content-Type": "application/json" },
      body: ep.body !== undefined ? ep.body : null,
    };

    $("#cfg-method").value = state.endpoint.method;
    $("#cfg-url").value = state.endpoint.url;
    $("#cfg-headers").value = headersToText(state.endpoint.headers);
    $("#cfg-body").value = state.endpoint.body ? JSON.stringify(state.endpoint.body, null, 2) : "";
    $("#baseline-result").classList.add("hidden");

    const discovered = state.endpoint.body ? discoverFieldsClient(state.endpoint.body) : [];
    const importMap = new Map((fieldsFromImport || []).map((f) => [f.path, f]));
    state.fields = discovered.map((d) => ({
      path: d.path,
      type: d.type,
      required: importMap.has(d.path) ? Boolean(importMap.get(d.path).required) : false,
    }));

    renderFieldsTable();
    updateCfgReqTestsBanner();
    navigate("configure");
  }

  function renderFieldsTable() {
    const tbody = $("#fields-tbody");
    if (!state.fields.length) {
      tbody.innerHTML = '<tr><td colspan="3" class="muted">No JSON keys found yet. Add a JSON object body above and click "Refresh Fields from JSON".</td></tr>';
      return;
    }
    tbody.innerHTML = state.fields
      .map(
        (f, i) => `
      <tr>
        <td class="mono">${esc(f.path)}</td>
        <td><span class="badge badge-info">${esc(f.type)}</span></td>
        <td>
          <label style="display:inline-flex;align-items:center;gap:6px;margin:0;font-weight:500;cursor:pointer;">
            <input type="checkbox" data-field-idx="${i}" ${f.required ? "checked" : ""} style="width:auto;" />
            <span>${f.required ? "Mandatory" : "Optional"}</span>
          </label>
        </td>
      </tr>
    `
      )
      .join("");

    tbody.querySelectorAll("input[data-field-idx]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const idx = Number(cb.dataset.fieldIdx);
        state.fields[idx].required = cb.checked;
        cb.nextElementSibling.textContent = cb.checked ? "Mandatory" : "Optional";
      });
    });
  }

  // --- Categories ---
  function renderCategories() {
    const cats = state.meta?.categories || [];
    const structEl = $("#cats-structure");
    const naughtyEl = $("#cats-naughty");
    structEl.innerHTML = "";
    naughtyEl.innerHTML = "";

    for (const c of cats) {
      const card = document.createElement("label");
      card.className = "cat-card";
      card.innerHTML = `
        <input type="checkbox" value="${esc(c.id)}" ${state.selectedCategories.has(c.id) ? "checked" : ""} />
        <div>
          <div class="cat-name">${esc(c.label)}</div>
          <div class="cat-desc">${esc(c.description)}</div>
        </div>
      `;
      card.querySelector("input").addEventListener("change", (e) => {
        if (e.target.checked) state.selectedCategories.add(c.id);
        else state.selectedCategories.delete(c.id);
      });
      if (c.group === "Structure & Contract") structEl.appendChild(card);
      else naughtyEl.appendChild(card);
    }
  }

  // --- Custom Assertions ---
  function renderRuleList(kind) {
    const list = kind === "success" ? state.successRules : state.failureRules;
    const el = kind === "success" ? $("#success-rules-list") : $("#failure-rules-list");
    if (!list.length) {
      el.className = "muted";
      el.textContent = kind === "success" ? "Using default: HTTP 200–299" : "Using default: HTTP 400–499";
      return;
    }
    el.className = "";
    el.innerHTML = list
      .map(
        (r, i) => `
      <div class="row mb-1" style="border:1px solid var(--border);padding:6px;border-radius:8px;">
        <select data-rule-kind="${kind}" data-rule-idx="${i}" data-rule-prop="type" style="width:155px;">
          <option value="status_range" ${r.type === "status_range" ? "selected" : ""}>Status Range</option>
          <option value="body_contains" ${r.type === "body_contains" ? "selected" : ""}>Body Contains</option>
          <option value="body_not_contains" ${r.type === "body_not_contains" ? "selected" : ""}>Body Not Contains</option>
          <option value="json_path_exists" ${r.type === "json_path_exists" ? "selected" : ""}>JSONPath Exists</option>
          <option value="json_path_equals" ${r.type === "json_path_equals" ? "selected" : ""}>JSONPath Equals</option>
          <option value="max_time_ms" ${r.type === "max_time_ms" ? "selected" : ""}>Max Time (ms)</option>
          <option value="header_contains" ${r.type === "header_contains" ? "selected" : ""}>Header Contains</option>
        </select>
        ${
          r.type === "status_range"
            ? `<input type="number" data-rule-kind="${kind}" data-rule-idx="${i}" data-rule-prop="min" value="${esc(r.min ?? 200)}" style="width:76px;" />
               <span>to</span>
               <input type="number" data-rule-kind="${kind}" data-rule-idx="${i}" data-rule-prop="max" value="${esc(r.max ?? 299)}" style="width:76px;" />`
            : r.type === "json_path_equals"
              ? `<input type="text" placeholder="$.ok" data-rule-kind="${kind}" data-rule-idx="${i}" data-rule-prop="path" value="${esc(r.path || "")}" style="width:110px;" />
                 <input type="text" placeholder="true" data-rule-kind="${kind}" data-rule-idx="${i}" data-rule-prop="value" value="${esc(r.value || "")}" style="flex:1;" />`
              : r.type === "json_path_exists"
                ? `<input type="text" placeholder="$.user.id" data-rule-kind="${kind}" data-rule-idx="${i}" data-rule-prop="path" value="${esc(r.path || "")}" style="flex:1;" />`
                : r.type === "header_contains"
                  ? `<input type="text" placeholder="content-type" data-rule-kind="${kind}" data-rule-idx="${i}" data-rule-prop="header" value="${esc(r.header || "")}" style="width:120px;" />
                     <input type="text" placeholder="json" data-rule-kind="${kind}" data-rule-idx="${i}" data-rule-prop="value" value="${esc(r.value || "")}" style="flex:1;" />`
                  : `<input type="text" placeholder="value" data-rule-kind="${kind}" data-rule-idx="${i}" data-rule-prop="value" value="${esc(r.value || "")}" style="flex:1;" />`
        }
        <button class="btn btn-sm" data-del-rule="${kind}:${i}">✕</button>
      </div>
    `
      )
      .join("");

    el.querySelectorAll("[data-rule-prop]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const arr = inp.dataset.ruleKind === "success" ? state.successRules : state.failureRules;
        const idx = Number(inp.dataset.ruleIdx);
        arr[idx][inp.dataset.ruleProp] = inp.value;
        if (inp.dataset.ruleProp === "type") renderRuleList(inp.dataset.ruleKind);
      });
    });

    el.querySelectorAll("[data-del-rule]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [k, idx] = btn.dataset.delRule.split(":");
        const arr = k === "success" ? state.successRules : state.failureRules;
        arr.splice(Number(idx), 1);
        renderRuleList(k);
      });
    });
  }

  // --- Custom Payloads ---
  function renderCustomPayloads() {
    $("#custom-payload-count").textContent = String(state.customPayloads.length);
    const el = $("#custom-payloads-list");
    if (!state.customPayloads.length) {
      el.className = "muted";
      el.textContent = "None added yet. You can add them here or with 1 click from AI Research Chat.";
      return;
    }
    el.className = "";
    el.innerHTML = state.customPayloads
      .map(
        (cp, i) => `
      <div class="row mb-1" style="border:1px solid var(--border);padding:6px 8px;border-radius:8px;">
        <input type="text" placeholder="field path or *" value="${esc(cp.field || "*")}" data-cp-idx="${i}" data-cp-prop="field" style="width:140px;" />
        <input type="text" placeholder="Label" value="${esc(cp.label || "")}" data-cp-idx="${i}" data-cp-prop="label" style="width:170px;" />
        <input type="text" placeholder="Payload value" value="${esc(typeof cp.value === "string" ? cp.value : JSON.stringify(cp.value))}" data-cp-idx="${i}" data-cp-prop="value" style="flex:1;" />
        <button class="btn btn-sm" data-del-cp="${i}">✕</button>
      </div>
    `
      )
      .join("");

    el.querySelectorAll("[data-cp-prop]").forEach((inp) => {
      inp.addEventListener("change", () => {
        state.customPayloads[Number(inp.dataset.cpIdx)][inp.dataset.cpProp] = inp.value;
      });
    });
    el.querySelectorAll("[data-del-cp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.customPayloads.splice(Number(btn.dataset.delCp), 1);
        renderCustomPayloads();
      });
    });
  }

  // --- OpenAPI Import ---
  async function importOpenApi(payload, autoPickFirst = false) {
    const statusEl = $("#openapi-status");
    const opsEl = $("#openapi-ops");
    opsEl.classList.add("hidden");
    showStatus(statusEl, true, "Parsing OpenAPI specification...");
    try {
      const res = await fetch("/api/import/openapi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showStatus(statusEl, false, data.error || "Failed to import OpenAPI spec.");
        return;
      }
      if (!data.operations || !data.operations.length) {
        showStatus(statusEl, false, "No operations found in that OpenAPI spec.");
        return;
      }
      showStatus(statusEl, true, `Imported "${data.title}" (${data.operations.length} operations). Pick one below:`);
      opsEl.innerHTML = data.operations
        .map(
          (op, idx) => `
        <div class="op-item" data-op-idx="${idx}">
          <div class="row">
            <span class="badge badge-method">${esc(op.method)}</span>
            <strong class="mono">${esc(op.path)}</strong>
            <span class="muted">${esc(op.summary)}</span>
          </div>
          <button class="btn btn-sm btn-primary">Select →</button>
        </div>
      `
        )
        .join("");
      opsEl.classList.remove("hidden");
      opsEl.querySelectorAll(".op-item").forEach((item) => {
        item.addEventListener("click", () => {
          const op = data.operations[Number(item.dataset.opIdx)];
          loadEndpointIntoConfigure(op, op.fields);
        });
      });

      if (autoPickFirst) {
        loadEndpointIntoConfigure(data.operations[0], data.operations[0].fields);
      }
    } catch (err) {
      showStatus(statusEl, false, "Import error: " + err.message);
    }
  }

  // --- Saved Projects ---
  async function loadProjects() {
    try {
      const res = await fetch("/api/projects");
      const data = await res.json();
      const el = $("#saved-projects-list");
      if (!data.projects || !data.projects.length) {
        el.className = "muted";
        el.textContent = "No saved endpoints yet.";
        return;
      }
      el.className = "op-list";
      el.innerHTML = data.projects
        .map(
          (p) => `
        <div class="op-item">
          <div class="row">
            <span class="badge badge-method">${esc(p.method)}</span>
            <strong class="mono">${esc(p.url)}</strong>
          </div>
          <div class="row">
            <button class="btn btn-sm btn-primary" data-load-proj="${esc(p.id)}">Load</button>
            <button class="btn btn-sm" data-del-proj="${esc(p.id)}">Delete</button>
          </div>
        </div>
      `
        )
        .join("");
      el.querySelectorAll("[data-load-proj]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const proj = data.projects.find((x) => x.id === btn.dataset.loadProj);
          if (proj) loadEndpointIntoConfigure(proj, proj.fields);
        });
      });
      el.querySelectorAll("[data-del-proj]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await fetch("/api/projects/" + encodeURIComponent(btn.dataset.delProj), { method: "DELETE" });
          loadProjects();

        });
      });
    } catch {}
  }

  // --- Baseline & Fuzz Runner ---
  function readConfigureForm() {
    const method = $("#cfg-method").value;
    const url = $("#cfg-url").value.trim();
    const headers = parseHeadersText($("#cfg-headers").value);
    const bodyText = $("#cfg-body").value.trim();
    let body = null;
    if (bodyText) {
      body = JSON.parse(bodyText);
    }
    return { method, url, headers, body };
  }

  async function sendBaseline() {
    const box = $("#baseline-result");
    box.classList.remove("hidden");
    box.innerHTML = '<div class="muted">Sending baseline request through local proxy...</div>';
    try {
      const ep = readConfigureForm();
      const res = await fetch("/api/baseline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...ep,
          timeoutMs: Number($("#opt-timeout").value) || 10000,
          ignoreTls: $("#opt-ignore-tls").checked,
        }),
      });
      const data = await res.json();
      const r = data.response;
      if (r.error) {
        box.innerHTML = `<div class="status-msg err">Baseline failed: ${esc(r.error)}</div>`;
        return;
      }
      const okClass = r.status >= 200 && r.status < 300 ? "badge-good" : "badge-bad";
      box.innerHTML = `
        <div class="row mb-1">
          <strong>Baseline Response:</strong>
          <span class="badge ${okClass}">HTTP ${r.status}</span>
          <span class="muted">${r.durationMs} ms</span>
        </div>
        <pre class="code-block">${esc(r.bodyText.slice(0, 2000))}</pre>
      `;
    } catch (err) {
      box.innerHTML = `<div class="status-msg err">Invalid JSON or request error: ${esc(err.message)}</div>`;
    }
  }

  async function startRun() {
    const errEl = $("#cfg-error");
    errEl.classList.add("hidden");
    let ep;
    try {
      ep = readConfigureForm();
    } catch (err) {
      showStatus(errEl, false, "Request body must be valid JSON: " + err.message);
      return;
    }
    if (!ep.url) {
      showStatus(errEl, false, "Please enter a Target URL.");
      return;
    }
    if (!ep.body || typeof ep.body !== "object") {
      showStatus(errEl, false, "A JSON object request body is required for key fuzzing.");
      return;
    }
    const categories = Array.from(state.selectedCategories);
    if (!categories.length) {
      showStatus(errEl, false, "Select at least one fuzzing category.");
      return;
    }

    const res = await fetch("/api/runs/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: ep.method + " " + ep.url,
        ...ep,
        fields: state.fields,
        categories,
        customPayloads: state.customPayloads,
        requirementTests: $("#opt-include-req-tests")?.checked ? (state.reqData.tests || []).filter((t) => t.executable && t.mappedField) : [],
        assertions: {
          successRules: state.successRules,
          failureRules: state.failureRules,
        },
        options: {
          concurrency: Number($("#opt-concurrency").value) || 3,
          delayMs: Number($("#opt-delay").value) || 0,
          timeoutMs: Number($("#opt-timeout").value) || 10000,
          ignoreTls: $("#opt-ignore-tls").checked,
        },
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      showStatus(errEl, false, data.error || "Could not start fuzz run.");
      return;
    }

    state.activeRunId = data.runId;
    state.currentRun = {
      id: data.runId,
      name: ep.method + " " + ep.url,
      endpoint: ep,
      status: "running",
      totalCases: data.totalCases,
      completedCases: 0,
      baseline: null,
      summary: { total: data.totalCases, good: 0, bad: 0, redAlerts: 0 },
      results: [],
      coverage: null,
    };

    navigate("report");
    renderReportHeader();
    $("#btn-stop-run").classList.remove("hidden");
    $("#coverage-card").classList.add("hidden");
    $("#findings-container").innerHTML = '<div class="muted">Running fuzz cases...</div>';

    if (state.activeEventSource) state.activeEventSource.close();
    const es = new EventSource("/api/runs/" + encodeURIComponent(data.runId) + "/stream");
    state.activeEventSource = es;

    es.onmessage = (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.type === "snapshot") {
        state.currentRun.completedCases = msg.completed;
        state.currentRun.totalCases = msg.total;
        state.currentRun.summary = msg.summary;
        state.currentRun.baseline = msg.baseline;
        state.currentRun.results = msg.results || [];
        renderReportHeader();
        renderFindings();
      } else if (msg.type === "baseline") {
        state.currentRun.baseline = msg.baseline;
        renderReportHeader();
      } else if (msg.type === "result") {
        state.currentRun.completedCases = msg.completed;
        state.currentRun.totalCases = msg.total;
        state.currentRun.summary = msg.summary;
        state.currentRun.results.push(msg.result);
        renderReportHeader();
        renderFindings();
      } else if (msg.type === "done") {
        state.currentRun = msg.run;
        state.activeRunId = null;
        es.close();
        $("#btn-stop-run").classList.add("hidden");
        renderReportHeader();
        renderCoverage();
        renderTraceability();
        renderFindings();
      } else if (msg.type === "error") {
        es.close();
        $("#btn-stop-run").classList.add("hidden");
      }
    };
  }

  function renderReportHeader() {
    const r = state.currentRun;
    if (!r) return;
    $("#report-title").textContent = "3. Report — " + (r.name || r.id);
    $("#report-subtitle").textContent = `Run ${r.id} · Status: ${r.status.toUpperCase()}`;
    const pct = r.totalCases > 0 ? Math.round((r.completedCases / r.totalCases) * 100) : 0;
    $("#run-progress-bar").style.width = pct + "%";
    $("#stat-total").textContent = `${r.completedCases} / ${r.totalCases}`;
    $("#stat-good").textContent = String(r.summary?.good || 0);
    $("#stat-bad").textContent = String(r.summary?.bad || 0);
    $("#stat-alerts").textContent = String(r.summary?.redAlerts || 0);
    $("#stat-baseline").textContent = r.baseline ? `HTTP ${r.baseline.status} (${r.baseline.durationMs}ms)` : "…";

    const canExport = r.status !== "running" && r.id;
    $("#btn-export-html").disabled = !canExport;
    $("#btn-export-md").disabled = !canExport;
    $("#btn-export-json").disabled = !canExport;
    $("#btn-ask-ai-report").disabled = !r.id;
  }

  function renderCoverage() {
    const cov = state.currentRun?.coverage;
    if (!cov || !cov.fields?.length) {
      $("#coverage-card").classList.add("hidden");
      return;
    }
    $("#coverage-card").classList.remove("hidden");
    const cats = cov.categories;
    const html = `
      <table>
        <thead>
          <tr><th>Key Path</th>${cats.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>
        </thead>
        <tbody>
          ${cov.fields
            .map((f) => {
              const cells = cats
                .map((c) => {
                  const cell = cov.matrix[f]?.[c];
                  if (!cell || cell.total === 0) return '<td class="muted">—</td>';
                  if (cell.redAlerts > 0) return `<td class="cell-alert">🔴 ${cell.redAlerts}/${cell.total}</td>`;
                  if (cell.bad > 0) return `<td class="cell-bad">⚠ ${cell.bad}/${cell.total}</td>`;
                  return `<td class="cell-good">✓ ${cell.good}/${cell.total}</td>`;
                })
                .join("");
              return `<tr><td class="mono">${esc(f)}</td>${cells}</tr>`;
            })
            .join("")}
        </tbody>
      </table>
    `;
    $("#coverage-table-wrap").innerHTML = html;
  }

  function sevRank(s) {
    return { Critical: 0, High: 1, Medium: 2, Low: 3, Info: 4 }[s] ?? 5;
  }

  function renderFindingCard(r) {
    const cls = r.redAlert ? "is-alert" : r.verdict === "Good" ? "is-good" : "";
    const badgeCls = r.verdict === "Good" ? "badge-good" : "badge-" + String(r.severity || "high").toLowerCase();
    return `
      <details class="finding-card ${cls}" ${r.redAlert && r.severity === "Critical" ? "open" : ""}>
        <summary class="finding-summary">
          <div class="row">
            <span class="badge ${badgeCls}">${r.redAlert ? "RED ALERT · " + esc(r.severity) : esc(r.verdict)}</span>
            <strong>${esc(r.label)}</strong>
            <span class="mono muted">${esc(r.field)}</span>
          </div>
          <div class="row">
            <span class="badge badge-info">HTTP ${r.response?.status ?? 0}</span>
            <span class="muted">${r.response?.durationMs ?? 0}ms</span>
          </div>
        </summary>
        <div class="mt-2">
          <div><strong>Reason:</strong> ${esc(r.reason)}</div>
          ${r.suggestedFix ? `<div class="mt-1"><strong>Suggested Fix:</strong> ${esc(r.suggestedFix)}</div>` : ""}
          <div class="grid-2 mt-2">
            <div>
              <div class="hint"><strong>Request Body</strong> (${esc(r.request?.method)} ${esc(r.request?.url)})</div>
              <pre class="code-block">${esc(r.request?.bodyText || "")}</pre>
            </div>
            <div>
              <div class="hint"><strong>Response Body</strong> (HTTP ${r.response?.status ?? 0})</div>
              <pre class="code-block">${esc(r.response?.bodyText || r.response?.error || "")}</pre>
            </div>
          </div>
        </div>
      </details>
    `;
  }

  function renderFindings() {
    const container = $("#findings-container");
    const all = state.currentRun?.results || [];
    const filter = $("#filter-verdict").value;
    const groupBy = $("#group-by").value;

    let filtered = all.filter((r) => {
      if (filter === "alerts") return r.redAlert;
      if (filter === "bad") return r.verdict === "Bad";
      if (filter === "good") return r.verdict === "Good";
      return true;
    });

    filtered = filtered.slice().sort((a, b) => {
      if (a.redAlert !== b.redAlert) return a.redAlert ? -1 : 1;
      return sevRank(a.severity) - sevRank(b.severity);
    });

    if (!filtered.length) {
      container.innerHTML = '<div class="muted">No test cases match this filter.</div>';
      return;
    }

    if (groupBy === "flat") {
      container.innerHTML = filtered.slice(0, 200).map(renderFindingCard).join("");
      return;
    }

    const groups = new Map();
    for (const r of filtered) {
      const key = groupBy === "field" ? r.field : r.category;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }

    let html = "";
    for (const [gKey, items] of groups.entries()) {
      const alerts = items.filter((x) => x.redAlert).length;
      html += `<h3 style="margin:14px 0 8px;font-size:14px;"><code>${esc(gKey)}</code> <span class="muted">(${items.length} cases, ${alerts} red alerts)</span></h3>`;
      html += items.slice(0, 60).map(renderFindingCard).join("");
    }
    container.innerHTML = html;
  }

  // --- History & Compare ---
  async function loadHistory() {
    state.selectedCompareIds.clear();
    $("#btn-compare-runs").disabled = true;
    $("#compare-result").classList.add("hidden");
    const res = await fetch("/api/runs");
    const data = await res.json();
    const tbody = $("#history-tbody");
    if (!data.runs || !data.runs.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted">No past runs saved yet.</td></tr>';
      return;
    }
    tbody.innerHTML = data.runs
      .map(
        (r) => `
      <tr>
        <td><input type="checkbox" data-cmp-id="${esc(r.id)}" style="width:auto;" /></td>
        <td class="mono">${esc(r.method)} ${esc(r.url)}</td>
        <td class="muted">${esc(new Date(r.startedAt).toLocaleString())}</td>
        <td>${r.completedCases}/${r.totalCases}</td>
        <td><span class="badge badge-good">${r.summary?.good || 0}</span></td>
        <td><span class="badge ${(r.summary?.redAlerts || 0) > 0 ? "badge-bad" : "badge-info"}">${r.summary?.redAlerts || 0}</span></td>
        <td class="row">
          <button class="btn btn-sm btn-primary" data-open-run="${esc(r.id)}">Open</button>
          <button class="btn btn-sm" data-del-run="${esc(r.id)}">Delete</button>
        </td>
      </tr>
    `
      )
      .join("");

    tbody.querySelectorAll("[data-cmp-id]").forEach((cb) => {
      cb.addEventListener("change", () => {
        if (cb.checked) state.selectedCompareIds.add(cb.dataset.cmpId);
        else state.selectedCompareIds.delete(cb.dataset.cmpId);
        $("#btn-compare-runs").disabled = state.selectedCompareIds.size !== 2;
      });
    });

    tbody.querySelectorAll("[data-open-run]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const rr = await fetch("/api/runs/" + encodeURIComponent(btn.dataset.openRun));
        const d = await rr.json();
        if (d.run) {
          state.currentRun = d.run;
          navigate("report");
          renderReportHeader();
          renderCoverage();
          renderTraceability();
          renderFindings();
        }
      });
    });

    tbody.querySelectorAll("[data-del-run]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await fetch("/api/runs/" + encodeURIComponent(btn.dataset.delRun), { method: "DELETE" });
        loadHistory();
      });
    });
  }

  async function compareSelectedRuns() {
    const ids = Array.from(state.selectedCompareIds);
    if (ids.length !== 2) return;
    const [r1, r2] = await Promise.all(ids.map((id) => fetch("/api/runs/" + encodeURIComponent(id)).then((r) => r.json())));
    const a = r1.run;
    const b = r2.run;
    const diffAlerts = (a.summary?.redAlerts || 0) - (b.summary?.redAlerts || 0);
    const el = $("#compare-result");
    el.classList.remove("hidden");
    el.innerHTML = `
      <div class="card" style="background:var(--surface-2);margin:0;">
        <strong>Comparison:</strong> <code>${esc(a.id)}</code> vs <code>${esc(b.id)}</code>
        <div class="row mt-1">
          <span>Run A Red Alerts: <strong>${a.summary?.redAlerts || 0}</strong> (Good: ${a.summary?.good || 0})</span>
          <span>·</span>
          <span>Run B Red Alerts: <strong>${b.summary?.redAlerts || 0}</strong> (Good: ${b.summary?.good || 0})</span>
          <span>·</span>
          <span>Delta: <strong>${diffAlerts >= 0 ? "+" + diffAlerts : diffAlerts}</strong></span>
        </div>
      </div>
    `;
  }

  // --- AI Connect & Research Chat ---
  const AI_PRESETS = {
    ollama: { baseUrl: "http://localhost:11434/v1", model: "gemma4:e2b" },
    lmstudio: { baseUrl: "http://localhost:1234/v1", model: "local-model" },
    openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
    xai: { baseUrl: "https://api.x.ai/v1", model: "grok-3-mini" },
    openrouter: { baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  };

  async function loadAiConfig() {
    try {
      const res = await fetch("/api/ai/config");
      const data = await res.json();
      const c = data.config || {};
      $("#ai-base-url").value = c.baseUrl || "";
      $("#ai-model").value = c.model || "";
      $("#ai-api-key").value = "";
      $("#ai-key-badge").textContent = c.hasApiKey ? `(Saved: ${c.maskedApiKey})` : "(No key saved)";
    } catch {}
  }

  function extractPayloadBlocks(text) {
    const blocks = [];
    const rx = /```payloads\s*([\s\S]*?)```/g;
    let m;
    while ((m = rx.exec(text)) !== null) {
      try {
        const parsed = JSON.parse(m[1].trim());
        if (Array.isArray(parsed)) blocks.push(...parsed);
      } catch {}
    }
    return blocks;
  }

  function appendChatBubble(role, text) {
    const box = $("#chat-messages");
    const div = document.createElement("div");
    div.className = "chat-msg " + role;
    div.textContent = text;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    return div;
  }

  function attachPayloadButtons(bubble, fullText) {
    const payloads = extractPayloadBlocks(fullText);
    if (!payloads.length) return;
    const bar = document.createElement("div");
    bar.className = "row mt-2";
    const btn = document.createElement("button");
    btn.className = "btn btn-sm btn-primary";
    btn.textContent = `+ Add ${payloads.length} Suggested Payload(s) to Fuzz Run`;
    btn.addEventListener("click", () => {
      for (const p of payloads) {
        state.customPayloads.push({
          field: p.field || "*",
          label: p.label || "AI-suggested payload",
          value: p.value,
          expectReject: p.expectReject !== false,
        });
      }
      renderCustomPayloads();
      btn.textContent = "✓ Added to Step 2 Custom Payloads";
      btn.disabled = true;
    });
    bar.appendChild(btn);
    bubble.appendChild(bar);
  }

  async function sendChatMessage(promptText) {
    const text = (promptText ?? $("#chat-input").value).trim();
    if (!text) return;
    $("#chat-input").value = "";
    state.chatMessages.push({ role: "user", content: text });
    appendChatBubble("user", text);

    const assistantBubble = appendChatBubble("assistant", "…");
    let accumulated = "";

    let context = null;
    if ($("#chat-include-ctx").checked) {
      context = {
        endpoint: state.endpoint,
        fields: state.fields,
        latestRunSummary: state.currentRun
          ? {
              id: state.currentRun.id,
              summary: state.currentRun.summary,
              topFindings: (state.currentRun.results || [])
                .filter((r) => r.redAlert)
                .slice(0, 8)
                .map((r) => ({ field: r.field, category: r.category, severity: r.severity, reason: r.reason })),
            }
          : null,
      };
    }

    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: state.chatMessages, context }),
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || "";
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data:")) continue;
          try {
            const evt = JSON.parse(t.slice(5).trim());
            if (evt.type === "delta") {
              accumulated += evt.content;
              assistantBubble.textContent = accumulated;
              $("#chat-messages").scrollTop = $("#chat-messages").scrollHeight;
            } else if (evt.type === "error") {
              accumulated += (accumulated ? "\n\n" : "") + "Error: " + evt.error;
              assistantBubble.textContent = accumulated;
            }
          } catch {}
        }
      }

      if (!accumulated) assistantBubble.textContent = "(Empty response from AI endpoint)";
      state.chatMessages.push({ role: "assistant", content: accumulated });
      attachPayloadButtons(assistantBubble, accumulated);
    } catch (err) {
      assistantBubble.textContent = "Chat request failed: " + err.message;
    }
  }


  // --- Requirements -> Tests State & Controller ---
  state.reqData = { docs: [], requirements: [], tests: [], samples: [] };
  state.activeReqDocId = null;
  state.selectedReqId = null;

  async function loadRequirementsData() {
    try {
      const res = await fetch("/api/requirements");
      const data = await res.json();
      state.reqData = data;
      if (!state.activeReqDocId && data.docs.length > 0) {
        state.activeReqDocId = data.docs[0].id;
      } else if (state.activeReqDocId && !data.docs.some((d) => d.id === state.activeReqDocId)) {
        state.activeReqDocId = data.docs[0]?.id || null;
      }
      renderSampleDropdown();
      renderRequirementsView();
      updateCfgReqTestsBanner();
    } catch {}
  }

  function renderSampleDropdown() {
    const sel = $("#req-sample-select");
    if (!sel) return;
    const samples = state.reqData.samples || [];
    sel.innerHTML = '<option value="">Load Sample Spec…</option>' + samples.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  }

  function getLastRunStatusForTest(testId) {
    const results = state.currentRun?.results || [];
    const hit = results.find((r) => r.reqTrace?.testId === testId);
    if (!hit) return null;
    return hit.verdict === "Good" ? "pass" : "fail";
  }

  function updateCfgReqTestsBanner() {
    const execTests = (state.reqData.tests || []).filter((t) => t.executable && t.mappedField);
    const card = $("#cfg-req-tests-card");
    if (!card) return;
    if (execTests.length > 0) {
      card.classList.remove("hidden");
      $("#cfg-req-tests-count").textContent = String(execTests.length);
    } else {
      card.classList.add("hidden");
    }
  }

  function renderRequirementsView() {
    const { docs, requirements, tests } = state.reqData;
    const docReqs = state.activeReqDocId ? requirements.filter((r) => r.docId === state.activeReqDocId) : requirements;
    const docTests = state.activeReqDocId ? tests.filter((t) => t.docId === state.activeReqDocId) : tests;

    const reqsWithTests = new Set(docTests.map((t) => t.reqId)).size;
    const execCount = docTests.filter((t) => t.executable).length;
    const manualCount = docTests.length - execCount;
    let passCount = 0;
    let failCount = 0;
    for (const t of docTests) {
      const autoRes = getLastRunStatusForTest(t.id);
      const st = autoRes || t.manualStatus;
      if (st === "pass") passCount++;
      else if (st === "fail") failCount++;
    }

    $("#req-stat-total").textContent = String(docReqs.length);
    $("#req-stat-covered").textContent = `${reqsWithTests} / ${docReqs.length}`;
    $("#req-stat-exec").textContent = String(execCount);
    $("#req-stat-manual").textContent = String(manualCount);
    $("#req-stat-pass").textContent = String(passCount);
    $("#req-stat-fail").textContent = String(failCount);

    const tabsEl = $("#req-doc-tabs");
    if (!docs.length) {
      tabsEl.innerHTML = "";
    } else {
      tabsEl.innerHTML = docs
        .map(
          (d) => `
        <span class="chip" style="${d.id === state.activeReqDocId ? "border-color:var(--primary);color:var(--primary);font-weight:700;" : ""}" data-req-doc-tab="${esc(d.id)}">
          ${esc(d.name)} (${d.format.toUpperCase()})
          <button type="button" data-del-req-doc="${esc(d.id)}" style="border:none;background:transparent;cursor:pointer;margin-left:4px;padding:0 2px;" title="Remove document">✕</button>
        </span>
      `
        )
        .join("");
      tabsEl.querySelectorAll("[data-req-doc-tab]").forEach((chip) => {
        chip.addEventListener("click", (e) => {
          if (e.target.dataset.delReqDoc) return;
          state.activeReqDocId = chip.dataset.reqDocTab;
          state.selectedReqId = null;
          renderRequirementsView();
        });
      });
      tabsEl.querySelectorAll("[data-del-req-doc]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await fetch("/api/requirements/docs/" + encodeURIComponent(btn.dataset.delReqDoc), { method: "DELETE" });
          await loadRequirementsData();
        });
      });
    }

    const docPane = $("#req-doc-pane");
    const activeDoc = docs.find((d) => d.id === state.activeReqDocId);
    if (!activeDoc) {
      docPane.innerHTML = '<div class="muted">Upload a document or pick a sample spec above to see highlighted testable requirements here.</div>';
    } else {
      const reqsByBlock = new Map();
      for (const r of docReqs) {
        if (!reqsByBlock.has(r.blockId)) reqsByBlock.set(r.blockId, []);
        reqsByBlock.get(r.blockId).push(r);
      }
      const warnHtml = activeDoc.warning ? `<div class="status-msg err mb-2">${esc(activeDoc.warning)}</div>` : "";
      docPane.innerHTML =
        warnHtml +
        (activeDoc.blocks || [])
          .map((b) => {
            const linked = reqsByBlock.get(b.id) || [];
            const isSel = linked.some((r) => r.reqId === state.selectedReqId);
            const loc = b.page ? `p.${b.page}` : b.line ? `L.${b.line}` : "";
            const badges = linked.map((r) => `<span class="badge badge-medium">${esc(r.reqId)}</span>`).join(" ");
            return `
            <div class="doc-block ${b.type === "heading" ? "is-heading" : ""} ${linked.length ? "has-req" : ""} ${isSel ? "is-selected" : ""}" data-block-id="${esc(b.id)}" data-first-req="${esc(linked[0]?.reqId || "")}">
              <div class="row" style="justify-content:space-between;margin-bottom:2px;">
                <div>${badges}</div>
                <span class="muted" style="font-size:11px;">${esc(loc)}</span>
              </div>
              <div>${esc(b.text)}</div>
            </div>
          `;
          })
          .join("");

      docPane.querySelectorAll(".doc-block.has-req").forEach((el) => {
        el.addEventListener("click", () => {
          const rid = el.dataset.firstReq;
          state.selectedReqId = state.selectedReqId === rid ? null : rid;
          renderRequirementsView();
          const targetTest = $("#req-tests-list .req-test-card.is-linked");
          if (targetTest) targetTest.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
      });
    }

    const filter = $("#req-test-filter").value;
    let visible = docTests.filter((t) => {
      if (filter === "exec") return t.executable;
      if (filter === "manual") return !t.executable;
      return true;
    });
    $("#req-tests-heading").textContent = `Generated Tests (${visible.length})`;
    const listEl = $("#req-tests-list");
    if (!visible.length) {
      listEl.innerHTML = '<div class="muted">No generated tests match this filter yet.</div>';
      return;
    }

    const endpointFieldOptions = (state.fields || []).map((f) => f.path);

    listEl.innerHTML = visible
      .map((t) => {
        const isLinked = state.selectedReqId && t.reqId === state.selectedReqId;
        const autoRes = getLastRunStatusForTest(t.id);
        const loc = [t.section, t.page ? "p." + t.page : t.line ? "L." + t.line : ""].filter(Boolean).join(" · ");
        const fieldOpts = ['<option value="">Manual Checklist</option>']
          .concat(endpointFieldOptions.map((fp) => `<option value="${esc(fp)}" ${t.mappedField === fp ? "selected" : ""}>Field: ${esc(fp)}</option>`))
          .join("");
        const resultBadge =
          autoRes === "pass"
            ? '<span class="badge badge-good">RUN: PASS</span>'
            : autoRes === "fail"
              ? '<span class="badge badge-bad">RUN: RED ALERT</span>'
              : "";

        return `
        <div class="req-test-card ${t.executable ? "is-exec" : "is-manual"} ${isLinked ? "is-linked" : ""}" data-test-id="${esc(t.id)}" data-block-ref="${esc(t.blockId)}" data-req-ref="${esc(t.reqId)}">
          <div class="row" style="justify-content:space-between;margin-bottom:4px;">
            <div class="row" style="gap:6px;">
              <span class="chip" data-jump-block="${esc(t.blockId)}" data-jump-req="${esc(t.reqId)}" title="Jump to requirement in document">${esc(t.reqId)} · ${esc(loc)}</span>
              <span class="badge ${t.kind === "negative" ? "badge-bad" : "badge-good"}">${esc(t.kind)}</span>
              <span class="badge badge-${esc(String(t.severity || "medium").toLowerCase())}">${esc(t.severity)}</span>
              ${resultBadge}
            </div>
            <div class="row" style="gap:4px;">
              <button class="btn btn-sm" data-edit-req-test="${esc(t.id)}">Edit</button>
              <button class="btn btn-sm" data-del-req-test="${esc(t.id)}">✕</button>
            </div>
          </div>
          <div style="font-weight:700;margin-bottom:3px;">${esc(t.title)}</div>
          <div class="hint" style="margin-bottom:6px;"><strong>Expected:</strong> ${esc(t.expectedResult)} · <span class="mono">${esc(t.category)}</span></div>
          <div class="row" style="gap:8px;">
            <select data-remap-test="${esc(t.id)}" style="width:auto;padding:4px 8px;font-size:12px;">${fieldOpts}</select>
            ${
              !t.executable
                ? `<select data-manual-status="${esc(t.id)}" style="width:auto;padding:4px 8px;font-size:12px;">
                    <option value="untested" ${t.manualStatus === "untested" ? "selected" : ""}>Status: Untested</option>
                    <option value="pass" ${t.manualStatus === "pass" ? "selected" : ""}>Status: Pass</option>
                    <option value="fail" ${t.manualStatus === "fail" ? "selected" : ""}>Status: Fail</option>
                    <option value="blocked" ${t.manualStatus === "blocked" ? "selected" : ""}>Status: Blocked</option>
                  </select>
                  <input type="text" data-manual-notes="${esc(t.id)}" value="${esc(t.notes || "")}" placeholder="Checklist notes…" style="flex:1;padding:4px 8px;font-size:12px;" />`
                : `<span class="badge badge-method">Executable Fuzz Case</span>`
            }
          </div>
        </div>
      `;
      })
      .join("");

    listEl.querySelectorAll("[data-jump-block]").forEach((el) => {
      el.addEventListener("click", () => {
        state.selectedReqId = el.dataset.jumpReq;
        renderRequirementsView();
        const blk = docPane.querySelector(`[data-block-id="${CSS.escape(el.dataset.jumpBlock)}"]`);
        if (blk) blk.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });

    listEl.querySelectorAll("[data-remap-test]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        await fetch("/api/requirements/tests/" + encodeURIComponent(sel.dataset.remapTest), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mappedField: sel.value || null }),
        });
        await loadRequirementsData();
      });
    });

    listEl.querySelectorAll("[data-manual-status]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        await fetch("/api/requirements/tests/" + encodeURIComponent(sel.dataset.manualStatus), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ manualStatus: sel.value }),
        });
        await loadRequirementsData();
      });
    });

    listEl.querySelectorAll("[data-manual-notes]").forEach((inp) => {
      inp.addEventListener("change", async () => {
        await fetch("/api/requirements/tests/" + encodeURIComponent(inp.dataset.manualNotes), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notes: inp.value }),
        });
      });
    });

    listEl.querySelectorAll("[data-edit-req-test]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const t = state.reqData.tests.find((x) => x.id === btn.dataset.editReqTest);
        if (!t) return;
        const newTitle = window.prompt("Edit test title:", t.title);
        if (newTitle === null) return;
        const newExp = window.prompt("Edit expected result:", t.expectedResult);
        if (newExp === null) return;
        await fetch("/api/requirements/tests/" + encodeURIComponent(t.id), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: newTitle.trim() || t.title, expectedResult: newExp.trim() || t.expectedResult }),
        });
        await loadRequirementsData();
      });
    });

    listEl.querySelectorAll("[data-del-req-test]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await fetch("/api/requirements/tests/" + encodeURIComponent(btn.dataset.delReqTest), { method: "DELETE" });
        await loadRequirementsData();
      });
    });
  }

  function renderTraceability() {
    const trace = state.currentRun?.requirementsTraceability;
    const card = $("#traceability-card");
    if (!card) return;
    if (!Array.isArray(trace) || !trace.length) {
      card.classList.add("hidden");
      return;
    }
    card.classList.remove("hidden");
    $("#traceability-table-wrap").innerHTML = `
      <table>
        <thead>
          <tr><th>Req ID</th><th>Document &amp; Location</th><th>Status</th><th>Linked Tests</th><th>Requirement Quote</th></tr>
        </thead>
        <tbody>
          ${trace
            .map((rt) => {
              const loc = [rt.docName, rt.section, rt.page ? "p." + rt.page : rt.line ? "L." + rt.line : ""].filter(Boolean).join(" · ");
              const cls = rt.status === "Fail" ? "cell-alert" : "cell-good";
              const tHtml = rt.tests.map((t) => `<div>${t.verdict === "Good" ? "✓" : "🔴"} ${esc(t.label)} <span class="muted">(HTTP ${t.status})</span></div>`).join("");
              return `<tr>
                <td class="mono">${esc(rt.reqId)}</td>
                <td>${esc(loc)}</td>
                <td class="${cls}">${esc(rt.status)}</td>
                <td style="white-space:normal;">${tHtml}</td>
                <td style="white-space:normal;max-width:340px;">${esc(rt.quote)}</td>
              </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    `;
  }

  // --- Wire Events & Boot ---
  async function boot() {
    initTheme();

    const metaRes = await fetch("/api/meta");
    state.meta = await metaRes.json();
    state.version = state.meta.version;

    if (!state.meta.authNoticeDismissed) {
      $("#auth-notice").classList.remove("hidden");
    }
    $("#dismiss-notice-btn").addEventListener("click", async () => {
      $("#auth-notice").classList.add("hidden");
      await fetch("/api/settings/dismiss-notice", { method: "POST" });
    });

    for (const c of state.meta.categories || []) {
      if (c.defaultEnabled) state.selectedCategories.add(c.id);
    }
    renderCategories();
    renderRuleList("success");
    renderRuleList("failure");
    renderCustomPayloads();
    loadProjects();
    // Requirements tab events
    loadRequirementsData();

    $("#req-file-input").addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const statusEl = $("#req-upload-status");
      showStatus(statusEl, true, `Parsing ${files.length} document(s) locally (no AI)…`);
      let totalReqs = 0;
      let totalTests = 0;
      for (const file of files) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const base64 = btoa(bin);
        const res = await fetch("/api/requirements/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: file.name, base64, endpointFields: state.fields }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          showStatus(statusEl, false, `Error parsing ${file.name}: ${data.error || "Unknown error"}`);
          return;
        }
        state.activeReqDocId = data.doc.id;
        totalReqs += data.requirements.length;
        totalTests += data.tests.length;
      }
      showStatus(statusEl, true, `Parsed ${files.length} document(s): extracted ${totalReqs} testable items and generated ${totalTests} linked tests.`);
      e.target.value = "";
      await loadRequirementsData();
    });

    $("#req-sample-select").addEventListener("change", async (e) => {
      const fname = e.target.value;
      if (!fname) return;
      const statusEl = $("#req-upload-status");
      showStatus(statusEl, true, `Loading sample ${fname}…`);
      const res = await fetch("/api/requirements/load-sample", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: fname, endpointFields: state.fields }),
      });
      const data = await res.json();
      e.target.value = "";
      if (!res.ok || !data.ok) return showStatus(statusEl, false, data.error || "Failed to load sample.");
      state.activeReqDocId = data.doc.id;
      showStatus(statusEl, true, `Loaded ${fname}: extracted ${data.requirements.length} items and ${data.tests.length} tests.`);
      await loadRequirementsData();
    });

    $("#btn-req-remap").addEventListener("click", async () => {
      const res = await fetch("/api/requirements/remap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpointFields: state.fields }),
      });
      if (res.ok) {
        await loadRequirementsData();
        showStatus($("#req-upload-status"), true, "Re-mapped requirements against current endpoint fields.");
      }
    });

    $("#btn-req-csv").addEventListener("click", () => {
      window.location.href = "/api/requirements/export/csv";
    });

    $("#btn-req-run").addEventListener("click", () => {
      updateCfgReqTestsBanner();
      navigate("configure");
    });

    $("#btn-goto-req-from-cfg").addEventListener("click", () => navigate("requirements"));

    $("#req-test-filter").addEventListener("change", renderRequirementsView);

    $("#btn-req-add-test").addEventListener("click", async () => {
      const title = window.prompt("New test title:");
      if (!title || !title.trim()) return;
      const expected = window.prompt("Expected result:", "Rejected with HTTP 400") || "Endpoint enforces requirement";
      await fetch("/api/requirements/tests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          docId: state.activeReqDocId,
          reqId: state.selectedReqId || "MANUAL",
          title: title.trim(),
          expectedResult: expected.trim(),
        }),
      });
      await loadRequirementsData();
    });



    // Nav buttons
    $$(".step-btn, .nav-btn").forEach((b) => {
      b.addEventListener("click", () => navigate(b.dataset.view));
    });

    // Import tabs
    $$(".tab-btn[data-import-tab]").forEach((b) => {
      b.addEventListener("click", () => switchImportTab(b.dataset.importTab));
    });

    // Load Demo button
    $("#btn-load-demo").addEventListener("click", () => {
      $("#openapi-url").value = state.meta.demoOpenApiUrl;
      switchImportTab("openapi");
      importOpenApi({ url: state.meta.demoOpenApiUrl }, true);
    });

    // OpenAPI Fetch / File / Paste
    $("#btn-fetch-openapi").addEventListener("click", () => {
      const url = $("#openapi-url").value.trim();
      if (!url) return showStatus($("#openapi-status"), false, "Enter a spec URL first.");
      importOpenApi({ url, ignoreTls: $("#openapi-ignore-tls").checked });
    });

    $("#openapi-file").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        $("#openapi-text").value = String(reader.result || "");
        importOpenApi({ text: String(reader.result || "") });
      };
      reader.readAsText(file);
    });

    $("#btn-parse-openapi").addEventListener("click", () => {
      const text = $("#openapi-text").value.trim();
      if (!text) return showStatus($("#openapi-status"), false, "Paste a Swagger/OpenAPI JSON or YAML spec first.");
      importOpenApi({ text });
    });

    // Paste cURL
    $("#curl-form").addEventListener("submit", async () => {
      const curl = $("#curl-input").value.trim();
      const statusEl = $("#curl-status");
      if (!curl) return showStatus(statusEl, false, "Paste a cURL command first.");
      const res = await fetch("/api/import/curl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ curl }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) return showStatus(statusEl, false, data.error || "Failed to parse cURL.");
      statusEl.classList.add("hidden");
      loadEndpointIntoConfigure(data.endpoint, data.fields);
    });

    // Manual Entry
    $("#btn-load-manual").addEventListener("click", () => {
      const statusEl = $("#manual-status");
      const method = $("#manual-method").value;
      const url = $("#manual-url").value.trim();
      if (!url) return showStatus(statusEl, false, "Enter an endpoint URL.");
      const headers = parseHeadersText($("#manual-headers").value);
      let body = null;
      const raw = $("#manual-body").value.trim();
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch (err) {
          return showStatus(statusEl, false, "Invalid JSON body: " + err.message);
        }
      }
      statusEl.classList.add("hidden");
      loadEndpointIntoConfigure({ method, url, headers, body }, []);
    });

    // Configure buttons
    $("#btn-sync-fields").addEventListener("click", () => {
      try {
        const parsed = JSON.parse($("#cfg-body").value.trim());
        const existing = new Map(state.fields.map((f) => [f.path, f.required]));
        state.fields = discoverFieldsClient(parsed).map((f) => ({
          ...f,
          required: existing.has(f.path) ? existing.get(f.path) : false,
        }));
        renderFieldsTable();
      } catch (err) {
        showStatus($("#cfg-error"), false, "Invalid JSON: " + err.message);
      }
    });

    $("#btn-all-req").addEventListener("click", () => {
      state.fields.forEach((f) => (f.required = true));
      renderFieldsTable();
    });
    $("#btn-all-opt").addEventListener("click", () => {
      state.fields.forEach((f) => (f.required = false));
      renderFieldsTable();
    });

    $("#btn-add-success-rule").addEventListener("click", () => {
      state.successRules.push({ type: "status_range", min: 200, max: 299 });
      renderRuleList("success");
    });
    $("#btn-add-failure-rule").addEventListener("click", () => {
      state.failureRules.push({ type: "status_range", min: 400, max: 499 });
      renderRuleList("failure");
    });

    $("#btn-cats-recommended").addEventListener("click", () => {
      state.selectedCategories = new Set((state.meta.categories || []).filter((c) => c.defaultEnabled).map((c) => c.id));
      renderCategories();
    });
    $("#btn-cats-all").addEventListener("click", () => {
      state.selectedCategories = new Set((state.meta.categories || []).map((c) => c.id));
      renderCategories();
    });
    $("#btn-cats-none").addEventListener("click", () => {
      state.selectedCategories.clear();
      renderCategories();
    });

    $("#btn-add-custom-payload").addEventListener("click", () => {
      state.customPayloads.push({ field: "*", label: "Custom probe", value: "", expectReject: true });
      renderCustomPayloads();
    });

    $("#btn-save-project").addEventListener("click", async () => {
      try {
        const ep = readConfigureForm();
        await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...ep, fields: state.fields }),
        });
        $("#btn-save-project").textContent = "Saved ✓";
        setTimeout(() => ($("#btn-save-project").textContent = "Save Endpoint"), 1500);
      } catch (err) {
        showStatus($("#cfg-error"), false, "Cannot save: " + err.message);
      }
    });

    $("#btn-send-baseline").addEventListener("click", sendBaseline);
    $("#btn-start-fuzz").addEventListener("click", startRun);

    // Report buttons
    $("#btn-stop-run").addEventListener("click", async () => {
      if (!state.activeRunId) return;
      await fetch("/api/runs/" + encodeURIComponent(state.activeRunId) + "/stop", { method: "POST" });
    });

    $("#btn-export-html").addEventListener("click", () => {
      if (state.currentRun?.id) window.open("/api/runs/" + encodeURIComponent(state.currentRun.id) + "/export/html", "_blank");
    });
    $("#btn-export-md").addEventListener("click", () => {
      if (state.currentRun?.id) window.location.href = "/api/runs/" + encodeURIComponent(state.currentRun.id) + "/export/markdown";
    });
    $("#btn-export-json").addEventListener("click", () => {
      if (state.currentRun?.id) window.location.href = "/api/runs/" + encodeURIComponent(state.currentRun.id) + "/export/json";
    });
    $("#btn-ask-ai-report").addEventListener("click", () => navigate("ai-chat"));

    $("#filter-verdict").addEventListener("change", renderFindings);
    $("#group-by").addEventListener("change", renderFindings);

    // History compare
    $("#btn-compare-runs").addEventListener("click", compareSelectedRuns);

    // AI Connect
    $$("[data-ai-preset]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const p = AI_PRESETS[chip.dataset.aiPreset];
        if (!p) return;
        $("#ai-base-url").value = p.baseUrl;
        $("#ai-model").value = p.model;
        $("#ai-base-url").focus();
      });
    });

    $("#ai-connect-form").addEventListener("submit", async () => {
      const statusEl = $("#ai-connect-status");
      const res = await fetch("/api/ai/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: $("#ai-base-url").value.trim(),
          model: $("#ai-model").value.trim(),
          apiKey: $("#ai-api-key").value,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        showStatus(statusEl, true, "AI settings saved locally to ./data/ai.json.");
        loadAiConfig();
      } else {
        showStatus(statusEl, false, "Could not save AI settings.");
      }
    });

    $("#btn-ai-test").addEventListener("click", async () => {
      const statusEl = $("#ai-connect-status");
      showStatus(statusEl, true, "Testing connection...");
      const res = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: $("#ai-base-url").value.trim(),
          model: $("#ai-model").value.trim(),
          apiKey: $("#ai-api-key").value,
        }),
      });
      const data = await res.json();
      showStatus(statusEl, Boolean(data.ok), data.message || "Connection test finished.");
    });

    $("#btn-ai-go-chat").addEventListener("click", () => navigate("ai-chat"));

    // AI Chat
    $("#chat-form").addEventListener("submit", () => sendChatMessage());
    $("#btn-chat-clear").addEventListener("click", () => {
      state.chatMessages = [];
      $("#chat-messages").innerHTML = '<div class="chat-msg assistant">Chat cleared. Ask about any API security or business-logic pattern.</div>';
    });
    $$("[data-chat-prompt]").forEach((chip) => {
      chip.addEventListener("click", () => sendChatMessage(chip.dataset.chatPrompt));
    });
  }

  boot();
})();
