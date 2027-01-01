const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const DATA_DIR = path.join(__dirname, "..", "data");

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJson(filename, fallback) {
  ensureDataDir();
  const full = path.join(DATA_DIR, filename);
  if (!fs.existsSync(full)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(full, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(filename, value) {
  ensureDataDir();
  const full = path.join(DATA_DIR, filename);
  const tmp = full + "." + crypto.randomBytes(4).toString("hex") + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, full);
}

// --- Settings & Maintenance Mode (cached for 3 seconds) ---
let settingsCache = null;
let settingsCacheAt = 0;
const SETTINGS_TTL_MS = 3000;

function getSettings(forceFresh = false) {
  const now = Date.now();
  if (!forceFresh && settingsCache && now - settingsCacheAt < SETTINGS_TTL_MS) {
    return settingsCache;
  }
  const defaults = {
    maintenanceMode: false,
    maintenanceToken: null,
    authNoticeDismissed: false,
    updatedAt: new Date().toISOString(),
  };
  let data = readJson("settings.json", null);
  if (!data) {
    data = {
      ...defaults,
      maintenanceToken: crypto.randomBytes(24).toString("hex"),
    };
    writeJson("settings.json", data);
  } else if (!data.maintenanceToken) {
    data.maintenanceToken = crypto.randomBytes(24).toString("hex");
    writeJson("settings.json", data);
  }
  settingsCache = { ...defaults, ...data };
  settingsCacheAt = now;
  return settingsCache;
}

function saveSettings(patch) {
  const current = getSettings(true);
  const next = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  writeJson("settings.json", next);
  settingsCache = next;
  settingsCacheAt = Date.now();
  return next;
}

function isMaintenanceOn() {
  if (String(process.env.MAINTENANCE_MODE || "").toLowerCase() === "on") {
    return true;
  }
  return Boolean(getSettings().maintenanceMode);
}

function getEffectiveMaintenanceToken() {
  if (process.env.MAINTENANCE_TOKEN && process.env.MAINTENANCE_TOKEN.trim()) {
    return process.env.MAINTENANCE_TOKEN.trim();
  }
  return getSettings(true).maintenanceToken;
}

function verifyMaintenanceToken(candidate) {
  if (typeof candidate !== "string" || !candidate) return false;
  const expected = getEffectiveMaintenanceToken();
  if (!expected) return false;
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// --- Projects / Endpoints ---
function listProjects() {
  return readJson("projects.json", []);
}

function saveProject(project) {
  const list = listProjects();
  const now = new Date().toISOString();
  const id = project.id || crypto.randomUUID();
  const idx = list.findIndex((p) => p.id === id);
  const record = {
    ...project,
    id,
    updatedAt: now,
    createdAt: idx >= 0 ? list[idx].createdAt : now,
  };
  if (idx >= 0) list[idx] = record;
  else list.unshift(record);
  writeJson("projects.json", list.slice(0, 100));
  return record;
}

function deleteProject(id) {
  const list = listProjects().filter((p) => p.id !== id);
  writeJson("projects.json", list);
}

// --- Runs / History ---
function listRuns() {
  return readJson("runs.json", []);
}

function getRun(id) {
  return listRuns().find((r) => r.id === id) || null;
}

function saveRun(run) {
  const list = listRuns();
  const idx = list.findIndex((r) => r.id === run.id);
  if (idx >= 0) list[idx] = run;
  else list.unshift(run);
  // Keep last 50 runs so JSON file stays fast
  writeJson("runs.json", list.slice(0, 50));
  return run;
}

function deleteRun(id) {
  const list = listRuns().filter((r) => r.id !== id);
  writeJson("runs.json", list);
}

// --- AI Config (API key stored server-side only, masked when sent to UI) ---
function getAiConfigRaw() {
  return readJson("ai.json", {
    baseUrl: "http://localhost:11434/v1",
    apiKey: "",
    model: "llama3.2",
    updatedAt: null,
  });
}

function maskKey(key) {
  if (!key) return "";
  if (key.length <= 8) return "••••••••";
  return key.slice(0, 4) + "••••••••" + key.slice(-4);
}

function getAiConfigPublic() {
  const raw = getAiConfigRaw();
  return {
    baseUrl: raw.baseUrl || "",
    model: raw.model || "",
    hasApiKey: Boolean(raw.apiKey),
    maskedApiKey: maskKey(raw.apiKey),
    updatedAt: raw.updatedAt,
  };
}

function saveAiConfig({ baseUrl, apiKey, model, clearApiKey }) {
  const current = getAiConfigRaw();
  let nextKey = current.apiKey || "";
  if (clearApiKey) {
    nextKey = "";
  } else if (typeof apiKey === "string" && apiKey.trim() !== "") {
    nextKey = apiKey.trim();
  }
  const next = {
    baseUrl: typeof baseUrl === "string" ? baseUrl.trim() : current.baseUrl,
    model: typeof model === "string" ? model.trim() : current.model,
    apiKey: nextKey,
    updatedAt: new Date().toISOString(),
  };
  writeJson("ai.json", next);
  return getAiConfigPublic();
}


// --- Requirements Documents & Generated Tests ---
function getRequirementsData() {
  return readJson("requirements.json", { docs: [], requirements: [], tests: [] });
}

function saveRequirementsData(data) {
  writeJson("requirements.json", {
    docs: Array.isArray(data.docs) ? data.docs : [],
    requirements: Array.isArray(data.requirements) ? data.requirements : [],
    tests: Array.isArray(data.tests) ? data.tests : [],
  });
  return getRequirementsData();
}

function addRequirementDoc(doc, requirements, tests) {
  const data = getRequirementsData();
  data.docs.unshift(doc);
  data.requirements.push(...requirements);
  data.tests.push(...tests);
  return saveRequirementsData(data);
}

function deleteRequirementDoc(docId) {
  const data = getRequirementsData();
  data.docs = data.docs.filter((d) => d.id !== docId);
  data.requirements = data.requirements.filter((r) => r.docId !== docId);
  data.tests = data.tests.filter((t) => t.docId !== docId);
  return saveRequirementsData(data);
}

module.exports = {
  DATA_DIR,
  getSettings,
  saveSettings,
  isMaintenanceOn,
  verifyMaintenanceToken,
  listProjects,
  saveProject,
  deleteProject,
  listRuns,
  getRun,
  saveRun,
  deleteRun,
  getAiConfigRaw,
  getAiConfigPublic,
  saveAiConfig,
  getRequirementsData,
  saveRequirementsData,
  addRequirementDoc,
  deleteRequirementDoc,
};
