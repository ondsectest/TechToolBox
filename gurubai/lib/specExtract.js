const yaml = require("js-yaml");
const { assertSafeXml, stripXmlToText } = require("./safeXml");

function safeYamlLoad(text) {
  return yaml.load(String(text || ""), { schema: yaml.JSON_SCHEMA });
}

function isOpenApi(doc) {
  return Boolean(doc && typeof doc === "object" && (doc.openapi || doc.swagger));
}

function resolveRef(spec, node, seen = new Set()) {
  if (!node || typeof node !== "object") return node;
  if (node.$ref && typeof node.$ref === "string" && node.$ref.startsWith("#/")) {
    if (seen.has(node.$ref)) return {};
    seen.add(node.$ref);
    const parts = node.$ref
      .slice(2)
      .split("/")
      .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    let cur = spec;
    for (const p of parts) cur = cur && typeof cur === "object" ? cur[p] : undefined;
    return resolveRef(spec, cur, seen);
  }
  return node;
}

function constraintSentences(fieldPath, schema, required) {
  const lines = [];
  const name = fieldPath || "field";
  if (required) lines.push(`${name} is required.`);
  if (!schema || typeof schema !== "object") return lines;
  if (schema.type) lines.push(`${name} must be of type ${schema.type}.`);
  if (schema.format) lines.push(`${name} must use format ${schema.format}.`);
  if (schema.minLength !== undefined) lines.push(`${name} must be at least ${schema.minLength} characters.`);
  if (schema.maxLength !== undefined) lines.push(`${name} must be at most ${schema.maxLength} characters.`);
  if (schema.minimum !== undefined) lines.push(`${name} must be at least ${schema.minimum}.`);
  if (schema.maximum !== undefined) lines.push(`${name} must be at most ${schema.maximum}.`);
  if (schema.exclusiveMinimum !== undefined) lines.push(`${name} must be greater than ${schema.exclusiveMinimum}.`);
  if (schema.pattern) lines.push(`${name} must match the required pattern.`);
  if (Array.isArray(schema.enum) && schema.enum.length) {
    lines.push(`${name} must be one of: ${schema.enum.join(", ")}.`);
  }
  if (schema.description) lines.push(`${name}: ${schema.description}`);
  return lines;
}

function walkSchema(spec, schema, prefix, requiredSet, out, depth = 0) {
  if (depth > 8) return;
  const resolved = resolveRef(spec, schema);
  if (!resolved || typeof resolved !== "object") return;
  const props = resolved.properties || {};
  const req = new Set([...(requiredSet || []), ...(Array.isArray(resolved.required) ? resolved.required : [])]);
  for (const [key, raw] of Object.entries(props)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const child = resolveRef(spec, raw) || {};
    out.push(...constraintSentences(path, child, req.has(key)));
    if (child.properties) walkSchema(spec, child, path, child.required, out, depth + 1);
    if (child.items) walkSchema(spec, child.items, path + "[]", [], out, depth + 1);
  }
}

function extractOpenApiRequirements(spec) {
  const blocks = [];
  let seq = 1;
  const title = spec.info?.title || "OpenAPI Specification";
  blocks.push({ id: "blk_" + seq++, type: "heading", section: title, page: null, line: 1, text: title });

  const paths = spec.paths || {};
  const methods = ["get", "post", "put", "patch", "delete", "head", "options"];
  let line = 2;
  for (const [pathKey, item] of Object.entries(paths)) {
    if (!item || typeof item !== "object") continue;
    for (const method of methods) {
      const op = item[method];
      if (!op) continue;
      const section = `${method.toUpperCase()} ${pathKey}`;
      blocks.push({ id: "blk_" + seq++, type: "heading", section, page: null, line: line++, text: section });
      if (op.summary) {
        blocks.push({ id: "blk_" + seq++, type: "paragraph", section, page: null, line: line++, text: String(op.summary) });
      }
      if (op.description) {
        blocks.push({ id: "blk_" + seq++, type: "paragraph", section, page: null, line: line++, text: String(op.description) });
      }

      const params = [...(item.parameters || []), ...(op.parameters || [])];
      for (const raw of params) {
        const p = resolveRef(spec, raw) || {};
        const schema = resolveRef(spec, p.schema || p) || {};
        const sentences = constraintSentences(p.name || "parameter", schema, Boolean(p.required));
        if (p.description) sentences.push(`${p.name}: ${p.description}`);
        for (const text of sentences) {
          blocks.push({ id: "blk_" + seq++, type: "list_item", section, page: null, line: line++, text });
        }
      }

      let bodySchema = null;
      if (op.requestBody) {
        const rb = resolveRef(spec, op.requestBody) || {};
        const content = rb.content || {};
        const json = content["application/json"] || content["application/problem+json"] || Object.values(content)[0];
        bodySchema = json?.schema || null;
        if (rb.required) {
          blocks.push({
            id: "blk_" + seq++,
            type: "list_item",
            section,
            page: null,
            line: line++,
            text: `${section} request body is required.`,
          });
        }
      } else if (Array.isArray(op.parameters)) {
        const bodyParam = op.parameters.map((p) => resolveRef(spec, p)).find((p) => p && p.in === "body");
        if (bodyParam) bodySchema = bodyParam.schema;
      }

      if (bodySchema) {
        const sentences = [];
        walkSchema(spec, bodySchema, "", [], sentences);
        for (const text of sentences) {
          blocks.push({ id: "blk_" + seq++, type: "list_item", section, page: null, line: line++, text });
        }
      }

      const responses = op.responses || {};
      for (const [code, raw] of Object.entries(responses)) {
        const resp = resolveRef(spec, raw) || {};
        const desc = resp.description ? ` ${resp.description}` : "";
        blocks.push({
          id: "blk_" + seq++,
          type: "list_item",
          section,
          page: null,
          line: line++,
          text: `${section} must return HTTP ${code}.${desc}`.trim(),
        });
      }
    }
  }

  const schemas = spec.components?.schemas || spec.definitions || {};
  for (const [name, schema] of Object.entries(schemas)) {
    const sentences = [];
    walkSchema(spec, schema, name, schema?.required, sentences);
    if (!sentences.length) continue;
    blocks.push({ id: "blk_" + seq++, type: "heading", section: name, page: null, line: line++, text: name });
    for (const text of sentences) {
      blocks.push({ id: "blk_" + seq++, type: "list_item", section: name, page: null, line: line++, text });
    }
  }

  return blocks;
}

function objectRows(value) {
  if (Array.isArray(value) && value.every((v) => v && typeof v === "object" && !Array.isArray(v))) {
    const headers = [...new Set(value.flatMap((row) => Object.keys(row)))];
    const rows = [headers, ...value.map((row) => headers.map((h) => (row[h] == null ? "" : String(row[h]))))];
    return rows;
  }
  if (value && typeof value === "object" && Array.isArray(value.requirements)) {
    return objectRows(value.requirements);
  }
  return null;
}

function collectRequirementStrings(value, out, depth = 0) {
  if (depth > 8 || value == null) return;
  if (typeof value === "string") {
    if (value.trim().length >= 8) out.push(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectRequirementStrings(item, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "string" && /requirement|description|constraint|acceptance|rule|must|shall/i.test(k + " " + v)) {
        out.push(`${k}: ${v}`);
      } else {
        collectRequirementStrings(v, out, depth + 1);
      }
    }
  }
}

function extractGraphqlRequirements(text) {
  const blocks = [];
  let seq = 1;
  let section = "GraphQL Schema";
  let line = 1;
  const lines = String(text || "").split(/\r?\n/);
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      line++;
      continue;
    }
    const typeMatch = trimmed.match(/^(type|input|interface|enum)\s+([A-Za-z_][\w]*)/);
    if (typeMatch) {
      section = `${typeMatch[1]} ${typeMatch[2]}`;
      blocks.push({ id: "blk_" + seq++, type: "heading", section, page: null, line, text: section });
      line++;
      continue;
    }
    const fieldMatch = trimmed.match(/^([A-Za-z_][\w]*)\s*(\([^)]*\))?\s*:\s*([A-Za-z_\[\]!][\w\[\]!]*)/);
    if (fieldMatch) {
      const name = fieldMatch[1];
      const gqlType = fieldMatch[3];
      const required = gqlType.endsWith("!");
      const bits = [`${name} must be of type ${gqlType.replace(/!/g, "")}.`];
      if (required) bits.unshift(`${name} is required.`);
      blocks.push({ id: "blk_" + seq++, type: "list_item", section, page: null, line, text: bits.join(" ") });
    } else if (trimmed.length >= 8) {
      blocks.push({ id: "blk_" + seq++, type: "paragraph", section, page: null, line, text: trimmed });
    }
    line++;
  }
  return blocks;
}

function extractRamlRequirements(doc) {
  const blocks = [];
  let seq = 1;
  let line = 1;
  const title = doc?.title || "RAML API";
  blocks.push({ id: "blk_" + seq++, type: "heading", section: title, page: null, line: line++, text: title });

  function walk(node, prefix) {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith("/") || ["get", "post", "put", "patch", "delete"].includes(key)) {
        const section = key.startsWith("/") ? `${prefix} ${key}`.trim() : `${key.toUpperCase()} ${prefix}`.trim();
        blocks.push({ id: "blk_" + seq++, type: "heading", section, page: null, line: line++, text: section });
        if (value && typeof value === "object") {
          if (value.description) {
            blocks.push({ id: "blk_" + seq++, type: "paragraph", section, page: null, line: line++, text: String(value.description) });
          }
          const body = value.body?.["application/json"] || value.body;
          const props = body?.properties || value.properties;
          if (props && typeof props === "object") {
            for (const [pname, pschema] of Object.entries(props)) {
              const required = pschema?.required !== false;
              const sentences = constraintSentences(pname, pschema || {}, required && pschema?.required !== false);
              if (pschema?.required === false) {
                sentences.unshift(`${pname} is optional.`);
              }
              for (const text of sentences) {
                blocks.push({ id: "blk_" + seq++, type: "list_item", section, page: null, line: line++, text });
              }
            }
          }
          walk(value, section);
        }
      }
    }
  }

  walk(doc, "");
  if (doc?.types && typeof doc.types === "object") {
    for (const [name, schema] of Object.entries(doc.types)) {
      const sentences = [];
      walkSchema({ components: { schemas: doc.types } }, schema, name, schema?.required ? Object.keys(schema.properties || {}).filter((k) => schema.properties[k]?.required) : [], sentences);
      blocks.push({ id: "blk_" + seq++, type: "heading", section: name, page: null, line: line++, text: name });
      for (const text of sentences) {
        blocks.push({ id: "blk_" + seq++, type: "list_item", section: name, page: null, line: line++, text });
      }
    }
  }
  return blocks;
}

function parseJsonOrYamlSpec(text, kind) {
  let doc;
  if (kind === "json") {
    doc = JSON.parse(text);
  } else {
    doc = safeYamlLoad(text);
  }
  if (isOpenApi(doc)) return { format: kind, blocks: extractOpenApiRequirements(doc) };
  if (doc && typeof doc === "object" && (doc.title || doc["#%RAML"] || kind === "raml")) {
    if (kind === "raml" || doc["#%RAML"] || doc.baseUri) {
      return { format: "raml", blocks: extractRamlRequirements(doc) };
    }
  }
  const rows = objectRows(doc);
  return { format: kind, doc, rows };
}

function xmlToRequirementText(xml) {
  return stripXmlToText(assertSafeXml(xml));
}

module.exports = {
  safeYamlLoad,
  isOpenApi,
  extractOpenApiRequirements,
  extractGraphqlRequirements,
  extractRamlRequirements,
  parseJsonOrYamlSpec,
  objectRows,
  collectRequirementStrings,
  xmlToRequirementText,
};
