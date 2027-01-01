const path = require("node:path");
const { inspectAndExtractZip } = require("./zipReader");

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const ZIP_LIMITS = {
  maxEntries: 1000,
  maxUncompressedBytes: 80 * 1024 * 1024,
  maxRatio: 100,
};

const ALLOWED_EXTENSIONS = [
  ".docx",
  ".doc",
  ".odt",
  ".rtf",
  ".pdf",
  ".epub",
  ".md",
  ".markdown",
  ".txt",
  ".text",
  ".rst",
  ".adoc",
  ".asciidoc",
  ".org",
  ".tex",
  ".html",
  ".htm",
  ".xhtml",
  ".xlsx",
  ".xls",
  ".ods",
  ".csv",
  ".tsv",
  ".json",
  ".yaml",
  ".yml",
  ".xml",
  ".raml",
  ".graphql",
];

const ZIP_FORMATS = {
  ".docx": "docx",
  ".odt": "odt",
  ".epub": "epub",
  ".xlsx": "xlsx",
  ".ods": "ods",
};

const OLE_FORMATS = new Set([".doc", ".xls"]);

const TEXT_FORMATS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".text",
  ".rst",
  ".adoc",
  ".asciidoc",
  ".org",
  ".tex",
  ".html",
  ".htm",
  ".xhtml",
  ".csv",
  ".tsv",
  ".json",
  ".yaml",
  ".yml",
  ".xml",
  ".raml",
  ".graphql",
  ".rtf",
]);

const REJECTED_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".com",
  ".bat",
  ".cmd",
  ".ps1",
  ".sh",
  ".bash",
  ".zsh",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".py",
  ".rb",
  ".php",
  ".pl",
  ".jar",
  ".war",
  ".apk",
  ".msi",
  ".scr",
  ".vbs",
  ".wsf",
  ".hta",
  ".lnk",
  ".iso",
  ".img",
  ".dmg",
  ".zip",
  ".rar",
  ".7z",
  ".gz",
  ".tgz",
  ".tar",
  ".bz2",
  ".xz",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".svg",
  ".mp3",
  ".mp4",
  ".wav",
  ".mov",
  ".docm",
  ".dotm",
  ".xlsm",
  ".xltm",
  ".xlam",
  ".pptm",
  ".potm",
  ".ppsm",
  ".ppt",
  ".pptx",
  ".ppsx",
]);

function reject(message) {
  const err = new Error(message);
  err.code = "REJECTED_UPLOAD";
  throw err;
}

function getExtension(filename) {
  return path.extname(String(filename || "")).toLowerCase();
}

function sanitizeFilename(filename) {
  const base = path.basename(String(filename || "")).replace(/\0/g, "");
  if (!base || base === "." || base === "..") reject("A valid filename is required.");
  return base;
}

function startsWith(buffer, bytes) {
  if (buffer.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buffer[i] !== bytes[i]) return false;
  }
  return true;
}

function looksLikeExecutableOrBinary(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) return "Windows PE executable";
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    return "ELF executable";
  }
  if (buffer.length >= 4) {
    const mag = buffer.readUInt32BE(0);
    if (
      mag === 0xfeedface ||
      mag === 0xcefaedfe ||
      mag === 0xfeedfacf ||
      mag === 0xcffaedfe ||
      mag === 0xcafebabe ||
      mag === 0xbebafeca
    ) {
      return "Mach-O executable";
    }
  }
  const head = buffer.slice(0, 64).toString("latin1");
  if (head.startsWith("#!")) return "script with a shebang";
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)) {
    return "ZIP archive";
  }
  if (startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "OLE compound document";
  if (head.startsWith("%PDF")) return "PDF document";
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47])) return "PNG image";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "JPEG image";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "GIF image";
  if (head.startsWith("RIFF") && buffer.slice(8, 12).toString("latin1") === "WEBP") return "WEBP image";
  return null;
}

function isMostlyText(buffer) {
  if (buffer.includes(0)) return false;
  const sample = buffer.slice(0, Math.min(buffer.length, 8192));
  let weird = 0;
  for (const b of sample) {
    if (b === 9 || b === 10 || b === 13) continue;
    if (b < 32) weird++;
  }
  return weird / Math.max(sample.length, 1) < 0.05;
}

function decodeText(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.slice(3).toString("utf8");
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString("utf16le");
  }
  return buffer.toString("utf8");
}

function zipHasName(files, predicate) {
  for (const name of files.keys()) {
    if (predicate(name.toLowerCase())) return true;
  }
  return false;
}

function assertNoMacros(files) {
  if (
    zipHasName(
      files,
      (n) =>
        n.endsWith("vbaproject.bin") ||
        n.includes("/vbaproject") ||
        n.endsWith("vbadata.xml") ||
        n.includes("macrosheets/") ||
        n.endsWith(".bin") && n.includes("vba")
    )
  ) {
    reject("Macro-enabled Office files are not allowed.");
  }
}

function validateZipStructure(ext, files) {
  const names = [...files.keys()].map((n) => n.toLowerCase());
  const has = (n) => names.includes(n.toLowerCase()) || names.some((x) => x.endsWith("/" + n.toLowerCase()));

  if (ext === ".docx") {
    if (!has("[content_types].xml") || !zipHasName(files, (n) => n === "word/document.xml" || n.endsWith("/word/document.xml"))) {
      reject("File extension is .docx but the archive is not a Word document.");
    }
  } else if (ext === ".xlsx") {
    if (!has("[content_types].xml") || !zipHasName(files, (n) => n === "xl/workbook.xml" || n.endsWith("/xl/workbook.xml"))) {
      reject("File extension is .xlsx but the archive is not an Excel workbook.");
    }
  } else if (ext === ".odt") {
    const mime = files.get("mimetype");
    const mimeText = mime ? mime.toString("utf8").trim() : "";
    if (mimeText !== "application/vnd.oasis.opendocument.text" || !has("content.xml")) {
      reject("File extension is .odt but the archive is not an OpenDocument text file.");
    }
  } else if (ext === ".ods") {
    const mime = files.get("mimetype");
    const mimeText = mime ? mime.toString("utf8").trim() : "";
    if (mimeText !== "application/vnd.oasis.opendocument.spreadsheet" || !has("content.xml")) {
      reject("File extension is .ods but the archive is not an OpenDocument spreadsheet.");
    }
  } else if (ext === ".epub") {
    const mime = files.get("mimetype");
    const mimeText = mime ? mime.toString("utf8").trim() : "";
    if (mimeText !== "application/epub+zip" || !has("meta-inf/container.xml")) {
      reject("File extension is .epub but the archive is not an EPUB ebook.");
    }
  }
}

function oleHasMacros(buffer) {
  const utf16 = (s) => Buffer.from(s, "utf16le");
  return buffer.includes(utf16("_VBA_PROJECT")) || buffer.includes(Buffer.from("_VBA_PROJECT"));
}

function validateUpload({ filename, buffer }) {
  const safeName = sanitizeFilename(filename);
  const ext = getExtension(safeName);
  const lower = safeName.toLowerCase();

  if (!Buffer.isBuffer(buffer)) reject("Upload content is missing.");
  if (buffer.length === 0) reject("Empty files are not accepted.");
  if (buffer.length > MAX_FILE_BYTES) {
    reject(`File is too large (${buffer.length} bytes). Maximum size is 25 MB.`);
  }

  const parts = lower.split(".").slice(1).map((p) => "." + p);
  for (const part of parts) {
    if (REJECTED_EXTENSIONS.has(part)) {
      reject(`"${safeName}" is not an allowed document type. Executable, script, archive, image, and macro-enabled files are rejected.`);
    }
  }

  if (!ext || !ALLOWED_EXTENSIONS.includes(ext)) {
    reject(
      `"${safeName}" is not an allowed document type. Upload a text or document file such as PDF, Word, OpenDocument, EPUB, Markdown, HTML, spreadsheet, or API spec.`
    );
  }

  const sniffed = looksLikeExecutableOrBinary(buffer);
  if (sniffed && ["Windows PE executable", "ELF executable", "Mach-O executable", "script with a shebang", "PNG image", "JPEG image", "GIF image", "WEBP image"].includes(sniffed)) {
    reject(`"${safeName}" was rejected because its content looks like a ${sniffed}, not a ${ext} document.`);
  }

  let zip = null;

  if (ZIP_FORMATS[ext]) {
    if (!(buffer[0] === 0x50 && buffer[1] === 0x4b)) {
      reject(`"${safeName}" has a ${ext} extension but is not a ZIP-based document.`);
    }
    try {
      zip = inspectAndExtractZip(buffer, ZIP_LIMITS);
    } catch (err) {
      reject(err.message || "Archive failed safety checks.");
    }
    assertNoMacros(zip.files);
    validateZipStructure(ext, zip.files);
  } else if (OLE_FORMATS.has(ext)) {
    if (!startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
      reject(`"${safeName}" has a ${ext} extension but is not a legacy Office document.`);
    }
    if (oleHasMacros(buffer)) {
      reject("Macro-enabled Office files are not allowed.");
    }
  } else if (ext === ".pdf") {
    const start = buffer.slice(0, 8).toString("latin1");
    if (!start.startsWith("%PDF")) {
      reject(`"${safeName}" has a .pdf extension but is not a PDF document.`);
    }
  } else if (TEXT_FORMATS.has(ext)) {
    if (sniffed === "ZIP archive" || sniffed === "OLE compound document" || sniffed === "PDF document") {
      reject(`"${safeName}" has a ${ext} extension but its content is a ${sniffed}.`);
    }
    if (!isMostlyText(buffer) && ext !== ".rtf") {
      reject(`"${safeName}" does not look like a text document.`);
    }
    if (ext === ".rtf") {
      const head = decodeText(buffer).trimStart();
      if (!head.startsWith("{\\rtf")) {
        reject(`"${safeName}" has a .rtf extension but is not an RTF document.`);
      }
    }
  }

  return {
    filename: safeName,
    ext,
    format: ext.slice(1),
    buffer,
    text: TEXT_FORMATS.has(ext) ? decodeText(buffer) : null,
    zip,
  };
}

module.exports = {
  ALLOWED_EXTENSIONS,
  MAX_FILE_BYTES,
  ZIP_LIMITS,
  validateUpload,
  sanitizeFilename,
  getExtension,
};
