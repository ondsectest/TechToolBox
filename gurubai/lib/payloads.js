const fs = require("node:fs");
const path = require("node:path");

let BLNS_LIST = [];
try {
  BLNS_LIST = JSON.parse(fs.readFileSync(path.join(__dirname, "blns.json"), "utf8"));
} catch {
  BLNS_LIST = [];
}

const CATEGORIES = [
  {
    id: "key_removal",
    label: "Key Removal (Missing Fields)",
    group: "Structure & Contract",
    defaultEnabled: true,
    description: "Removes each key one at a time — especially mandatory fields — to catch missing server-side validation.",
  },
  {
    id: "null_empty",
    label: "Null & Empty Values",
    group: "Structure & Contract",
    defaultEnabled: true,
    description: "Sets each key to null, empty string, empty array [], and empty object {}.",
  },
  {
    id: "type_confusion",
    label: "Type Confusion",
    group: "Structure & Contract",
    defaultEnabled: true,
    description: "Replaces values with the wrong JSON type (string <-> number <-> boolean <-> object <-> array).",
  },
  {
    id: "boundary_numbers",
    label: "Boundary Numbers",
    group: "Structure & Contract",
    defaultEnabled: true,
    description: "Tests 0, -1, huge integers, floats, scientific notation, and NaN/Infinity strings.",
  },
  {
    id: "mass_assignment",
    label: "Mass Assignment (Extra Keys)",
    group: "Structure & Contract",
    defaultEnabled: true,
    description: "Injects unexpected privileged keys (isAdmin, role, price, userId, verified, permissions).",
  },
  {
    id: "duplicated_keys",
    label: "Duplicated JSON Keys",
    group: "Structure & Contract",
    defaultEnabled: true,
    description: "Sends raw JSON containing the same key twice with different values to catch parser discrepancies.",
  },
  {
    id: "case_variations",
    label: "Key Case Variations",
    group: "Structure & Contract",
    defaultEnabled: true,
    description: "Renames keys with UPPERCASE / TitleCase to test case-sensitive vs case-insensitive validation.",
  },
  {
    id: "long_strings",
    label: "Very Long Strings",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Sends 1 KB, 10 KB, and 64 KB strings to test length limits and buffer handling.",
  },
  {
    id: "emoji",
    label: "Emoji & Astral Unicode",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Tests 4-byte UTF-8 emojis, ZWJ families, and skin-tone modifiers (often breaks UTF8MB3 DBs).",
  },
  {
    id: "rtl_bidi",
    label: "Zero-Width & RTL / Bidi",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Zero-width spaces, BOM, and right-to-left override characters.",
  },
  {
    id: "arabic",
    label: "Arabic Script",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Arabic text, diacritics, and mixed RTL/LTR strings.",
  },
  {
    id: "chinese",
    label: "Chinese / CJK",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Simplified/Traditional Chinese and fullwidth CJK characters.",
  },
  {
    id: "indic",
    label: "Kannada & Devanagari",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Kannada (ಸಂತೋಷ್) and Devanagari (नमस्ते) multi-codepoint ligatures and vowel signs.",
  },
  {
    id: "wingdings_symbols",
    label: "Wingdings & Symbols",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Dingbats, Wingdings-style pictographs, mathematical symbols, and box-drawing glyphs.",
  },
  {
    id: "zalgo",
    label: "Zalgo / Combining Marks",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Stacked Unicode combining diacritical marks that stress renderers and length counters.",
  },
  {
    id: "control_chars",
    label: "Control Chars & Null Bytes",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Null byte (\\u0000), CRLF, bell, ESC/ANSI sequences, and vertical tab.",
  },
  {
    id: "unicode_norm",
    label: "Unicode Normalization Tricks",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Fullwidth Latin, compatibility ligatures, and homoglyphs (NFKC/NFC normalization edge cases).",
  },
  {
    id: "format_strings",
    label: "Format & Template Strings",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Printf-style (%s%n), brace templates ({0}, {{7*7}}, ${7*7}) for input validation checks.",
  },
  {
    id: "special_chars",
    label: "Special-Character Validation Probes",
    group: "Naughty Strings",
    defaultEnabled: true,
    description: "Quotes, angle brackets, slashes, backticks, semicolons, and path-like characters.",
  },
  {
    id: "blns_full",
    label: `Full Big List of Naughty Strings (${BLNS_LIST.length} strings)`,
    group: "Naughty Strings",
    defaultEnabled: false,
    description: "Runs the complete MIT-licensed Big List of Naughty Strings against each string field (can generate many requests).",
  },
];

const NAUGHTY_SETS = {
  emoji: [
    "🔥💀🚀",
    "👨‍👩‍👧‍👦🏳️‍🌈",
    "🎉👍🏽💯",
    "😀".repeat(20),
  ],
  rtl_bidi: [
    "admin\u200B",
    "\uFEFFtest",
    "\u202Egnirts_desrever\u202C",
    "user\u200E\u200Fname",
  ],
  arabic: [
    "مرحبا بالعالم",
    "تست 123 اختبار",
    "بِسْمِ اللّٰهِ الرَّحْمٰنِ الرَّحِيْمِ",
  ],
  chinese: [
    "中文测试数据",
    "繁體中文測試",
    "表ポあA鷗ŒéＢ逍Üßªąñ",
  ],
  indic: [
    "ಸಂತೋಷ್ ತುಪ್ಪದ್",
    "ಬೆಂಗಳೂರು ಪರೀಕ್ಷೆ",
    "नमस्ते दुनिया परीक्षण",
  ],
  wingdings_symbols: [
    "✌✋💣✈☼❄✝✞",
    "★☆☎☏☜☞☠☢☣",
    "∀∃∈∉∑∏√∞≈≠≤≥",
  ],
  zalgo: [
    "Z̵̢̡̨̛̤̱̦̣̭̼̳̲̥̖̪̘a̸̡̧̛̛̖̘̙̦̝̭̠̟l̴̢̨̛̗̘̟̩̯̜g̷̡̧̛̤̫̮̼ơ̵̧̢̠̬̜",
    "ẗ́̈́̈́̈́̈́̈́̈́̈́̈́̈́e̶̶̶̶̶̶̶̶s̶̶̶̶t̶̶̶̶",
  ],
  control_chars: [
    "test\u0000null",
    "line1\r\nInjected-Header: true",
    "\u0007\u0008\u001b[31mred\u001b[0m",
  ],
  unicode_norm: [
    "ａｄｍｉｎ",
    "ﬁle_name",
    "аdmin",
  ],
  format_strings: [
    "%s%s%s%s%s",
    "{0}{1}{2}",
    "{{7*7}}",
    "${7*7}",
  ],
  special_chars: [
    "'\"<>\x60;&|\\/",
    "../../../etc/hosts",
    "a' OR '1'='1",
    "<img src=x>",
  ],
  long_strings: [
    "A".repeat(1024),
    "B".repeat(10240),
    "C".repeat(65536),
  ],
};

const MASS_ASSIGNMENT_KEYS = [
  { key: "isAdmin", value: true },
  { key: "role", value: "admin" },
  { key: "price", value: 0 },
  { key: "userId", value: 1 },
  { key: "verified", value: true },
  { key: "permissions", value: ["*"] },
];

function getValueType(val) {
  if (val === null) return "null";
  if (Array.isArray(val)) return "array";
  return typeof val;
}

function discoverFields(obj, prefix = "", depth = 0) {
  if (depth > 6 || obj === null || obj === undefined || typeof obj !== "object") {
    return [];
  }
  const fields = [];
  if (Array.isArray(obj)) {
    if (obj.length > 0) {
      const itemPath = prefix ? `${prefix}[0]` : "[0]";
      fields.push({ path: itemPath, type: getValueType(obj[0]), sampleValue: obj[0] });
      fields.push(...discoverFields(obj[0], itemPath, depth + 1));
    }
    return fields;
  }
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    fields.push({ path: p, type: getValueType(v), sampleValue: v });
    if (v && typeof v === "object") {
      fields.push(...discoverFields(v, p, depth + 1));
    }
  }
  return fields;
}

function parsePathSegments(pathStr) {
  const segs = [];
  const regex = /([^.\[\]]+)|\[(\d+)\]/g;
  let m;
  while ((m = regex.exec(pathStr)) !== null) {
    if (m[1] !== undefined) segs.push(m[1]);
    else if (m[2] !== undefined) segs.push(Number(m[2]));
  }
  return segs;
}

function cloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function setAtPath(root, pathStr, value) {
  const copy = cloneJson(root);
  const segs = parsePathSegments(pathStr);
  let cur = copy;
  for (let i = 0; i < segs.length - 1; i++) {
    if (cur === null || typeof cur !== "object") return copy;
    cur = cur[segs[i]];
  }
  if (cur !== null && typeof cur === "object" && segs.length > 0) {
    cur[segs[segs.length - 1]] = value;
  }
  return copy;
}

function deleteAtPath(root, pathStr) {
  const copy = cloneJson(root);
  const segs = parsePathSegments(pathStr);
  let cur = copy;
  for (let i = 0; i < segs.length - 1; i++) {
    if (cur === null || typeof cur !== "object") return copy;
    cur = cur[segs[i]];
  }
  if (cur !== null && typeof cur === "object" && segs.length > 0) {
    const last = segs[segs.length - 1];
    if (Array.isArray(cur) && typeof last === "number") {
      cur.splice(last, 1);
    } else {
      delete cur[last];
    }
  }
  return copy;
}

function renameKeyAtPath(root, pathStr, newKeyName) {
  const copy = cloneJson(root);
  const segs = parsePathSegments(pathStr);
  let cur = copy;
  for (let i = 0; i < segs.length - 1; i++) {
    if (cur === null || typeof cur !== "object") return copy;
    cur = cur[segs[i]];
  }
  if (cur !== null && typeof cur === "object" && !Array.isArray(cur) && segs.length > 0) {
    const last = segs[segs.length - 1];
    const val = cur[last];
    delete cur[last];
    cur[newKeyName] = val;
  }
  return copy;
}

function buildDuplicateKeyRawJson(root, topKey, secondValue) {
  const entries = Object.entries(root).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`);
  entries.push(`${JSON.stringify(topKey)}:${JSON.stringify(secondValue)}`);
  return "{" + entries.join(",") + "}";
}

function generateTestCases({ baseBody, fieldMeta = [], categories = [], customPayloads = [] }) {
  const catSet = new Set(categories);
  const cases = [];

  if (!baseBody || typeof baseBody !== "object") {
    return cases;
  }

  const discovered = discoverFields(baseBody);
  const metaMap = new Map(fieldMeta.map((f) => [f.path, f]));

  const fields = discovered.map((d) => {
    const m = metaMap.get(d.path);
    return {
      path: d.path,
      type: d.type,
      sampleValue: d.sampleValue,
      required: m ? Boolean(m.required) : false,
    };
  });

  let seq = 1;
  const pushCase = (c) => {
    cases.push({
      id: "tc_" + seq++,
      ...c,
    });
  };

  for (const field of fields) {
    const isTopLevelKey = !field.path.includes(".") && !field.path.includes("[");

    if (catSet.has("key_removal")) {
      pushCase({
        field: field.path,
        fieldRequired: field.required,
        category: "key_removal",
        label: `Remove ${field.required ? "mandatory " : ""}key "${field.path}"`,
        payloadPreview: "<REMOVED>",
        body: deleteAtPath(baseBody, field.path),
        expectReject: field.required,
      });
    }

    if (catSet.has("null_empty")) {
      const empties = [
        { name: "null", val: null },
        { name: '"" (empty string)', val: "" },
        { name: "[] (empty array)", val: [] },
        { name: "{} (empty object)", val: {} },
      ];
      for (const e of empties) {
        pushCase({
          field: field.path,
          fieldRequired: field.required,
          category: "null_empty",
          label: `Set "${field.path}" to ${e.name}`,
          payloadPreview: e.name,
          body: setAtPath(baseBody, field.path, e.val),
          expectReject: field.required || e.val === null || getValueType(e.val) !== field.type,
        });
      }
    }

    if (catSet.has("type_confusion")) {
      const wrongTypes = [];
      if (field.type !== "string") wrongTypes.push({ name: '"wrong_type_string"', val: "wrong_type_string" });
      if (field.type !== "number") wrongTypes.push({ name: "98765", val: 98765 });
      if (field.type !== "boolean") wrongTypes.push({ name: "true (boolean)", val: true });
      if (field.type !== "object") wrongTypes.push({ name: '{"nested":"obj"}', val: { nested: "obj" } });
      if (field.type !== "array") wrongTypes.push({ name: '["arr_item"]', val: ["arr_item"] });

      for (const wt of wrongTypes) {
        pushCase({
          field: field.path,
          fieldRequired: field.required,
          category: "type_confusion",
          label: `Type confusion on "${field.path}" -> ${wt.name}`,
          payloadPreview: wt.name,
          body: setAtPath(baseBody, field.path, wt.val),
          expectReject: true,
        });
      }
    }

    if (catSet.has("boundary_numbers") && field.type === "number") {
      const nums = [
        { name: "0", val: 0 },
        { name: "-1", val: -1 },
        { name: "-999999999", val: -999999999 },
        { name: "9007199254740991 (MAX_SAFE_INT)", val: 9007199254740991 },
        { name: "1e308", val: 1e308 },
        { name: "0.0000001", val: 0.0000001 },
        { name: '"NaN"', val: "NaN" },
        { name: '"Infinity"', val: "Infinity" },
      ];
      for (const n of nums) {
        pushCase({
          field: field.path,
          fieldRequired: field.required,
          category: "boundary_numbers",
          label: `Boundary number on "${field.path}" -> ${n.name}`,
          payloadPreview: n.name,
          body: setAtPath(baseBody, field.path, n.val),
          expectReject: typeof n.val === "string" || n.val < 0 || n.val > 1e15,
        });
      }
    }

    if (catSet.has("duplicated_keys") && isTopLevelKey) {
      const altVal = field.type === "number" ? -999 : "DUPLICATE_OVERRIDE";
      pushCase({
        field: field.path,
        fieldRequired: field.required,
        category: "duplicated_keys",
        label: `Duplicated JSON key "${field.path}"`,
        payloadPreview: `duplicate "${field.path}": ${JSON.stringify(altVal)}`,
        body: baseBody,
        rawBody: buildDuplicateKeyRawJson(baseBody, field.path, altVal),
        expectReject: false,
      });
    }

    if (catSet.has("case_variations") && !field.path.endsWith("]")) {
      const segs = parsePathSegments(field.path);
      const last = String(segs[segs.length - 1]);
      const upper = last.toUpperCase();
      if (upper !== last) {
        pushCase({
          field: field.path,
          fieldRequired: field.required,
          category: "case_variations",
          label: `Case variation "${field.path}" -> "${upper}"`,
          payloadPreview: `key renamed to "${upper}"`,
          body: renameKeyAtPath(baseBody, field.path, upper),
          expectReject: field.required,
        });
      }
    }

    if (field.type === "string") {
      for (const [catId, list] of Object.entries(NAUGHTY_SETS)) {
        if (!catSet.has(catId)) continue;
        for (const str of list) {
          const preview = str.length > 48 ? str.slice(0, 48) + `… (${str.length} chars)` : str;
          pushCase({
            field: field.path,
            fieldRequired: field.required,
            category: catId,
            label: `${catId} on "${field.path}"`,
            payloadPreview: preview,
            payloadValue: str,
            body: setAtPath(baseBody, field.path, str),
            expectReject: catId === "control_chars" || catId === "long_strings",
          });
        }
      }

      if (catSet.has("blns_full") && BLNS_LIST.length > 0) {
        for (const str of BLNS_LIST) {
          const preview = str.length > 48 ? str.slice(0, 48) + `… (${str.length} chars)` : str;
          pushCase({
            field: field.path,
            fieldRequired: field.required,
            category: "blns_full",
            label: `BLNS on "${field.path}"`,
            payloadPreview: preview,
            payloadValue: str,
            body: setAtPath(baseBody, field.path, str),
            expectReject: false,
          });
        }
      }
    }
  }

  if (catSet.has("mass_assignment") && !Array.isArray(baseBody)) {
    for (const ma of MASS_ASSIGNMENT_KEYS) {
      if (Object.prototype.hasOwnProperty.call(baseBody, ma.key)) continue;
      const mutated = cloneJson(baseBody);
      mutated[ma.key] = ma.value;
      pushCase({
        field: `+extra.${ma.key}`,
        fieldRequired: false,
        category: "mass_assignment",
        extraKey: ma.key,
        extraValue: ma.value,
        label: `Mass assignment extra key "${ma.key}": ${JSON.stringify(ma.value)}`,
        payloadPreview: `"${ma.key}": ${JSON.stringify(ma.value)}`,
        body: mutated,
        expectReject: true,
      });
    }
  }

  if (Array.isArray(customPayloads) && customPayloads.length > 0) {
    for (const cp of customPayloads) {
      if (!cp || (cp.value === undefined)) continue;
      const targetFields = cp.field && cp.field !== "*"
        ? fields.filter((f) => f.path === cp.field)
        : fields.filter((f) => f.type === "string");
      for (const f of targetFields) {
        pushCase({
          field: f.path,
          fieldRequired: f.required,
          category: "custom",
          label: cp.label || `Custom payload on "${f.path}"`,
          payloadPreview: String(cp.value).slice(0, 60),
          payloadValue: typeof cp.value === "string" ? cp.value : undefined,
          body: setAtPath(baseBody, f.path, cp.value),
          expectReject: cp.expectReject !== false,
        });
      }
      if (cp.field && cp.field !== "*" && targetFields.length === 0 && !Array.isArray(baseBody)) {
        const mutated = cloneJson(baseBody);
        mutated[cp.field] = cp.value;
        pushCase({
          field: `+extra.${cp.field}`,
          fieldRequired: false,
          category: "custom",
          extraKey: cp.field,
          extraValue: cp.value,
          label: cp.label || `Custom extra key "${cp.field}"`,
          payloadPreview: `"${cp.field}": ${JSON.stringify(cp.value)}`,
          body: mutated,
          expectReject: true,
        });
      }
    }
  }

  return cases;
}

module.exports = {
  CATEGORIES,
  BLNS_COUNT: BLNS_LIST.length,
  discoverFields,
  generateTestCases,
  setAtPath,
  deleteAtPath,
};
