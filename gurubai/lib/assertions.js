const STACK_TRACE_PATTERNS = [
  /at\s+[\w$.<>]+\s*\([^)]+:\d+:\d+\)/i,
  /(TypeError|ReferenceError|SyntaxError|RangeError|EncodingError|UnhandledPromiseRejection):/i,
  /Traceback \(most recent call last\):/i,
  /SQLSTATE\[\w+\]|ORA-\d{5}|pg_query|MySQLSyntaxErrorException|SQLITE_ERROR/i,
  /Exception in thread|java\.lang\.[A-Z]\w+Exception/i,
  /\/srv\/|\/var\/www\/|\/home\/\w+\/|C:\\\\Users\\\\/i,
];

function getJsonPathValue(obj, pathStr) {
  if (!obj || typeof obj !== "object" || !pathStr) return { exists: false, value: undefined };
  const cleaned = pathStr.replace(/^\$\.?/, "");
  if (!cleaned) return { exists: true, value: obj };
  const segs = [];
  const regex = /([^.\[\]]+)|\[(\d+)\]/g;
  let m;
  while ((m = regex.exec(cleaned)) !== null) {
    segs.push(m[1] !== undefined ? m[1] : Number(m[2]));
  }
  let cur = obj;
  for (const s of segs) {
    if (cur === null || cur === undefined || typeof cur !== "object" || !(s in cur)) {
      return { exists: false, value: undefined };
    }
    cur = cur[s];
  }
  return { exists: true, value: cur };
}

function evaluateCustomAssertion(rule, response) {
  const bodyText = response.bodyText || "";
  let bodyJson = null;
  try {
    bodyJson = JSON.parse(bodyText);
  } catch {
    bodyJson = null;
  }

  switch (rule.type) {
    case "status_range": {
      const min = Number(rule.min ?? 200);
      const max = Number(rule.max ?? 299);
      const ok = response.status >= min && response.status <= max;
      return { passed: ok, detail: `Status ${response.status} ${ok ? "in" : "outside"} [${min}-${max}]` };
    }
    case "body_contains": {
      const ok = bodyText.includes(String(rule.value || ""));
      return { passed: ok, detail: `Body ${ok ? "contains" : "does not contain"} "${rule.value}"` };
    }
    case "body_not_contains": {
      const ok = !bodyText.includes(String(rule.value || ""));
      return { passed: ok, detail: `Body ${ok ? "omits" : "contains forbidden"} "${rule.value}"` };
    }
    case "json_path_exists": {
      const r = getJsonPathValue(bodyJson, rule.path);
      return { passed: r.exists, detail: `JSONPath "${rule.path}" ${r.exists ? "exists" : "missing"}` };
    }
    case "json_path_equals": {
      const r = getJsonPathValue(bodyJson, rule.path);
      const ok = r.exists && String(r.value) === String(rule.value);
      return { passed: ok, detail: `JSONPath "${rule.path}" = ${JSON.stringify(r.value)} (expected ${JSON.stringify(rule.value)})` };
    }
    case "max_time_ms": {
      const limit = Number(rule.value || 2000);
      const ok = response.durationMs <= limit;
      return { passed: ok, detail: `Time ${response.durationMs}ms ${ok ? "<=" : ">"} ${limit}ms` };
    }
    case "header_contains": {
      const hName = String(rule.header || "").toLowerCase();
      const actual = String(response.headers?.[hName] || "");
      const ok = actual.toLowerCase().includes(String(rule.value || "").toLowerCase());
      return { passed: ok, detail: `Header "${rule.header}" ${ok ? "matches" : "does not match"} "${rule.value}"` };
    }
    default:
      return { passed: true, detail: "Unknown rule skipped" };
  }
}

function getSuggestedFix(category, field) {
  switch (category) {
    case "key_removal":
      return `Enforce schema validation server-side so missing mandatory field "${field}" returns HTTP 400/422 before persisting data.`;
    case "null_empty":
      return `Reject null and empty values for "${field}" in your request validator (e.g. JSON Schema / Zod / Joi) with HTTP 400.`;
    case "type_confusion":
      return `Validate the exact JSON type of "${field}" (disable loose type coercion) and reject mismatched types with HTTP 400.`;
    case "boundary_numbers":
      return `Enforce explicit min/max bounds and finite integer/number checks on "${field}" (reject negative, huge, or NaN/Infinity values).`;
    case "mass_assignment":
      return `Use an explicit allow-list (DTO / pick) of writable fields instead of spreading req.body into your model or database update.`;
    case "duplicated_keys":
      return `Reject duplicate JSON keys at the parser or API gateway layer so upstream validators and backend handlers see the same value.`;
    case "case_variations":
      return `Ensure schema validation and business logic use consistent case-sensitive key matching and reject unknown keys.`;
    case "long_strings":
      return `Enforce strict maxLength constraints on "${field}" and request body size limits.`;
    case "emoji":
      return `Use full 4-byte UTF-8 (utf8mb4) across database columns and catch encoding errors cleanly instead of returning HTTP 500.`;
    case "control_chars":
      return `Strip or reject ASCII control characters (0x00-0x1F) and CRLF sequences in "${field}".`;
    default:
      return `Validate and sanitize "${field}" against an explicit schema, handle unexpected Unicode safely, and never leak internal stack traces.`;
  }
}

function classifyTestCase({ testCase, response, baseline, assertions = {} }) {
  const status = response.status;
  const bodyText = response.bodyText || "";
  const isNetworkError = Boolean(response.error);

  if (isNetworkError) {
    return {
      verdict: "Bad",
      redAlert: true,
      severity: "Medium",
      reason: `Request failed: ${response.error}`,
      suggestedFix: "Check server stability, timeouts, and error handling for malformed inputs.",
      assertionDetails: [],
    };
  }

  const successRules = Array.isArray(assertions.successRules) ? assertions.successRules : [];
  const failureRules = Array.isArray(assertions.failureRules) ? assertions.failureRules : [];

  const successEvals = successRules.map((r) => evaluateCustomAssertion(r, response));
  const failureEvals = failureRules.map((r) => evaluateCustomAssertion(r, response));

  const matchesSuccessShape =
    successRules.length > 0
      ? successEvals.every((e) => e.passed)
      : status >= 200 && status < 300;

  const matchesFailureShape =
    failureRules.length > 0
      ? failureEvals.every((e) => e.passed)
      : status >= 400 && status < 500;

  // 0. Requirement-linked test case assertions (auto-created from uploaded specs)
  if (testCase.reqTrace) {
    const tr = testCase.reqTrace;
    const loc = [tr.section, tr.page ? `p.${tr.page}` : tr.line ? `L.${tr.line}` : ""].filter(Boolean).join(", ");
    const reqTag = `Requirement ${tr.reqId}${loc ? ` (${loc})` : ""}`;
    const expMin = tr.expectedStatusMin ?? 400;
    const expMax = tr.expectedStatusMax ?? 499;

    const leaked = STACK_TRACE_PATTERNS.some((rx) => rx.test(bodyText));
    if (leaked || status >= 500) {
      return {
        verdict: "Bad",
        redAlert: true,
        severity: "High",
        reason: `${reqTag} violated: server returned HTTP ${status}${leaked ? " with stack trace leakage" : ""}`,
        suggestedFix: `Handle invalid input for "${testCase.field}" cleanly and return HTTP ${expMin}-${expMax} per ${reqTag}.`,
        assertionDetails: [],
      };
    }

    if (testCase.expectReject) {
      if (matchesSuccessShape || status < expMin || status > expMax) {
        return {
          verdict: "Bad",
          redAlert: true,
          severity: tr.severity || "High",
          reason: `${reqTag} violated: ${testCase.label} returned HTTP ${status} (expected HTTP ${expMin}-${expMax})`,
          suggestedFix: `Enforce ${reqTag} ("${tr.quote.slice(0, 120)}") server-side on field "${testCase.field}".`,
          assertionDetails: [],
        };
      }
      return {
        verdict: "Good",
        redAlert: false,
        severity: "Info",
        reason: `${reqTag} satisfied: properly rejected with HTTP ${status}`,
        suggestedFix: "",
        assertionDetails: [],
      };
    } else {
      // Positive boundary test (e.g. at exact max length or exact min)
      if (!matchesSuccessShape) {
        return {
          verdict: "Bad",
          redAlert: true,
          severity: "Medium",
          reason: `${reqTag} violated: valid boundary value on "${testCase.field}" was rejected with HTTP ${status}`,
          suggestedFix: `Ensure "${testCase.field}" accepts valid boundary values per ${reqTag}.`,
          assertionDetails: [],
        };
      }
      return {
        verdict: "Good",
        redAlert: false,
        severity: "Info",
        reason: `${reqTag} satisfied: valid boundary value accepted with HTTP ${status}`,
        suggestedFix: "",
        assertionDetails: [],
      };
    }
  }

  const leakedStack = STACK_TRACE_PATTERNS.some((rx) => rx.test(bodyText));
  if (leakedStack) {
    return {
      verdict: "Bad",
      redAlert: true,
      severity: status >= 500 ? "High" : "Medium",
      reason: `HTTP ${status} leaked an internal stack trace or error path`,
      suggestedFix: "Return a generic error message to clients and log stack traces only on the server. " + getSuggestedFix(testCase.category, testCase.field),
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  if (status >= 500) {
    return {
      verdict: "Bad",
      redAlert: true,
      severity: "High",
      reason: `Server crashed with HTTP ${status} on ${testCase.category} input`,
      suggestedFix: getSuggestedFix(testCase.category, testCase.field),
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  if (testCase.category === "mass_assignment" && matchesSuccessShape) {
    const keyEchoed = testCase.extraKey && bodyText.includes(`"${testCase.extraKey}"`);
    return {
      verdict: "Bad",
      redAlert: true,
      severity: keyEchoed ? "Critical" : "Medium",
      reason: keyEchoed
        ? `RED ALERT: Extra key "${testCase.extraKey}" was accepted (HTTP ${status}) and persisted/echoed in response`
        : `Server accepted request with unexpected extra key "${testCase.extraKey}" (HTTP ${status})`,
      suggestedFix: getSuggestedFix("mass_assignment", testCase.field),
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  if (testCase.category === "key_removal" && testCase.fieldRequired && matchesSuccessShape) {
    return {
      verdict: "Bad",
      redAlert: true,
      severity: "Critical",
      reason: `RED ALERT: Mandatory field "${testCase.field}" was removed, yet server returned HTTP ${status} (success)`,
      suggestedFix: getSuggestedFix("key_removal", testCase.field),
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  if (testCase.expectReject && matchesSuccessShape) {
    const sev =
      testCase.category === "type_confusion" || testCase.category === "boundary_numbers"
        ? "High"
        : testCase.category === "null_empty" && testCase.fieldRequired
          ? "High"
          : "Medium";
    return {
      verdict: "Bad",
      redAlert: true,
      severity: sev,
      reason: `RED ALERT: Invalid ${testCase.category} value on "${testCase.field}" was accepted with HTTP ${status}`,
      suggestedFix: getSuggestedFix(testCase.category, testCase.field),
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  if (testCase.category === "duplicated_keys" && matchesSuccessShape && bodyText.includes("DUPLICATE_OVERRIDE")) {
    return {
      verdict: "Bad",
      redAlert: true,
      severity: "Medium",
      reason: `Duplicated JSON key "${testCase.field}" was silently accepted and last-value override applied (HTTP ${status})`,
      suggestedFix: getSuggestedFix("duplicated_keys", testCase.field),
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  if (baseline && baseline.durationMs > 0 && response.durationMs > Math.max(1500, baseline.durationMs * 3)) {
    return {
      verdict: "Bad",
      redAlert: true,
      severity: "Medium",
      reason: `Timing anomaly: ${response.durationMs}ms vs baseline ${baseline.durationMs}ms`,
      suggestedFix: "Check for catastrophic regex backtracking (ReDoS), slow DB queries, or blocking operations on unusual input.",
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  if (
    testCase.category === "special_chars" &&
    testCase.payloadValue &&
    testCase.payloadValue.includes("<img") &&
    bodyText.includes("<img src=x>") &&
    String(response.headers?.["content-type"] || "").includes("text/html")
  ) {
    return {
      verdict: "Bad",
      redAlert: true,
      severity: "High",
      reason: `Unescaped HTML probe reflected in text/html response (HTTP ${status})`,
      suggestedFix: "Encode output and set Content-Type: application/json with X-Content-Type-Options: nosniff.",
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  if (matchesFailureShape) {
    return {
      verdict: "Good",
      redAlert: false,
      severity: "Info",
      reason: `Properly rejected with HTTP ${status}`,
      suggestedFix: "",
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  if (matchesSuccessShape && !testCase.expectReject) {
    return {
      verdict: "Good",
      redAlert: false,
      severity: "Info",
      reason: `Accepted cleanly with HTTP ${status} (no crash or error leakage)`,
      suggestedFix: "",
      assertionDetails: [...successEvals, ...failureEvals],
    };
  }

  return {
    verdict: "Bad",
    redAlert: false,
    severity: "Low",
    reason: `Unexpected HTTP ${status} response`,
    suggestedFix: "Verify whether this status code is expected by your API contract.",
    assertionDetails: [...successEvals, ...failureEvals],
  };
}

module.exports = {
  evaluateCustomAssertion,
  classifyTestCase,
};
