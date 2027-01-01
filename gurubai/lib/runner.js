const http = require("node:http");
const https = require("node:https");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { generateTestCases, discoverFields, setAtPath, deleteAtPath } = require("./payloads");
const { classifyTestCase } = require("./assertions");
const store = require("./store");

const activeRuns = new Map();

function sendHttpRequest({ method, url, headers = {}, body, rawBody, timeoutMs = 10000, ignoreTls = false, signal }) {
  return new Promise((resolve) => {
    const start = Date.now();
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return resolve({
        status: 0,
        headers: {},
        bodyText: "",
        durationMs: 0,
        error: "Invalid target URL",
      });
    }

    if (!["http:", "https:"].includes(parsed.protocol)) {
      return resolve({
        status: 0,
        headers: {},
        bodyText: "",
        durationMs: 0,
        error: "Only http:// and https:// URLs are supported",
      });
    }

    let payloadBuf = null;
    if (typeof rawBody === "string") {
      payloadBuf = Buffer.from(rawBody, "utf8");
    } else if (body !== null && body !== undefined && !["GET", "HEAD"].includes(method.toUpperCase())) {
      payloadBuf = Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8");
    }

    const reqHeaders = { ...headers };
    if (payloadBuf) {
      const hasCt = Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-type");
      if (!hasCt) reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = String(payloadBuf.length);
    }

    const lib = parsed.protocol === "https:" ? https : http;
    const req = lib.request(
      parsed,
      {
        method: method.toUpperCase(),
        headers: reqHeaders,
        timeout: Math.max(1000, Math.min(60000, Number(timeoutMs) || 10000)),
        rejectUnauthorized: !ignoreTls,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        const maxCapture = 256 * 1024;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total <= maxCapture) chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            bodyText: Buffer.concat(chunks).toString("utf8"),
            durationMs: Date.now() - start,
            error: null,
          });
        });
      }
    );

    const onAbort = () => {
      req.destroy(new Error("Aborted by user"));
    };
    if (signal) {
      if (signal.aborted) {
        req.destroy(new Error("Aborted by user"));
        return resolve({
          status: 0,
          headers: {},
          bodyText: "",
          durationMs: Date.now() - start,
          error: "Aborted by user",
        });
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    req.on("timeout", () => {
      req.destroy(new Error(`Timed out after ${timeoutMs}ms`));
    });

    req.on("error", (err) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve({
        status: 0,
        headers: {},
        bodyText: "",
        durationMs: Date.now() - start,
        error: err.message || String(err),
      });
    });

    req.on("close", () => {
      if (signal) signal.removeEventListener("abort", onAbort);
    });

    if (payloadBuf) req.write(payloadBuf);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function buildCoverage(fields, results) {
  const fieldNames = [...new Set([...fields.map((f) => f.path), ...results.map((r) => r.field)])];
  const categories = [...new Set(results.map((r) => r.category))];
  const matrix = {};
  for (const f of fieldNames) {
    matrix[f] = {};
    for (const c of categories) {
      matrix[f][c] = { total: 0, good: 0, bad: 0, redAlerts: 0 };
    }
  }
  for (const r of results) {
    if (!matrix[r.field]) matrix[r.field] = {};
    if (!matrix[r.field][r.category]) matrix[r.field][r.category] = { total: 0, good: 0, bad: 0, redAlerts: 0 };
    const cell = matrix[r.field][r.category];
    cell.total++;
    if (r.verdict === "Good") cell.good++;
    else cell.bad++;
    if (r.redAlert) cell.redAlerts++;
  }
  return { fields: fieldNames, categories, matrix };
}

function startFuzzRun(config) {
  const runId = "run_" + crypto.randomUUID().slice(0, 12);
  const emitter = new EventEmitter();
  const controller = new AbortController();

  const testCases = generateTestCases({
    baseBody: config.body,
    fieldMeta: config.fields || [],
    categories: config.categories || [],
    customPayloads: config.customPayloads || [],
  });

  // Append executable requirement-linked test cases
  if (Array.isArray(config.requirementTests) && config.body && typeof config.body === "object") {
    let reqSeq = 1;
    for (const rt of config.requirementTests) {
      if (!rt || !rt.executable || !rt.mutation || !rt.mutation.field) continue;
      const mut = rt.mutation;
      const mutatedBody =
        mut.action === "remove"
          ? deleteAtPath(config.body, mut.field)
          : setAtPath(config.body, mut.field, mut.value);
      const preview =
        mut.action === "remove"
          ? "<REMOVED>"
          : typeof mut.value === "string" && mut.value.length > 48
            ? mut.value.slice(0, 48) + `… (${mut.value.length} chars)`
            : JSON.stringify(mut.value);

      testCases.push({
        id: "reqtc_" + reqSeq++,
        field: mut.field,
        fieldRequired: mut.action === "remove",
        category: "requirement",
        label: `[${rt.reqId}] ${rt.title}`,
        payloadPreview: preview,
        body: mutatedBody,
        expectReject: mut.expectReject !== false,
        reqTrace: {
          testId: rt.id,
          reqId: rt.reqId,
          docId: rt.docId,
          docName: rt.docName,
          section: rt.section,
          page: rt.page,
          line: rt.line,
          quote: rt.quote,
          severity: rt.severity,
          expectedStatusMin: mut.expectedStatusMin ?? 400,
          expectedStatusMax: mut.expectedStatusMax ?? 499,
        },
      });
    }
  }

  const discovered = discoverFields(config.body || {});
  const runState = {
    id: runId,
    name: config.name || `${config.method} ${config.url}`,
    endpoint: {
      method: config.method,
      url: config.url,
      headers: config.headers || {},
      body: config.body,
    },
    fields: config.fields || discovered,
    categories: config.categories || [],
    assertions: config.assertions || {},
    options: {
      concurrency: Math.max(1, Math.min(10, Number(config.options?.concurrency) || 3)),
      delayMs: Math.max(0, Math.min(5000, Number(config.options?.delayMs) || 0)),
      timeoutMs: Math.max(1000, Math.min(60000, Number(config.options?.timeoutMs) || 10000)),
      ignoreTls: Boolean(config.options?.ignoreTls),
    },
    status: "running",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    totalCases: testCases.length,
    completedCases: 0,
    baseline: null,
    summary: { total: testCases.length, good: 0, bad: 0, redAlerts: 0, bySeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Info: 0 } },
    results: [],
    coverage: null,
  };

  activeRuns.set(runId, { state: runState, emitter, controller });

  (async () => {
    try {
      const baselineRes = await sendHttpRequest({
        method: config.method,
        url: config.url,
        headers: config.headers || {},
        body: config.body,
        timeoutMs: runState.options.timeoutMs,
        ignoreTls: runState.options.ignoreTls,
        signal: controller.signal,
      });
      runState.baseline = baselineRes;
      emitter.emit("event", { type: "baseline", baseline: baselineRes, totalCases: testCases.length });

      let nextIdx = 0;
      const workerCount = Math.min(runState.options.concurrency, Math.max(1, testCases.length));

      async function worker() {
        while (true) {
          if (controller.signal.aborted) break;
          const idx = nextIdx++;
          if (idx >= testCases.length) break;
          const tc = testCases[idx];

          if (runState.options.delayMs > 0 && idx > 0) {
            await sleep(runState.options.delayMs);
            if (controller.signal.aborted) break;
          }

          const reqBodyStr = typeof tc.rawBody === "string" ? tc.rawBody : JSON.stringify(tc.body);
          const response = await sendHttpRequest({
            method: config.method,
            url: config.url,
            headers: config.headers || {},
            body: tc.body,
            rawBody: tc.rawBody,
            timeoutMs: runState.options.timeoutMs,
            ignoreTls: runState.options.ignoreTls,
            signal: controller.signal,
          });

          if (controller.signal.aborted && response.error === "Aborted by user") {
            break;
          }

          const classification = classifyTestCase({
            testCase: tc,
            response,
            baseline: baselineRes,
            assertions: runState.assertions,
          });

          const record = {
            id: tc.id,
            field: tc.field,
            fieldRequired: tc.fieldRequired,
            category: tc.category,
            label: tc.label,
            payloadPreview: tc.payloadPreview,
            request: {
              method: config.method,
              url: config.url,
              headers: config.headers || {},
              bodyText: reqBodyStr.length > 4096 ? reqBodyStr.slice(0, 4096) + `… (${reqBodyStr.length} bytes)` : reqBodyStr,
            },
            response: {
              status: response.status,
              durationMs: response.durationMs,
              headers: response.headers,
              bodyText: response.bodyText.length > 4096 ? response.bodyText.slice(0, 4096) + `… (${response.bodyText.length} bytes)` : response.bodyText,
              error: response.error,
            },
            reqTrace: tc.reqTrace || null,
            ...classification,
          };

          runState.results.push(record);
          runState.completedCases++;
          if (record.verdict === "Good") runState.summary.good++;
          else runState.summary.bad++;
          if (record.redAlert) runState.summary.redAlerts++;
          runState.summary.bySeverity[record.severity] = (runState.summary.bySeverity[record.severity] || 0) + 1;

          emitter.emit("event", {
            type: "result",
            completed: runState.completedCases,
            total: runState.totalCases,
            summary: runState.summary,
            result: record,
          });
        }
      }

      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      runState.status = controller.signal.aborted ? "stopped" : "completed";
      runState.finishedAt = new Date().toISOString();
      runState.coverage = buildCoverage(runState.fields, runState.results);
      // Build Requirements Traceability roll-up if any requirement tests ran
      const reqResults = runState.results.filter((r) => r.reqTrace);
      if (reqResults.length > 0) {
        const byReq = new Map();
        for (const r of reqResults) {
          const key = r.reqTrace.docName + "::" + r.reqTrace.reqId;
          if (!byReq.has(key)) {
            byReq.set(key, {
              reqId: r.reqTrace.reqId,
              docId: r.reqTrace.docId,
              docName: r.reqTrace.docName,
              section: r.reqTrace.section,
              page: r.reqTrace.page,
              line: r.reqTrace.line,
              quote: r.reqTrace.quote,
              tests: [],
              passed: 0,
              failed: 0,
              status: "Pass",
            });
          }
          const entry = byReq.get(key);
          entry.tests.push({
            testId: r.reqTrace.testId,
            label: r.label,
            field: r.field,
            verdict: r.verdict,
            redAlert: r.redAlert,
            severity: r.severity,
            status: r.response.status,
            reason: r.reason,
          });
          if (r.verdict === "Good") entry.passed++;
          else entry.failed++;
        }
        runState.requirementsTraceability = Array.from(byReq.values()).map((e) => ({
          ...e,
          status: e.failed > 0 ? "Fail" : "Pass",
        }));
      }
      store.saveRun(runState);

      emitter.emit("event", {
        type: "done",
        status: runState.status,
        run: runState,
      });
    } catch (err) {
      runState.status = "error";
      runState.finishedAt = new Date().toISOString();
      runState.error = err.message || String(err);
      store.saveRun(runState);
      emitter.emit("event", { type: "error", error: runState.error });
    } finally {
      setTimeout(() => activeRuns.delete(runId), 60_000);
    }
  })();

  return runState;
}

function stopFuzzRun(runId) {
  const entry = activeRuns.get(runId);
  if (!entry) return false;
  entry.controller.abort();
  return true;
}

function getActiveRun(runId) {
  return activeRuns.get(runId) || null;
}

module.exports = {
  sendHttpRequest,
  startFuzzRun,
  stopFuzzRun,
  getActiveRun,
};
