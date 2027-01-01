#!/usr/bin/env node
// Node 18+ startup version check
const nodeMajor = Number(process.versions.node.split(".")[0]);
if (!Number.isFinite(nodeMajor) || nodeMajor < 18) {
  console.error("");
  console.error("GuruBai requires Node.js 18 or newer (found v" + process.versions.node + ").");
  console.error("Install or upgrade on macOS with:  brew install node");
  console.error("Or download from:                  https://nodejs.org/");
  console.error("");
  process.exit(1);
}

const path = require("node:path");
const express = require("express");
const pkg = require("./package.json");
const store = require("./lib/store");
const { parseSpecText, fetchSpecUrl, extractOperations } = require("./lib/openapi");
const { parseCurl } = require("./lib/curlParser");
const { CATEGORIES, BLNS_COUNT, discoverFields } = require("./lib/payloads");
const { sendHttpRequest, startFuzzRun, stopFuzzRun, getActiveRun } = require("./lib/runner");
const { renderMarkdown, renderHtml, renderRequirementsCsv } = require("./lib/reporter");
const { parseDocument } = require("./lib/docParser");
const { ALLOWED_EXTENSIONS, MAX_FILE_BYTES } = require("./lib/fileGuard");
const { analyzeDocument, remapAgainstEndpoint } = require("./lib/reqEngine");
const { createDemoRouter } = require("./lib/demoApi");
const { testConnection, streamChat } = require("./lib/aiChat");

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT) || 4747;
const APP_VERSION = pkg.version + "-" + String(Date.now()).slice(-6);

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "40mb" }));
app.use(express.urlencoded({ extended: false, limit: "2mb" }));

// Initialize settings (and generate maintenance token in ./data/settings.json if absent, never logged)
store.getSettings(true);

// --- Simple rate limiter for owner maintenance toggle (15 req / min per IP) ---
const ownerRateMap = new Map();
function ownerRateLimit(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress || "127.0.0.1";
  const now = Date.now();
  const windowMs = 60_000;
  const arr = (ownerRateMap.get(ip) || []).filter((t) => now - t < windowMs);
  if (arr.length >= 15) {
    return res.status(429).json({ error: "Too many attempts. Please wait a minute." });
  }
  arr.push(now);
  ownerRateMap.set(ip, arr);
  next();
}

function renderMaintenanceHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Work in progress — GuruBai</title>
  <link rel="stylesheet" href="/styles.css" />
  <style>
    body { display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; }
    .maint-card { max-width: 440px; width: 100%; text-align: center; padding: 36px 28px; border-radius: 14px; border: 1px solid var(--border); background: var(--surface); box-shadow: var(--shadow); }
    .maint-card h1 { margin: 0 0 12px; font-size: 24px; }
    .maint-card p { margin: 0; color: var(--muted); font-size: 15px; }
  </style>
</head>
<body>
  <main class="maint-card">
    <h1>Work in progress</h1>
    <p>We apologise for the inconvenience. Please check back later.</p>
  </main>
</body>
</html>`;
}

// --- Exempt routes: health, static assets, owner maintenance page & toggle ---
app.get("/health", (req, res) => {
  res.json({
    ok: true,
    version: APP_VERSION,
    maintenance: store.isMaintenanceOn(),
  });
});

app.get("/owner/maintenance", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "maintenance-owner.html"));
});

app.get("/api/owner/maintenance", ownerRateLimit, (req, res) => {
  const auth = String(req.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!store.verifyMaintenanceToken(token)) {
    return res.status(401).json({ error: "Invalid or missing owner token." });
  }
  const envForced = String(process.env.MAINTENANCE_MODE || "").toLowerCase() === "on";
  res.json({
    maintenanceMode: store.isMaintenanceOn(),
    storedFlag: Boolean(store.getSettings(true).maintenanceMode),
    envForced,
  });
});

app.post("/api/owner/maintenance", ownerRateLimit, (req, res) => {
  const auth = String(req.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!store.verifyMaintenanceToken(token)) {
    return res.status(401).json({ error: "Invalid or missing owner token." });
  }
  const enabled = Boolean(req.body?.enabled);
  store.saveSettings({ maintenanceMode: enabled });
  const envForced = String(process.env.MAINTENANCE_MODE || "").toLowerCase() === "on";
  res.json({
    ok: true,
    maintenanceMode: store.isMaintenanceOn(),
    storedFlag: enabled,
    envForced,
  });
});

// Serve static assets (exempt from maintenance mode)
app.get("/styles.css", (req, res) => res.sendFile(path.join(__dirname, "public", "styles.css")));
app.get("/app.js", (req, res) => res.sendFile(path.join(__dirname, "public", "app.js")));
app.get("/favicon.svg", (req, res) => res.sendFile(path.join(__dirname, "public", "favicon.svg")));

// --- Maintenance Mode Gate (503 for all non-exempt pages and API calls) ---
app.use((req, res, next) => {
  if (!store.isMaintenanceOn()) return next();
  res.setHeader("Retry-After", "120");
  if (req.path.startsWith("/api/") || req.path.startsWith("/demo-api/")) {
    return res.status(503).json({
      error: "Work in progress",
      message: "We apologise for the inconvenience. Please check back later.",
    });
  }
  return res.status(503).type("html").send(renderMaintenanceHtml());
});

// --- Built-in Deliberately Weak Demo API ---
app.use("/demo-api", createDemoRouter(() => PORT));

// --- App API Routes ---
app.get("/api/meta", (req, res) => {
  const settings = store.getSettings();
  res.json({
    version: APP_VERSION,
    port: PORT,
    categories: CATEGORIES,
    blnsCount: BLNS_COUNT,
    authNoticeDismissed: Boolean(settings.authNoticeDismissed),
    demoOpenApiUrl: `http://127.0.0.1:${PORT}/demo-api/openapi.json`,
  });
});

app.post("/api/settings/dismiss-notice", (req, res) => {
  store.saveSettings({ authNoticeDismissed: true });
  res.json({ ok: true });
});

app.post("/api/import/openapi", async (req, res) => {
  try {
    let rawText = req.body?.text || "";
    const specUrl = req.body?.url || "";
    if (!rawText && specUrl) {
      rawText = await fetchSpecUrl(specUrl, Boolean(req.body?.ignoreTls));
    }
    const spec = parseSpecText(rawText);
    const extracted = extractOperations(spec, specUrl);
    res.json({ ok: true, ...extracted });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || "Failed to parse OpenAPI spec." });
  }
});

app.post("/api/import/curl", (req, res) => {
  try {
    const parsed = parseCurl(req.body?.curl || "");
    const fields = parsed.body && typeof parsed.body === "object"
      ? discoverFields(parsed.body).map((f) => ({ path: f.path, type: f.type, required: true }))
      : [];
    res.json({ ok: true, endpoint: parsed, fields });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || "Failed to parse cURL." });
  }
});

app.post("/api/baseline", async (req, res) => {
  const { method, url, headers, body, timeoutMs, ignoreTls } = req.body || {};
  if (!method || !url) {
    return res.status(400).json({ error: "method and url are required." });
  }
  const response = await sendHttpRequest({
    method,
    url,
    headers: headers || {},
    body,
    timeoutMs: timeoutMs || 10000,
    ignoreTls: Boolean(ignoreTls),
  });
  res.json({ ok: !response.error, response });
});

app.post("/api/runs/start", (req, res) => {
  const cfg = req.body || {};
  if (!cfg.method || !cfg.url) {
    return res.status(400).json({ error: "Endpoint method and url are required." });
  }
  if (!cfg.body || typeof cfg.body !== "object") {
    return res.status(400).json({ error: "A JSON object request body is required for key fuzzing." });
  }
  if ((!Array.isArray(cfg.categories) || cfg.categories.length === 0) && (!Array.isArray(cfg.requirementTests) || cfg.requirementTests.length === 0)) {
    return res.status(400).json({ error: "Select at least one fuzzing category or include requirement tests." });
  }
  const run = startFuzzRun(cfg);
  res.json({ ok: true, runId: run.id, totalCases: run.totalCases });
});

app.get("/api/runs/:id/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const active = getActiveRun(req.params.id);
  if (!active) {
    const saved = store.getRun(req.params.id);
    if (saved) {
      res.write(`data: ${JSON.stringify({ type: "done", status: saved.status, run: saved })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify({ type: "error", error: "Run not found." })}\n\n`);
    }
    return res.end();
  }

  // Send catch-up snapshot
  res.write(
    `data: ${JSON.stringify({
      type: "snapshot",
      completed: active.state.completedCases,
      total: active.state.totalCases,
      summary: active.state.summary,
      baseline: active.state.baseline,
      results: active.state.results,
    })}\n\n`
  );

  if (active.state.status !== "running") {
    res.write(`data: ${JSON.stringify({ type: "done", status: active.state.status, run: active.state })}\n\n`);
    return res.end();
  }

  const onEvent = (evt) => {
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
    if (evt.type === "done" || evt.type === "error") {
      active.emitter.off("event", onEvent);
      res.end();
    }
  };

  active.emitter.on("event", onEvent);
  req.on("close", () => {
    active.emitter.off("event", onEvent);
  });
});

app.post("/api/runs/:id/stop", (req, res) => {
  const stopped = stopFuzzRun(req.params.id);
  res.json({ ok: true, stopped });
});

app.get("/api/runs", (req, res) => {
  const runs = store.listRuns().map((r) => ({
    id: r.id,
    name: r.name,
    method: r.endpoint?.method,
    url: r.endpoint?.url,
    status: r.status,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    completedCases: r.completedCases,
    totalCases: r.totalCases,
    summary: r.summary,
  }));
  res.json({ runs });
});

app.get("/api/runs/:id", (req, res) => {
  const active = getActiveRun(req.params.id);
  const run = active ? active.state : store.getRun(req.params.id);
  if (!run) return res.status(404).json({ error: "Run not found." });
  res.json({ run });
});

app.delete("/api/runs/:id", (req, res) => {
  store.deleteRun(req.params.id);
  res.json({ ok: true });
});

app.get("/api/runs/:id/export/:format", (req, res) => {
  const run = store.getRun(req.params.id) || getActiveRun(req.params.id)?.state;
  if (!run) return res.status(404).json({ error: "Run not found." });
  const fmt = String(req.params.format || "").toLowerCase();
  const safeId = run.id.replace(/[^a-zA-Z0-9_-]/g, "");

  if (fmt === "json") {
    res.setHeader("Content-Disposition", `attachment; filename="gurubai-${safeId}.json"`);
    return res.type("application/json").send(JSON.stringify(run, null, 2));
  }
  if (fmt === "markdown" || fmt === "md") {
    res.setHeader("Content-Disposition", `attachment; filename="gurubai-${safeId}.md"`);
    return res.type("text/markdown; charset=utf-8").send(renderMarkdown(run));
  }
  if (fmt === "html") {
    res.setHeader("Content-Disposition", `inline; filename="gurubai-${safeId}.html"`);
    return res.type("text/html; charset=utf-8").send(renderHtml(run));
  }
  return res.status(400).json({ error: "Unsupported format. Use html, markdown, or json." });
});

// Projects / Saved Endpoints
app.get("/api/projects", (req, res) => {
  res.json({ projects: store.listProjects() });
});

app.post("/api/projects", (req, res) => {
  const saved = store.saveProject(req.body || {});
  res.json({ ok: true, project: saved });
});

app.delete("/api/projects/:id", (req, res) => {
  store.deleteProject(req.params.id);
  res.json({ ok: true });
});

// AI Research Chat
app.get("/api/ai/config", (req, res) => {
  res.json({ config: store.getAiConfigPublic() });
});

app.post("/api/ai/config", (req, res) => {
  const config = store.saveAiConfig(req.body || {});
  res.json({ ok: true, config });
});

app.post("/api/ai/test", async (req, res) => {
  const stored = store.getAiConfigRaw();
  const baseUrl = (req.body?.baseUrl || stored.baseUrl || "").trim();
  const model = (req.body?.model || stored.model || "").trim();
  const apiKey = req.body?.apiKey && req.body.apiKey.trim() !== "" ? req.body.apiKey.trim() : stored.apiKey;
  const result = await testConnection({ baseUrl, apiKey, model });
  res.json(result);
});

app.post("/api/ai/chat", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const stored = store.getAiConfigRaw();
  streamChat(
    {
      baseUrl: stored.baseUrl,
      apiKey: stored.apiKey,
      model: stored.model,
      messages: req.body?.messages || [],
      context: req.body?.context || null,
    },
    res
  );
});


// --- Requirements -> Tests (Rule-based, zero AI) ---
app.get("/api/requirements", (req, res) => {
  const data = store.getRequirementsData();
  const sampleDir = path.join(__dirname, "samples");
  let samples = [];
  try {
    const allowed = new Set(ALLOWED_EXTENSIONS);
    samples = require("node:fs")
      .readdirSync(sampleDir)
      .filter((f) => allowed.has(path.extname(f).toLowerCase()))
      .sort();
  } catch {}
  res.json({ ...data, samples });
});

app.post("/api/requirements/upload", async (req, res) => {
  try {
    const { filename, base64, text, endpointFields } = req.body || {};
    if (!filename) return res.status(400).json({ ok: false, error: "filename is required." });
    const buffer = base64 ? Buffer.from(base64, "base64") : Buffer.from(String(text || ""), "utf8");
    if (buffer.length > MAX_FILE_BYTES) {
      return res.status(400).json({ ok: false, error: `File is too large. Maximum size is 25 MB.` });
    }
    const doc = await parseDocument({ filename, buffer, textContent: text });
    const { requirements, tests } = analyzeDocument(doc, Array.isArray(endpointFields) ? endpointFields : []);
    store.addRequirementDoc(doc, requirements, tests);
    res.json({ ok: true, doc, requirements, tests });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || "Failed to parse requirement document." });
  }
});

app.post("/api/requirements/load-sample", async (req, res) => {
  try {
    const filename = path.basename(String(req.body?.filename || ""));
    const full = path.join(__dirname, "samples", filename);
    const fs = require("node:fs");
    if (!filename || !fs.existsSync(full)) {
      return res.status(404).json({ ok: false, error: "Sample document not found." });
    }
    const buffer = fs.readFileSync(full);
    const doc = await parseDocument({ filename, buffer });
    const { requirements, tests } = analyzeDocument(doc, Array.isArray(req.body?.endpointFields) ? req.body.endpointFields : []);
    store.addRequirementDoc(doc, requirements, tests);
    res.json({ ok: true, doc, requirements, tests });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || "Failed to load sample." });
  }
});

app.post("/api/requirements/remap", (req, res) => {
  const endpointFields = Array.isArray(req.body?.endpointFields) ? req.body.endpointFields : [];
  const data = store.getRequirementsData();
  const remapped = remapAgainstEndpoint(data.requirements, data.tests, endpointFields);
  store.saveRequirementsData({ docs: data.docs, requirements: remapped.requirements, tests: remapped.tests });
  res.json({ ok: true, ...store.getRequirementsData() });
});

app.post("/api/requirements/tests", (req, res) => {
  const data = store.getRequirementsData();
  const body = req.body || {};
  const linkedReq = data.requirements.find((r) => r.reqId === body.reqId && (!body.docId || r.docId === body.docId));
  const test = {
    id: "rt_" + require("node:crypto").randomUUID().slice(0, 8),
    reqId: body.reqId || linkedReq?.reqId || "MANUAL",
    docId: body.docId || linkedReq?.docId || (data.docs[0]?.id || ""),
    docName: body.docName || linkedReq?.docName || (data.docs[0]?.name || "Manual"),
    blockId: linkedReq?.blockId || "",
    section: body.section || linkedReq?.section || "Manual",
    page: linkedReq?.page ?? null,
    line: linkedReq?.line ?? null,
    quote: body.quote || linkedReq?.quote || "",
    title: String(body.title || "Custom requirement test"),
    kind: body.kind === "positive" ? "positive" : "negative",
    category: body.category || "Functional / Business Logic",
    severity: body.severity || "Medium",
    expectedResult: body.expectedResult || "Endpoint enforces requirement",
    mappedField: body.mappedField || null,
    executable: Boolean(body.executable && body.mappedField && body.mutation),
    mutation: body.mutation || null,
    manualStatus: "untested",
    notes: body.notes || "",
    userEdited: true,
  };
  data.tests.push(test);
  store.saveRequirementsData(data);
  res.json({ ok: true, test });
});

app.patch("/api/requirements/tests/:testId", (req, res) => {
  const data = store.getRequirementsData();
  const idx = data.tests.findIndex((t) => t.id === req.params.testId);
  if (idx < 0) return res.status(404).json({ ok: false, error: "Test not found." });
  const cur = data.tests[idx];
  const patch = req.body || {};
  const updated = {
    ...cur,
    title: patch.title !== undefined ? String(patch.title) : cur.title,
    kind: patch.kind !== undefined ? patch.kind : cur.kind,
    category: patch.category !== undefined ? String(patch.category) : cur.category,
    severity: patch.severity !== undefined ? String(patch.severity) : cur.severity,
    expectedResult: patch.expectedResult !== undefined ? String(patch.expectedResult) : cur.expectedResult,
    mappedField: patch.mappedField !== undefined ? (patch.mappedField || null) : cur.mappedField,
    manualStatus: patch.manualStatus !== undefined ? patch.manualStatus : cur.manualStatus,
    notes: patch.notes !== undefined ? String(patch.notes) : cur.notes,
    userEdited: true,
  };
  // Update executable mutation field if user re-mapped the field
  if (patch.mappedField !== undefined) {
    if (updated.mappedField) {
      if (updated.mutation) {
        updated.mutation = { ...updated.mutation, field: updated.mappedField };
        updated.executable = true;
      } else {
        updated.mutation = { action: "set", field: updated.mappedField, value: "", expectReject: updated.kind === "negative", expectedStatusMin: 400, expectedStatusMax: 499 };
        updated.executable = true;
      }
    } else {
      updated.executable = false;
    }
  }
  data.tests[idx] = updated;
  store.saveRequirementsData(data);
  res.json({ ok: true, test: updated });
});

app.delete("/api/requirements/tests/:testId", (req, res) => {
  const data = store.getRequirementsData();
  data.tests = data.tests.filter((t) => t.id !== req.params.testId);
  store.saveRequirementsData(data);
  res.json({ ok: true });
});

app.delete("/api/requirements/docs/:docId", (req, res) => {
  store.deleteRequirementDoc(req.params.docId);
  res.json({ ok: true });
});

app.get("/api/requirements/export/csv", (req, res) => {
  const data = store.getRequirementsData();
  res.setHeader("Content-Disposition", 'attachment; filename="gurubai-requirements-tests.csv"');
  res.type("text/csv; charset=utf-8").send(renderRequirementsCsv(data));
});

// SPA fallback
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`GuruBai v${pkg.version} running locally at http://${HOST}:${PORT}`);
  console.log(`Built-in demo API spec: http://${HOST}:${PORT}/demo-api/openapi.json`);
  console.log(`Owner maintenance page: http://${HOST}:${PORT}/owner/maintenance`);
});
