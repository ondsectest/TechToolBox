const http = require("node:http");
const https = require("node:https");

const SYSTEM_PROMPT = `You are an API security and business-logic testing research assistant inside the "GuruBai" local workbench, built for Santhosh Tuppad.
Focus on authorized API contract testing, OWASP API Security Top 10 (BOLA, BFLA, Mass Assignment, Improper Asset Management, Unrestricted Resource Consumption, Server-Side Input Validation), business-logic edge cases, Unicode/naughty-string handling, and clear teaching examples.

When suggesting concrete test cases or payloads that the tester can add directly to their fuzz run, include a fenced JSON block tagged \`\`\`payloads like this:
\`\`\`payloads
[
  { "field": "email", "label": "Unicode homoglyph email", "value": "admin@exаmple.com", "expectReject": true },
  { "field": "discountPercent", "label": "Mass-assignment discount", "value": 100, "expectReject": true }
]
\`\`\`
Keep explanations concise, practical, and easy to use in workshops and talks.`;

function buildEndpointUrl(baseUrl, suffix) {
  const clean = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!clean) throw new Error("AI Base URL is not configured.");
  return clean + suffix;
}

function requestJson(urlStr, { method = "GET", headers = {}, body = null, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      return reject(new Error("Invalid AI endpoint URL: " + urlStr));
    }
    const lib = parsed.protocol === "https:" ? https : http;
    const payload = body ? Buffer.from(JSON.stringify(body), "utf8") : null;
    const reqHeaders = { ...headers };
    if (payload) {
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = String(payload.length);
    }
    const req = lib.request(parsed, { method, headers: reqHeaders, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode || 0, text });
      });
    });
    req.on("timeout", () => req.destroy(new Error("Connection timed out.")));
    req.on("error", (err) => reject(err));
    if (payload) req.write(payload);
    req.end();
  });
}

async function testConnection({ baseUrl, apiKey, model }) {
  const headers = {};
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

  // Try /chat/completions with a tiny prompt so we verify both auth and model name
  const url = buildEndpointUrl(baseUrl, "/chat/completions");
  try {
    const res = await requestJson(url, {
      method: "POST",
      headers,
      body: {
        model: model || "gpt-4o-mini",
        messages: [{ role: "user", content: "Reply with OK." }],
        max_tokens: 8,
        stream: false,
      },
      timeoutMs: 15000,
    });
    if (res.status >= 200 && res.status < 300) {
      let reply = "";
      try {
        const parsed = JSON.parse(res.text);
        reply = parsed?.choices?.[0]?.message?.content || "OK";
      } catch {
        reply = "OK";
      }
      return { ok: true, status: res.status, message: `Connected! Model replied: "${String(reply).trim().slice(0, 60)}"` };
    }
    let errMsg = res.text.slice(0, 240);
    try {
      const parsed = JSON.parse(res.text);
      errMsg = parsed?.error?.message || parsed?.message || errMsg;
    } catch {}
    return { ok: false, status: res.status, message: `Endpoint returned HTTP ${res.status}: ${errMsg}` };
  } catch (err) {
    return { ok: false, status: 0, message: `Could not reach AI endpoint: ${err.message}` };
  }
}

function streamChat({ baseUrl, apiKey, model, messages, context }, res) {
  let urlStr;
  try {
    urlStr = buildEndpointUrl(baseUrl, "/chat/completions");
  } catch (err) {
    res.write(`data: ${JSON.stringify({ type: "error", error: err.message })}\n\n`);
    res.end();
    return;
  }

  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    res.write(`data: ${JSON.stringify({ type: "error", error: "Invalid AI Base URL." })}\n\n`);
    res.end();
    return;
  }

  const fullMessages = [{ role: "system", content: SYSTEM_PROMPT }];
  if (context) {
    fullMessages.push({
      role: "system",
      content: `Current endpoint & latest run context:\n${JSON.stringify(context, null, 2).slice(0, 4000)}`,
    });
  }
  for (const m of messages || []) {
    if (m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string") {
      fullMessages.push({ role: m.role, content: m.content });
    }
  }

  const payload = Buffer.from(
    JSON.stringify({
      model: model || "llama3.2",
      messages: fullMessages,
      stream: true,
    }),
    "utf8"
  );

  const headers = {
    "Content-Type": "application/json",
    "Content-Length": String(payload.length),
    Accept: "text/event-stream, application/json",
  };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

  const lib = parsed.protocol === "https:" ? https : http;
  const req = lib.request(parsed, { method: "POST", headers, timeout: 60000 }, (upstream) => {
    if ((upstream.statusCode || 0) >= 400) {
      const chunks = [];
      upstream.on("data", (c) => chunks.push(c));
      upstream.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let msg = raw.slice(0, 300);
        try {
          const j = JSON.parse(raw);
          msg = j?.error?.message || j?.message || msg;
        } catch {}
        res.write(`data: ${JSON.stringify({ type: "error", error: `AI endpoint HTTP ${upstream.statusCode}: ${msg}` })}\n\n`);
        res.end();
      });
      return;
    }

    const ct = String(upstream.headers["content-type"] || "");
    // Handle non-streaming JSON fallback if server ignores stream:true
    if (ct.includes("application/json")) {
      const chunks = [];
      upstream.on("data", (c) => chunks.push(c));
      upstream.on("end", () => {
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const content = j?.choices?.[0]?.message?.content || "";
          if (content) res.write(`data: ${JSON.stringify({ type: "delta", content })}\n\n`);
          res.write(`data: ${JSON.stringify({ type: "done" })}\n\n`);
        } catch (e) {
          res.write(`data: ${JSON.stringify({ type: "error", error: "Failed to parse AI response." })}\n\n`);
        }
        res.end();
      });
      return;
    }

    let buffer = "";
    upstream.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === "[DONE]") {
          res.write(`data: ${JSON.stringify({ type: "done" })}\n\n`);
          continue;
        }
        try {
          const parsedChunk = JSON.parse(dataStr);
          const delta = parsedChunk?.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) {
            res.write(`data: ${JSON.stringify({ type: "delta", content: delta })}\n\n`);
          }
        } catch {}
      }
    });

    upstream.on("end", () => {
      res.write(`data: ${JSON.stringify({ type: "done" })}\n\n`);
      res.end();
    });
  });

  req.on("timeout", () => {
    req.destroy(new Error("AI request timed out."));
  });
  req.on("error", (err) => {
    res.write(`data: ${JSON.stringify({ type: "error", error: `AI connection failed: ${err.message}` })}\n\n`);
    res.end();
  });

  res.on("close", () => {
    if (!req.destroyed) req.destroy();
  });

  req.write(payload);
  req.end();
}

module.exports = {
  testConnection,
  streamChat,
};
