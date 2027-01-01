const yaml = require("js-yaml");
const http = require("node:http");
const https = require("node:https");

function parseSpecText(text) {
  if (!text || typeof text !== "string") {
    throw new Error("OpenAPI/Swagger content is empty.");
  }
  const trimmed = text.trim();
  let spec;
  if (trimmed.startsWith("{")) {
    spec = JSON.parse(trimmed);
  } else {
    spec = yaml.load(trimmed);
  }
  if (!spec || typeof spec !== "object" || (!spec.openapi && !spec.swagger)) {
    throw new Error("Not a valid OpenAPI 3.x or Swagger 2.0 document (missing openapi or swagger field).");
  }
  return spec;
}

function fetchSpecUrl(specUrl, ignoreTls = false) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(specUrl);
    } catch {
      return reject(new Error("Invalid spec URL."));
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return reject(new Error("Only http:// and https:// URLs are supported."));
    }
    const lib = parsed.protocol === "https:" ? https : http;
    const req = lib.request(
      parsed,
      {
        method: "GET",
        timeout: 15000,
        rejectUnauthorized: !ignoreTls,
        headers: { Accept: "application/json, application/yaml, text/yaml, */*" },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const nextUrl = new URL(res.headers.location, parsed).toString();
          return resolve(fetchSpecUrl(nextUrl, ignoreTls));
        }
        const chunks = [];
        let total = 0;
        res.on("data", (c) => {
          total += c.length;
          if (total <= 5 * 1024 * 1024) chunks.push(c);
        });
        res.on("end", () => {
          if (res.statusCode >= 400) {
            return reject(new Error(`Spec URL returned HTTP ${res.statusCode}`));
          }
          resolve(Buffer.concat(chunks).toString("utf8"));
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("Timed out fetching spec URL."));
    });
    req.on("error", reject);
    req.end();
  });
}

function resolveRef(spec, schema, seen = new Set()) {
  if (!schema || typeof schema !== "object") return schema;
  if (schema.$ref && typeof schema.$ref === "string" && schema.$ref.startsWith("#/")) {
    if (seen.has(schema.$ref)) return {};
    seen.add(schema.$ref);
    const parts = schema.$ref
      .slice(2)
      .split("/")
      .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    let cur = spec;
    for (const p of parts) {
      if (cur && typeof cur === "object") cur = cur[p];
      else return {};
    }
    return resolveRef(spec, cur, seen);
  }
  if (Array.isArray(schema.allOf)) {
    const merged = { type: "object", properties: {}, required: [] };
    for (const sub of schema.allOf) {
      const r = resolveRef(spec, sub, new Set(seen));
      if (r && r.properties) Object.assign(merged.properties, r.properties);
      if (r && Array.isArray(r.required)) merged.required.push(...r.required);
    }
    merged.required = [...new Set(merged.required)];
    return merged;
  }
  return schema;
}

function buildSampleAndFields(spec, rawSchema, prefix = "", depth = 0) {
  if (depth > 6) return { sample: null, fields: [] };
  const schema = resolveRef(spec, rawSchema);
  if (!schema || typeof schema !== "object") return { sample: null, fields: [] };

  const fields = [];
  const type = schema.type || (schema.properties ? "object" : schema.items ? "array" : "string");

  if (type === "object" || schema.properties) {
    const obj = {};
    const reqSet = new Set(Array.isArray(schema.required) ? schema.required : []);
    const props = schema.properties || {};
    for (const [key, propSchemaRaw] of Object.entries(props)) {
      const propSchema = resolveRef(spec, propSchemaRaw);
      const pathStr = prefix ? `${prefix}.${key}` : key;
      const required = reqSet.has(key);
      const propType = propSchema?.type || (propSchema?.properties ? "object" : propSchema?.items ? "array" : "string");
      fields.push({
        path: pathStr,
        required,
        type: propType,
        description: propSchema?.description || "",
      });
      const child = buildSampleAndFields(spec, propSchema, pathStr, depth + 1);
      obj[key] = child.sample;
      fields.push(...child.fields);
    }
    return { sample: schema.example !== undefined ? schema.example : obj, fields };
  }

  if (type === "array") {
    const itemPath = prefix ? `${prefix}[0]` : "[0]";
    const child = buildSampleAndFields(spec, schema.items || { type: "string" }, itemPath, depth + 1);
    return {
      sample: schema.example !== undefined ? schema.example : [child.sample],
      fields: child.fields,
    };
  }

  if (schema.example !== undefined) return { sample: schema.example, fields };
  if (schema.default !== undefined) return { sample: schema.default, fields };
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return { sample: schema.enum[0], fields };

  if (type === "integer" || type === "number") return { sample: type === "integer" ? 25 : 19.99, fields };
  if (type === "boolean") return { sample: true, fields };
  if (schema.format === "email") return { sample: "tester@example.com", fields };
  if (schema.format === "uuid") return { sample: "550e8400-e29b-41d4-a716-446655440000", fields };
  if (schema.format === "date") return { sample: "2026-12-31", fields };
  if (schema.format === "date-time") return { sample: "2026-12-31T10:00:00Z", fields };
  if (schema.format === "uri" || schema.format === "url") return { sample: "https://example.com", fields };
  return { sample: "sample_value", fields };
}

function getBaseUrl(spec, sourceUrl) {
  // OpenAPI 3.x
  if (Array.isArray(spec.servers) && spec.servers.length > 0 && spec.servers[0].url) {
    let srv = spec.servers[0].url;
    if (srv.startsWith("/") && sourceUrl) {
      try {
        const u = new URL(sourceUrl);
        return u.origin + srv.replace(/\/$/, "");
      } catch {
        return srv.replace(/\/$/, "");
      }
    }
    return srv.replace(/\/$/, "");
  }
  // Swagger 2.0
  if (spec.host) {
    const scheme = Array.isArray(spec.schemes) && spec.schemes[0] ? spec.schemes[0] : "https";
    const basePath = spec.basePath || "";
    return `${scheme}://${spec.host}${basePath}`.replace(/\/$/, "");
  }
  if (sourceUrl) {
    try {
      return new URL(sourceUrl).origin;
    } catch {
      return "";
    }
  }
  return "";
}

function extractOperations(spec, sourceUrl = "") {
  const baseUrl = getBaseUrl(spec, sourceUrl);
  const paths = spec.paths || {};
  const methods = ["get", "post", "put", "patch", "delete"];
  const operations = [];

  for (const [pathKey, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== "object") continue;
    for (const m of methods) {
      const op = pathItem[m];
      if (!op) continue;

      let bodySchema = null;
      // OpenAPI 3.x requestBody
      if (op.requestBody) {
        const rb = resolveRef(spec, op.requestBody);
        const jsonContent =
          rb?.content?.["application/json"] ||
          rb?.content?.["application/problem+json"] ||
          rb?.content?.["*/*"];
        if (jsonContent?.schema) {
          bodySchema = jsonContent.schema;
        }
      }
      // Swagger 2.0 body parameter
      const params = [...(pathItem.parameters || []), ...(op.parameters || [])].map((p) => resolveRef(spec, p));
      if (!bodySchema) {
        const bodyParam = params.find((p) => p && p.in === "body" && p.schema);
        if (bodyParam) bodySchema = bodyParam.schema;
      }

      const headers = { Accept: "application/json" };
      if (bodySchema) headers["Content-Type"] = "application/json";

      // Replace path params with example values
      let resolvedPath = pathKey;
      for (const p of params) {
        if (p && p.in === "path" && p.name) {
          const val = p.example ?? p.schema?.example ?? "123";
          resolvedPath = resolvedPath.replace(`{${p.name}}`, String(val));
        } else if (p && p.in === "header" && p.name) {
          headers[p.name] = String(p.example ?? p.schema?.example ?? "value");
        }
      }

      const { sample, fields } = bodySchema
        ? buildSampleAndFields(spec, bodySchema)
        : { sample: null, fields: [] };

      operations.push({
        id: op.operationId || `${m.toUpperCase()} ${pathKey}`,
        method: m.toUpperCase(),
        path: pathKey,
        url: baseUrl ? `${baseUrl}${resolvedPath}` : resolvedPath,
        summary: op.summary || op.description || `${m.toUpperCase()} ${pathKey}`,
        headers,
        body: sample,
        fields,
      });
    }
  }

  return {
    title: spec.info?.title || "Imported API",
    version: spec.info?.version || "",
    baseUrl,
    operations,
  };
}

module.exports = {
  parseSpecText,
  fetchSpecUrl,
  extractOperations,
};
