/**
 * Parses a pasted cURL command into { method, url, headers, body, bodyRaw }.
 */
function tokenizeShell(input) {
  // Handle line continuations (backslash + newline)
  const cleaned = input.replace(/\\\r?\n/g, " ").trim();
  const tokens = [];
  let cur = "";
  let quote = null;
  let escape = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escape) {
      cur += ch;
      escape = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

function parseCurl(curlText) {
  if (!curlText || typeof curlText !== "string") {
    throw new Error("Please paste a cURL command.");
  }
  const tokens = tokenizeShell(curlText);
  if (tokens.length === 0) {
    throw new Error("Empty cURL command.");
  }
  let idx = 0;
  if (tokens[0].toLowerCase() === "curl") idx = 1;

  let method = null;
  let url = "";
  const headers = {};
  const dataParts = [];

  for (let i = idx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "-X" || t === "--request") {
      method = (tokens[++i] || "GET").toUpperCase();
    } else if (t === "-H" || t === "--header") {
      const h = tokens[++i] || "";
      const colon = h.indexOf(":");
      if (colon > 0) {
        const k = h.slice(0, colon).trim();
        const v = h.slice(colon + 1).trim();
        headers[k] = v;
      }
    } else if (
      t === "-d" ||
      t === "--data" ||
      t === "--data-raw" ||
      t === "--data-binary" ||
      t === "--data-ascii" ||
      t === "--data-urlencode"
    ) {
      dataParts.push(tokens[++i] || "");
    } else if (t === "--json") {
      dataParts.push(tokens[++i] || "");
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      headers["Accept"] = headers["Accept"] || "application/json";
    } else if (t === "-u" || t === "--user") {
      const creds = tokens[++i] || "";
      headers["Authorization"] = "Basic " + Buffer.from(creds).toString("base64");
    } else if (t === "-A" || t === "--user-agent") {
      headers["User-Agent"] = tokens[++i] || "";
    } else if (t === "-b" || t === "--cookie") {
      headers["Cookie"] = tokens[++i] || "";
    } else if (t === "--url") {
      url = tokens[++i] || "";
    } else if (t === "-G" || t === "--get") {
      method = "GET";
    } else if (t.startsWith("-")) {
      // Skip known flags that take an argument
      if (["-o", "--output", "-m", "--max-time", "--connect-timeout", "-x", "--proxy"].includes(t)) {
        i++;
      }
    } else if (!url && /^https?:\/\//i.test(t)) {
      url = t;
    } else if (!url && /^[a-zA-Z0-9.-]+(:\d+)?\//.test(t)) {
      url = "http://" + t;
    }
  }

  if (!url) {
    throw new Error("Could not find a URL in that cURL command.");
  }

  const bodyRaw = dataParts.join("&");
  if (!method) {
    method = bodyRaw ? "POST" : "GET";
  }

  let body = null;
  if (bodyRaw) {
    try {
      body = JSON.parse(bodyRaw);
    } catch {
      body = null;
    }
  }

  return {
    name: `${method} ${url}`,
    method,
    url,
    headers,
    body,
    bodyRaw,
  };
}

module.exports = { parseCurl };
