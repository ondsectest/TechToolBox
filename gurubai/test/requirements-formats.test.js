const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { parseDocument } = require("../lib/docParser");
const { analyzeDocument } = require("../lib/reqEngine");
const { validateUpload } = require("../lib/fileGuard");

const SAMPLES = path.join(__dirname, "..", "samples");

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    const compressed = file.store ? data : zlib.deflateRawSync(data);
    const method = file.store ? 0 : 8;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const localFull = Buffer.concat([local, name, compressed]);
    locals.push(localFull);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += localFull.length;
  }
  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, eocd]);
}

async function parseSample(name) {
  const buffer = fs.readFileSync(path.join(SAMPLES, name));
  const doc = await parseDocument({ filename: name, buffer });
  const analyzed = analyzeDocument(doc, []);
  return { doc, ...analyzed };
}

describe("requirements samples extract text", () => {
  const expected = [
    ["01-user-profile-prd.pdf", 1],
    ["02-orders-payments-spec.docx", 1],
    ["03-auth-user-stories.md", 1],
    ["04-user-profile-matrix.csv", 3],
    ["05-user-profile-constraints.odt", 3],
    ["06-auth-requirements.epub", 2],
    ["07-demo-user-api.openapi.yaml", 3],
    ["08-legacy-user-profile.doc", 3],
  ];

  for (const [name, minReqs] of expected) {
    it(`extracts requirements from ${name}`, async () => {
      assert.equal(fs.existsSync(path.join(SAMPLES, name)), true, `${name} is missing`);
      const { doc, requirements } = await parseSample(name);
      assert.ok(doc.blocks.length > 0, `${name} produced no blocks`);
      assert.ok(requirements.length >= minReqs, `${name} extracted ${requirements.length} requirements`);
    });
  }
});

describe("upload whitelist rejects unsafe files", () => {
  it("rejects a .exe", () => {
    const exe = Buffer.from("MZ" + "\0".repeat(64));
    assert.throws(() => validateUpload({ filename: "payload.exe", buffer: exe }), /not an allowed document type|PE executable/i);
  });

  it("rejects a renamed .exe as .pdf", () => {
    const exe = Buffer.from("MZ" + "\0".repeat(64));
    assert.throws(() => validateUpload({ filename: "notes.pdf", buffer: exe }), /PE executable|not a PDF/i);
  });

  it("rejects .docm", () => {
    const zip = buildZip([{ name: "word/document.xml", data: "<w:document/>" }]);
    assert.throws(() => validateUpload({ filename: "macro.docm", buffer: zip }), /not an allowed document type|macro/i);
  });

  it("rejects a docx that contains vbaProject.bin", () => {
    const zip = buildZip([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "word/document.xml", data: "<w:document/>" },
      { name: "word/vbaProject.bin", data: "macro" },
    ]);
    assert.throws(() => validateUpload({ filename: "macro.docx", buffer: zip }), /Macro-enabled/i);
  });

  it("rejects a zip bomb named .docx", () => {
    const bomb = Buffer.alloc(2 * 1024 * 1024, 0);
    const zip = buildZip([
      { name: "[Content_Types].xml", data: "<Types/>", store: true },
      { name: "word/document.xml", data: "<w:document/>", store: true },
      { name: "word/bomb.bin", data: bomb },
    ]);
    assert.ok(zip.length < 50_000, "compressed bomb should stay small");
    assert.throws(() => validateUpload({ filename: "bomb.docx", buffer: zip }), /zip bomb|compression ratio|uncompressed/i);
  });

  it("rejects XML with a DTD", async () => {
    const xml = Buffer.from(`<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><r>&xxe;</r>`);
    await assert.rejects(() => parseDocument({ filename: "evil.xml", buffer: xml }), /DTD|external entities/i);
  });
});
