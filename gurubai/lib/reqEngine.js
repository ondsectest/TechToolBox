const crypto = require("node:crypto");
const rules = require("./reqRules");

function normKey(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function splitSentences(text) {
  const raw = String(text || "").trim();
  if (!raw) return [];
  // Keep URLs/decimals intact while splitting on sentence boundaries
  const parts = raw.split(/(?<=[.!?])\s+(?=[A-Z0-9"'`(])/);
  return parts.map((p) => p.trim()).filter((p) => p.length >= 8);
}

/**
 * Fuzzy-matches a mentioned field name or text against imported endpoint fields.
 */
function fuzzyMatchField(candidateName, sentenceText, endpointFields = []) {
  if (!Array.isArray(endpointFields) || endpointFields.length === 0) return null;

  const fieldEntries = endpointFields.map((f) => {
    const pathStr = typeof f === "string" ? f : f.path;
    const leaf = pathStr.split(".").pop().replace(/\[\d+\]/g, "");
    return {
      path: pathStr,
      type: typeof f === "string" ? "string" : f.type || "string",
      normFull: normKey(pathStr),
      normLeaf: normKey(leaf),
      leafLower: leaf.toLowerCase(),
    };
  });

  // 1. Direct or synonym match on explicit candidateName (e.g. from a table row)
  if (candidateName) {
    const candNorm = normKey(candidateName);
    for (const fe of fieldEntries) {
      if (fe.normFull === candNorm || fe.normLeaf === candNorm) return fe.path;
    }
    for (const [canonical, syns] of Object.entries(rules.FIELD_SYNONYMS)) {
      if (syns.includes(candNorm)) {
        const hit = fieldEntries.find((fe) => fe.normLeaf === canonical || syns.includes(fe.normLeaf));
        if (hit) return hit.path;
      }
    }
  }

  // 2. Sentence mention match (longest leaf first to avoid partial matches)
  const lower = String(sentenceText || "").toLowerCase();
  const sorted = fieldEntries.slice().sort((a, b) => b.leafLower.length - a.leafLower.length);
  for (const fe of sorted) {
    if (fe.leafLower.length < 2) continue;
    // Match exact identifier, dotted path, or spaced words (e.g. "first name" -> "firstName")
    const spaced = fe.path.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[._]/g, " ").toLowerCase();
    const rxLeaf = new RegExp(`\\b${fe.leafLower.replace(/[.*+?^$()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (rxLeaf.test(lower) || lower.includes(fe.path.toLowerCase()) || lower.includes(spaced)) {
      return fe.path;
    }
    // Check synonyms for this endpoint field
    for (const [canonical, syns] of Object.entries(rules.FIELD_SYNONYMS)) {
      if (fe.normLeaf === canonical || syns.includes(fe.normLeaf)) {
        for (const syn of syns) {
          const rxSyn = new RegExp(`\\b${syn.replace(/[-_]/g, "[-_ ]?")}\\b`, "i");
          if (rxSyn.test(lower)) return fe.path;
        }
      }
    }
  }

  return null;
}

function parseEnumValues(rawList) {
  return String(rawList || "")
    .split(/[,|\/]|\bor\b/i)
    .map((v) => v.replace(/["'`().;]/g, "").trim())
    .filter((v) => v.length > 0 && v.length <= 40 && !/^(and|etc|only)$/i.test(v));
}

function extractConstraintsFromText(text) {
  const c = {};
  const fc = rules.FIELD_CONSTRAINT_RULES;

  for (const rx of fc.lengthBetween) {
    const m = text.match(rx);
    if (m) {
      c.minLength = Number(m[1] || m[3]);
      c.maxLength = Number(m[2] || m[4]);
    }
  }
  if (c.maxLength === undefined) {
    for (const rx of fc.maxLength) {
      const m = text.match(rx);
      if (m) { c.maxLength = Number(m[1]); break; }
    }
  }
  if (c.minLength === undefined) {
    for (const rx of fc.minLength) {
      const m = text.match(rx);
      if (m) { c.minLength = Number(m[1]); break; }
    }
  }

  for (const rx of fc.numericBetween) {
    const m = text.match(rx);
    if (m) {
      const a = Number(m[1] ?? m[3] ?? m[5]);
      const b = Number(m[2] ?? m[4] ?? m[6]);
      if (Number.isFinite(a) && Number.isFinite(b) && a <= b) {
        c.minNum = a;
        c.maxNum = b;
      }
    }
  }
  if (c.minNum === undefined) {
    for (const rx of fc.numericMin) {
      const m = text.match(rx);
      if (m) { c.minNum = Number(m[1]); break; }
    }
  }
  if (c.maxNum === undefined) {
    for (const rx of fc.numericMax) {
      const m = text.match(rx);
      if (m) { c.maxNum = Number(m[1]); break; }
    }
  }
  if (fc.nonNegative.test(text)) c.nonNegative = true;

  for (const rx of fc.enumList) {
    const m = text.match(rx);
    if (m) {
      const vals = parseEnumValues(m[1]);
      if (vals.length >= 2) { c.enumValues = vals; break; }
    }
  }

  for (const fmt of fc.formats) {
    if (fmt.regex.test(text)) {
      c.format = fmt.id;
      c.formatSpec = fmt;
      break;
    }
  }

  const rxMatch = text.match(fc.regexPattern);
  if (rxMatch) c.regex = rxMatch[1];
  if (fc.unique.test(text)) c.unique = true;
  if (fc.nullable.test(text)) c.nonNull = !/\bnullable\b/i.test(text) || /\b(cannot\s+be\s+null|non[- ]?null|not\s+null)\b/i.test(text);
  if (fc.caseSensitivity.test(text)) c.caseRule = text.match(fc.caseSensitivity)[1].toLowerCase();
  const defMatch = text.match(fc.defaultValue);
  if (defMatch) c.defaultValue = defMatch[1];

  // Extract stated HTTP status codes
  const codes = [];
  let sm;
  const statusRx = new RegExp(rules.ERROR_HANDLING_PATTERNS.statusCode.source, "gi");
  while ((sm = statusRx.exec(text)) !== null) {
    codes.push(Number(sm[1]));
  }
  if (codes.length > 0) c.statusCodes = [...new Set(codes)];

  return c;
}

function makeTest(base, props) {
  return {
    id: "rt_" + crypto.randomUUID().slice(0, 8),
    reqId: base.reqId,
    docId: base.docId,
    docName: base.docName,
    blockId: base.blockId,
    section: base.section,
    page: base.page,
    line: base.line,
    quote: base.quote,
    mappedField: base.mappedField || null,
    executable: Boolean(props.executable && base.mappedField),
    mutation: props.executable && base.mappedField ? props.mutation : null,
    manualStatus: "untested",
    notes: "",
    ...props,
  };
}

function generateTestsForRequirement(req) {
  const tests = [];
  const c = req.constraints || {};
  const field = req.mappedField;
  const fieldLabel = field || req.candidateField || "target field";
  const expectedErrCode = c.statusCodes?.find((code) => code >= 400 && code < 500);
  const statusRange = expectedErrCode ? { expectedStatusMin: expectedErrCode, expectedStatusMax: expectedErrCode } : { expectedStatusMin: 400, expectedStatusMax: 499 };

  // 1. Mandatory / Required field
  if (req.required === true || (req.types.includes("obligation") && req.obligation === "mandatory" && field)) {
    tests.push(
      makeTest(req, {
        title: `Omit mandatory field "${fieldLabel}"`,
        kind: "negative",
        category: "API3:2023 Input Validation",
        severity: "Critical",
        expectedResult: expectedErrCode ? `Rejected with HTTP ${expectedErrCode}` : "Rejected with HTTP 400/422 (validation error)",
        executable: Boolean(field),
        mutation: { action: "remove", field, expectReject: true, ...statusRange },
      })
    );
    tests.push(
      makeTest(req, {
        title: `Send empty/null for mandatory field "${fieldLabel}"`,
        kind: "negative",
        category: "API3:2023 Input Validation",
        severity: "High",
        expectedResult: expectedErrCode ? `Rejected with HTTP ${expectedErrCode}` : "Rejected with HTTP 400/422",
        executable: Boolean(field),
        mutation: { action: "set", field, value: null, expectReject: true, ...statusRange },
      })
    );
  }

  // 2. Max / Min Length boundaries
  if (Number.isFinite(c.maxLength) && c.maxLength > 0 && c.maxLength <= 100000) {
    const n = c.maxLength;
    tests.push(
      makeTest(req, {
        title: `Boundary max length (${n} chars) on "${fieldLabel}"`,
        kind: "positive",
        category: "Input Validation / Boundary",
        severity: "Low",
        expectedResult: "Accepted (at exact maximum length)",
        executable: Boolean(field),
        mutation: { action: "set", field, value: "A".repeat(n), expectReject: false },
      })
    );
    tests.push(
      makeTest(req, {
        title: `Exceed max length (${n + 1} chars, limit ${n}) on "${fieldLabel}"`,
        kind: "negative",
        category: "API4:2023 Resource Consumption",
        severity: "Medium",
        expectedResult: expectedErrCode ? `Rejected with HTTP ${expectedErrCode}` : `Rejected with HTTP 400/422 (> ${n} chars)`,
        executable: Boolean(field),
        mutation: { action: "set", field, value: "A".repeat(n + 1), expectReject: true, ...statusRange },
      })
    );
  }

  if (Number.isFinite(c.minLength) && c.minLength > 0) {
    const m = c.minLength;
    tests.push(
      makeTest(req, {
        title: `Below min length (${m - 1} chars, min ${m}) on "${fieldLabel}"`,
        kind: "negative",
        category: "Input Validation / Boundary",
        severity: "Medium",
        expectedResult: expectedErrCode ? `Rejected with HTTP ${expectedErrCode}` : `Rejected with HTTP 400/422 (< ${m} chars)`,
        executable: Boolean(field),
        mutation: { action: "set", field, value: m > 1 ? "A".repeat(m - 1) : "", expectReject: true, ...statusRange },
      })
    );
  }

  // 3. Numeric range boundaries
  if (Number.isFinite(c.minNum)) {
    tests.push(
      makeTest(req, {
        title: `Numeric boundary below min (${c.minNum - 1}, min ${c.minNum}) on "${fieldLabel}"`,
        kind: "negative",
        category: "API6:2023 Business Flows",
        severity: "High",
        expectedResult: expectedErrCode ? `Rejected with HTTP ${expectedErrCode}` : `Rejected with HTTP 400/422 (< ${c.minNum})`,
        executable: Boolean(field),
        mutation: { action: "set", field, value: c.minNum - 1, expectReject: true, ...statusRange },
      })
    );
    tests.push(
      makeTest(req, {
        title: `Numeric boundary at exact min (${c.minNum}) on "${fieldLabel}"`,
        kind: "positive",
        category: "Input Validation / Boundary",
        severity: "Low",
        expectedResult: `Accepted at exact minimum (${c.minNum})`,
        executable: Boolean(field),
        mutation: { action: "set", field, value: c.minNum, expectReject: false },
      })
    );
  }

  if (Number.isFinite(c.maxNum)) {
    tests.push(
      makeTest(req, {
        title: `Numeric boundary above max (${c.maxNum + 1}, max ${c.maxNum}) on "${fieldLabel}"`,
        kind: "negative",
        category: "API6:2023 Business Flows",
        severity: "High",
        expectedResult: expectedErrCode ? `Rejected with HTTP ${expectedErrCode}` : `Rejected with HTTP 400/422 (> ${c.maxNum})`,
        executable: Boolean(field),
        mutation: { action: "set", field, value: c.maxNum + 1, expectReject: true, ...statusRange },
      })
    );
  }

  if (c.nonNegative && !Number.isFinite(c.minNum)) {
    tests.push(
      makeTest(req, {
        title: `Negative numeric value (-1) on "${fieldLabel}"`,
        kind: "negative",
        category: "API6:2023 Business Flows",
        severity: "High",
        expectedResult: "Rejected with HTTP 400/422 (negative values prohibited)",
        executable: Boolean(field),
        mutation: { action: "set", field, value: -1, expectReject: true, ...statusRange },
      })
    );
  }

  // 4. Enum values
  if (Array.isArray(c.enumValues) && c.enumValues.length >= 2) {
    tests.push(
      makeTest(req, {
        title: `Valid enum value ("${c.enumValues[0]}") on "${fieldLabel}"`,
        kind: "positive",
        category: "Input Validation / Contract",
        severity: "Low",
        expectedResult: `Accepted (allowed values: ${c.enumValues.join(", ")})`,
        executable: Boolean(field),
        mutation: { action: "set", field, value: c.enumValues[0], expectReject: false },
      })
    );
    tests.push(
      makeTest(req, {
        title: `Disallowed enum value ("INVALID_ENUM_999") on "${fieldLabel}"`,
        kind: "negative",
        category: "Input Validation / Contract",
        severity: "Medium",
        expectedResult: expectedErrCode ? `Rejected with HTTP ${expectedErrCode}` : "Rejected with HTTP 400/422 (value not in allowed enum)",
        executable: Boolean(field),
        mutation: { action: "set", field, value: "INVALID_ENUM_999", expectReject: true, ...statusRange },
      })
    );
  }

  // 5. Format validation (email, phone, url, uuid, date, currency)
  if (c.formatSpec) {
    tests.push(
      makeTest(req, {
        title: `Invalid ${c.format} format ("${c.formatSpec.invalidSamples[0]}") on "${fieldLabel}"`,
        kind: "negative",
        category: "Input Validation / Format",
        severity: "Medium",
        expectedResult: expectedErrCode ? `Rejected with HTTP ${expectedErrCode}` : `Rejected with HTTP 400/422 (invalid ${c.format})`,
        executable: Boolean(field),
        mutation: { action: "set", field, value: c.formatSpec.invalidSamples[0], expectReject: true, ...statusRange },
      })
    );
  }

  // 6. Uniqueness
  if (c.unique) {
    tests.push(
      makeTest(req, {
        title: `Submit duplicate value for unique field "${fieldLabel}"`,
        kind: "negative",
        category: "API6:2023 Business Flows",
        severity: "Medium",
        expectedResult: c.statusCodes?.includes(409) ? "Rejected with HTTP 409 Conflict" : "Rejected with HTTP 409/400 (duplicate rejected)",
        executable: false,
      })
    );
  }

  // 7. Access Control (BOLA / BFLA / Mass Assignment)
  for (const ac of req.accessMatches || []) {
    if (ac.id === "bola") {
      tests.push(
        makeTest(req, {
          title: `BOLA: Access/modify another user's resource ID using User A's token`,
          kind: "negative",
          category: ac.owasp,
          severity: "Critical",
          expectedResult: "Rejected with HTTP 403 Forbidden or 404 Not Found (no cross-user data leakage)",
          executable: false,
        })
      );
    } else if (ac.id === "bfla") {
      tests.push(
        makeTest(req, {
          title: `BFLA: Invoke privileged/admin action with a standard non-admin user token`,
          kind: "negative",
          category: ac.owasp,
          severity: "Critical",
          expectedResult: "Rejected with HTTP 403 Forbidden",
          executable: false,
        })
      );
    } else if (ac.id === "mass_assignment_req") {
      tests.push(
        makeTest(req, {
          title: `Mass Assignment: Inject read-only/privileged field (isAdmin/role/price) in request body`,
          kind: "negative",
          category: ac.owasp,
          severity: "Critical",
          expectedResult: "Extra privileged field is ignored or rejected with HTTP 400 (never persisted)",
          executable: Boolean(field),
          mutation: field ? { action: "set", field, value: "admin", expectReject: true, ...statusRange } : null,
        })
      );
    }
  }

  // 8. Business Rules (Workflow, Idempotency, Rate Limit, Time Window, Financial)
  for (const br of req.businessMatches || []) {
    if (br.id === "state_transition") {
      tests.push(
        makeTest(req, {
          title: `Workflow bypass: Attempt forbidden state transition or out-of-order step`,
          kind: "negative",
          category: br.owasp,
          severity: "High",
          expectedResult: expectedErrCode ? `Rejected with HTTP ${expectedErrCode}` : "Rejected with HTTP 409/400 (invalid state transition)",
          executable: false,
        })
      );
    } else if (br.id === "idempotency") {
      tests.push(
        makeTest(req, {
          title: `Idempotency replay: Send identical request twice (and concurrently) with same key`,
          kind: "negative",
          category: br.owasp,
          severity: "High",
          expectedResult: "Second call returns original result or 409 without creating a duplicate side effect/charge",
          executable: false,
        })
      );
    } else if (br.id === "rate_limit") {
      tests.push(
        makeTest(req, {
          title: `Rate limit / quota burst: Exceed stated request quota in rapid succession`,
          kind: "negative",
          category: br.owasp,
          severity: "Medium",
          expectedResult: "Excess requests rejected with HTTP 429 Too Many Requests and Retry-After header",
          executable: false,
        })
      );
    } else if (br.id === "time_window") {
      tests.push(
        makeTest(req, {
          title: `Expiry boundary: Submit request/token immediately after stated time window expires`,
          kind: "negative",
          category: br.owasp,
          severity: "High",
          expectedResult: "Rejected with HTTP 400/401/410 (expired token/window not accepted)",
          executable: false,
        })
      );
    } else if (br.id === "financial") {
      tests.push(
        makeTest(req, {
          title: `Financial abuse: Test negative amount, >100% discount, or 3+ decimal rounding edge case`,
          kind: "negative",
          category: br.owasp,
          severity: "Critical",
          expectedResult: "Rejected with HTTP 400/422; total never becomes negative or bypasses payment",
          executable: Boolean(field),
          mutation: field ? { action: "set", field, value: -10.555, expectReject: true, ...statusRange } : null,
        })
      );
    }
  }

  // 9. Security / Auth & Error Handling
  for (const sec of req.securityMatches || []) {
    if (sec.id === "auth_token") {
      tests.push(
        makeTest(req, {
          title: `Auth check: Send request with missing, malformed, and expired token`,
          kind: "negative",
          category: sec.owasp,
          severity: "Critical",
          expectedResult: "Rejected with HTTP 401 Unauthorized",
          executable: false,
        })
      );
    } else if (sec.id === "password_lockout") {
      tests.push(
        makeTest(req, {
          title: `Brute-force / Lockout / OTP check: Exceed allowed failed attempts or reuse OTP`,
          kind: "negative",
          category: sec.owasp,
          severity: "High",
          expectedResult: "Account/OTP locked or throttled (HTTP 429/423); reused OTP rejected",
          executable: false,
        })
      );
    } else if (sec.id === "pii_masking") {
      tests.push(
        makeTest(req, {
          title: `PII & Sensitive Data check: Verify sensitive fields are masked/omitted in responses & errors`,
          kind: "positive",
          category: sec.owasp,
          severity: "High",
          expectedResult: "Response masks or omits PII/secrets and never leaks stack traces",
          executable: false,
        })
      );
    }
  }

  if (req.types.includes("error_handling") && tests.length === 0) {
    const code = expectedErrCode || c.statusCodes?.[0] || 400;
    tests.push(
      makeTest(req, {
        title: `Error contract: Trigger error condition and verify HTTP ${code} with clean error body`,
        kind: "negative",
        category: "API8:2023 Security Misconfiguration",
        severity: "Medium",
        expectedResult: `Returns HTTP ${code} with expected error structure and no internal stack trace`,
        executable: false,
      })
    );
  }

  // Fallback for general obligation requirement that had no specific constraint matched
  if (tests.length === 0 && req.types.includes("obligation")) {
    tests.push(
      makeTest(req, {
        title: `Verify requirement (${req.reqId}): ${req.quote.slice(0, 72)}${req.quote.length > 72 ? "…" : ""}`,
        kind: req.obligation === "prohibition" ? "negative" : "positive",
        category: "Functional / Contract",
        severity: req.obligation === "prohibition" ? "High" : "Medium",
        expectedResult: req.obligation === "prohibition" ? "Prohibited behavior is blocked by the server" : "Endpoint satisfies stated requirement",
        executable: false,
      })
    );
  }

  return tests;
}

/**
 * Extracts testable requirement items and generates linked tests from a parsed document.
 */
function analyzeDocument(doc, endpointFields = []) {
  const requirements = [];
  const tests = [];
  let autoSeq = 1;

  for (const blk of doc.blocks || []) {
    if (blk.type === "heading") continue;

    // Case A: Structured Field Table Row
    if (blk.type === "table_row" && blk.tableData && blk.tableData.isFieldTable && blk.tableData.fieldName) {
      const td = blk.tableData;
      const fullText = `${td.fieldName} (${td.fieldType}): ${td.required === true ? "Required" : td.required === false ? "Optional" : ""}. ${td.constraints}`.trim();
      const constraints = extractConstraintsFromText(fullText);
      const idMatch = blk.text.match(rules.REQ_ID_PATTERN);
      const reqId = idMatch ? idMatch[1].toUpperCase() : `TBL-${String(autoSeq++).padStart(2, "0")}`;
      const mappedField = fuzzyMatchField(td.fieldName, fullText, endpointFields);

      const types = ["field_constraint"];
      if (td.required !== null) types.push("obligation");

      const reqItem = {
        id: "req_" + crypto.randomUUID().slice(0, 8),
        reqId,
        docId: doc.id,
        docName: doc.name,
        blockId: blk.id,
        section: blk.section,
        page: blk.page,
        line: blk.line,
        quote: blk.text,
        candidateField: td.fieldName,
        mappedField,
        required: td.required,
        obligation: td.required === true ? "mandatory" : td.required === false ? "optional" : null,
        types,
        constraints,
        accessMatches: rules.ACCESS_CONTROL_RULES.filter((r) => r.regex.test(fullText)),
        businessMatches: rules.BUSINESS_RULE_PATTERNS.filter((r) => r.regex.test(fullText)),
        securityMatches: rules.SECURITY_AUTH_RULES.filter((r) => r.regex.test(fullText)),
      };

      const gen = generateTestsForRequirement(reqItem);
      if (gen.length > 0) {
        requirements.push(reqItem);
        tests.push(...gen);
      }
      continue;
    }

    // Case B: Prose / List Item -> split into sentences and evaluate rules
    const sentences = splitSentences(blk.text);
    for (const sentence of sentences) {
      const obligationHit = rules.OBLIGATION_RULES.find((r) => r.regex.test(sentence));
      const constraints = extractConstraintsFromText(sentence);
      const accessMatches = rules.ACCESS_CONTROL_RULES.filter((r) => r.regex.test(sentence));
      const businessMatches = rules.BUSINESS_RULE_PATTERNS.filter((r) => r.regex.test(sentence));
      const securityMatches = rules.SECURITY_AUTH_RULES.filter((r) => r.regex.test(sentence));
      const hasErrorHandling = (constraints.statusCodes && constraints.statusCodes.length > 0) || rules.ERROR_HANDLING_PATTERNS.noStackTrace.test(sentence);
      const hasFieldConstraints =
        constraints.maxLength !== undefined ||
        constraints.minLength !== undefined ||
        constraints.minNum !== undefined ||
        constraints.maxNum !== undefined ||
        Boolean(constraints.nonNegative) ||
        Boolean(constraints.enumValues) ||
        Boolean(constraints.format) ||
        Boolean(constraints.unique) ||
        Boolean(constraints.regex);

      const types = [];
      if (obligationHit) types.push("obligation");
      if (hasFieldConstraints) types.push("field_constraint");
      if (accessMatches.length) types.push("access_control");
      if (businessMatches.length) types.push("business_rule");
      if (hasErrorHandling) types.push("error_handling");
      if (securityMatches.length) types.push("security_auth");

      // Only extract if at least one rule matched (avoids noise on intro/overview prose)
      if (types.length === 0) continue;
      // Skip weak "optional" or "should" alone without a concrete rule or explicit REQ ID
      const idMatch = sentence.match(rules.REQ_ID_PATTERN) || blk.text.match(rules.REQ_ID_PATTERN);
      if (types.length === 1 && types[0] === "obligation" && obligationHit.id === "optional" && !idMatch) continue;

      const reqId = idMatch ? idMatch[1].toUpperCase() : `REQ-${String(autoSeq++).padStart(2, "0")}`;
      const mappedField = fuzzyMatchField(null, sentence, endpointFields);

      const reqItem = {
        id: "req_" + crypto.randomUUID().slice(0, 8),
        reqId,
        docId: doc.id,
        docName: doc.name,
        blockId: blk.id,
        section: blk.section,
        page: blk.page,
        line: blk.line,
        quote: sentence,
        candidateField: mappedField,
        mappedField,
        required: obligationHit?.id === "mandatory" && /\b(is\s+required|mandatory|required\s+field)\b/i.test(sentence) ? true : null,
        obligation: obligationHit ? obligationHit.id : null,
        types,
        constraints,
        accessMatches,
        businessMatches,
        securityMatches,
      };

      const gen = generateTestsForRequirement(reqItem);
      if (gen.length > 0) {
        requirements.push(reqItem);
        tests.push(...gen);
      }
    }
  }

  return { requirements, tests };
}

/**
 * Re-maps existing requirements & tests against a newly imported endpoint's fields.
 */
function remapAgainstEndpoint(requirements, tests, endpointFields = []) {
  const reqMap = new Map();
  for (const r of requirements) {
    const matched = fuzzyMatchField(r.candidateField, r.quote, endpointFields);
    if (matched) r.mappedField = matched;
    reqMap.set(r.id, r);
  }
  const updatedTests = [];
  for (const r of requirements) {
    const existingForReq = tests.filter((t) => t.reqId === r.reqId && t.docId === r.docId);
    // Re-generate executable flag/mutation if field newly mapped and user hasn't customized it
    if (r.mappedField && existingForReq.every((t) => !t.userEdited)) {
      updatedTests.push(...generateTestsForRequirement(r));
    } else {
      for (const t of existingForReq) {
        if (!t.mappedField && r.mappedField) t.mappedField = r.mappedField;
        updatedTests.push(t);
      }
    }
  }
  return { requirements, tests: updatedTests };
}

module.exports = {
  analyzeDocument,
  remapAgainstEndpoint,
  fuzzyMatchField,
};
