const path = require("node:path");
const crypto = require("node:crypto");
const mammoth = require("mammoth");
const WordExtractor = require("word-extractor");
const { validateUpload } = require("./fileGuard");
const { assertSafeXml, decodeXmlEntities, stripXmlToText } = require("./safeXml");
const { parseDelimited, rowsToTableBlocks, workbookToRows } = require("./spreadsheet");
const {
  parseJsonOrYamlSpec,
  extractGraphqlRequirements,
  collectRequirementStrings,
  xmlToRequirementText,
} = require("./specExtract");

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || "").replace(/<[^>]+>/g, " "));
}

function isFieldTableHeader(headers) {
  const norm = headers.map((h) => h.toLowerCase().trim());
  const hasName = norm.some((h) => /\b(field|name|parameter|param|property|attribute|key|column)\b/.test(h));
  const hasDetail = norm.some((h) => /\b(type|required|mandatory|constraint|validation|rule|format|description|notes|values|range|length)\b/.test(h));
  return hasName && hasDetail;
}

function mapTableRowData(headers, cells) {
  const norm = headers.map((h) => h.toLowerCase().trim());
  const obj = {};
  headers.forEach((h, i) => {
    obj[h] = cells[i] ?? "";
  });

  const findCol = (rx) => {
    const idx = norm.findIndex((h) => rx.test(h));
    return idx >= 0 ? (cells[idx] || "").trim() : "";
  };

  const fieldName = findCol(/\b(field|name|parameter|param|property|attribute|key)\b/);
  const fieldType = findCol(/\b(type|data\s*type|format)\b/);
  const reqRaw = findCol(/\b(required|mandatory|optional|req)\b/);
  const constraints = findCol(/\b(constraint|validation|rule|limit|range|length|values|notes|description)\b/);
  const desc = findCol(/\b(description|details|notes)\b/);

  let required = null;
  if (/^(yes|y|true|required|mandatory|must|\*|✓|✔)$/i.test(reqRaw)) required = true;
  else if (/^(no|n|false|optional|opt|—|-)$/i.test(reqRaw)) required = false;

  return {
    isFieldTable: isFieldTableHeader(headers),
    headers,
    cells,
    byHeader: obj,
    fieldName: fieldName.replace(/\*+$/, "").trim(),
    fieldType,
    required,
    constraints: [constraints, desc && desc !== constraints ? desc : ""].filter(Boolean).join(". "),
  };
}

function parseHtmlToBlocks(html) {
  const blocks = [];
  let currentSection = "Document";
  let seq = 1;
  let line = 1;

  // Remove script/style blocks
  const cleaned = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");

  // Extract tables, headings, list items, and paragraphs in document order
  const tokenRx = /<(h[1-6]|p|li|table)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = tokenRx.exec(cleaned)) !== null) {
    const tag = m[1].toLowerCase();
    const inner = m[2];

    if (tag.startsWith("h")) {
      const text = stripTags(inner);
      if (text) {
        currentSection = text;
        blocks.push({ id: "blk_" + seq++, type: "heading", section: currentSection, page: null, line: line++, text });
      }
    } else if (tag === "table") {
      const rowRx = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
      const rows = [];
      let rm;
      while ((rm = rowRx.exec(inner)) !== null) {
        const cellRx = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi;
        const cells = [];
        let cm;
        while ((cm = cellRx.exec(rm[1])) !== null) {
          cells.push(stripTags(cm[1]));
        }
        if (cells.length > 0) rows.push(cells);
      }
      if (rows.length >= 2) {
        const headers = rows[0];
        for (let r = 1; r < rows.length; r++) {
          const cells = rows[r];
          if (cells.every((c) => !c)) continue;
          const tableData = mapTableRowData(headers, cells);
          const text = headers.map((h, i) => `${h}: ${cells[i] || ""}`).join(" | ");
          blocks.push({
            id: "blk_" + seq++,
            type: "table_row",
            section: currentSection,
            page: null,
            line: line++,
            text,
            tableData,
          });
        }
      }
    } else {
      const text = stripTags(inner);
      if (text) {
        blocks.push({
          id: "blk_" + seq++,
          type: tag === "li" ? "list_item" : "paragraph",
          section: currentSection,
          page: null,
          line: line++,
          text,
        });
      }
    }
  }

  return blocks;
}

function looksLikeHeading(line) {
  const t = line.trim();
  if (!t || t.length > 110) return false;
  if (/^#{1,6}\s+/.test(t)) return true;
  if (/^={2,6}\s+\S/.test(t) || /^\*{1,4}\s+\S/.test(t)) return true;
  if (/^\\(part|chapter|section|subsection)\*?\{.+\}$/.test(t)) return true;
  if (/^\d+(?:\.\d+)*\.?\s+[A-Z][\w\s&/()-]{2,80}$/.test(t) && !/[.;]$/.test(t)) return true;
  if (/^(?:Section|Chapter|Appendix)\s+\d+/i.test(t) && !/[.;]$/.test(t)) return true;
  return false;
}

function parsePlainLinesToBlocks(lines, pageMap = null) {
  const blocks = [];
  let currentSection = "Document";
  let seq = 1;
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const lineNum = i + 1;
    const page = pageMap ? pageMap[i] : null;

    if (!trimmed) {
      i++;
      continue;
    }

    // Markdown pipe table detection
    if (trimmed.includes("|") && i + 1 < lines.length && /^\|?[\s:-]+\|[\s|:-]+$/.test(lines[i + 1].trim())) {
      const splitPipe = (s) =>
        s
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = splitPipe(trimmed);
      i += 2; // skip header + separator
      while (i < lines.length && lines[i].trim().includes("|")) {
        const rowCells = splitPipe(lines[i]);
        if (rowCells.some(Boolean)) {
          const tableData = mapTableRowData(headers, rowCells);
          const text = headers.map((h, idx) => `${h}: ${rowCells[idx] || ""}`).join(" | ");
          blocks.push({
            id: "blk_" + seq++,
            type: "table_row",
            section: currentSection,
            page: pageMap ? pageMap[i] : null,
            line: i + 1,
            text,
            tableData,
          });
        }
        i++;
      }
      continue;
    }

    // PDF / TXT pipe-separated or multi-space tabular field rows (e.g. "Field | Type | Required | Constraints")
    if (trimmed.includes("|") && trimmed.split("|").length >= 3) {
      const parts = trimmed.split("|").map((p) => p.trim()).filter(Boolean);
      if (isFieldTableHeader(parts)) {
        const headers = parts;
        i++;
        while (i < lines.length && lines[i].trim().includes("|")) {
          const rowCells = lines[i].trim().split("|").map((p) => p.trim());
          if (rowCells.length >= 2 && !rowCells.every((c) => /^[-:]+$/.test(c))) {
            const tableData = mapTableRowData(headers, rowCells);
            const text = headers.map((h, idx) => `${h}: ${rowCells[idx] || ""}`).join(" | ");
            blocks.push({
              id: "blk_" + seq++,
              type: "table_row",
              section: currentSection,
              page: pageMap ? pageMap[i] : null,
              line: i + 1,
              text,
              tableData,
            });
          }
          i++;
        }
        continue;
      }
    }

    // Heading
    if (looksLikeHeading(trimmed)) {
      const cleanHeading = trimmed
        .replace(/^#{1,6}\s+/, "")
        .replace(/^={2,6}\s+/, "")
        .replace(/^\*{1,4}\s+/, "")
        .replace(/^\\(?:part|chapter|section|subsection)\*?\{(.+)\}$/, "$1")
        .trim();
      currentSection = cleanHeading;
      blocks.push({ id: "blk_" + seq++, type: "heading", section: currentSection, page, line: lineNum, text: cleanHeading });
      i++;
      continue;
    }

    // Bullet / numbered list item
    if (/^(?:[-*•]|\d+\)|[a-z]\))\s+/i.test(trimmed)) {
      const cleanItem = trimmed.replace(/^(?:[-*•]|\d+\)|[a-z]\))\s+/i, "").trim();
      blocks.push({ id: "blk_" + seq++, type: "list_item", section: currentSection, page, line: lineNum, text: cleanItem });
      i++;
      continue;
    }

    // Paragraph (join wrapped lines until blank line / heading / list / table)
    const paraParts = [trimmed];
    const startLine = lineNum;
    const startPage = page;
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !looksLikeHeading(lines[i]) &&
      !/^(?:[-*•]|\d+\)|[a-z]\))\s+/i.test(lines[i].trim()) &&
      !lines[i].trim().includes("|")
    ) {
      if (pageMap && pageMap[i] !== startPage) break;
      paraParts.push(lines[i].trim());
      i++;
    }
    blocks.push({
      id: "blk_" + seq++,
      type: "paragraph",
      section: currentSection,
      page: startPage,
      line: startLine,
      text: paraParts.join(" "),
    });
  }

  return blocks;
}

async function parsePdfBuffer(buffer) {
  const { extractText } = await import("unpdf");
  const { totalPages, text } = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pages = Array.isArray(text) ? text : [String(text || "")];
  const pageLines = [];
  const pageNumbers = [];
  pages.forEach((pageText, idx) => {
    const pNum = idx + 1;
    for (const ln of String(pageText || "").split(/\r?\n/)) {
      pageLines.push(ln);
      pageNumbers.push(pNum);
    }
  });
  const blocks = parsePlainLinesToBlocks(pageLines, pageNumbers);
  return { blocks, pageCount: Math.max(1, Number(totalPages) || pages.length) };
}

function rtfToText(rtf) {
  let s = String(rtf || "");
  s = s.replace(/\\'[0-9a-fA-F]{2}/g, (m) => String.fromCharCode(parseInt(m.slice(2), 16)));
  s = s.replace(/\\u(-?\d+)\??/g, (_, n) => {
    const code = Number(n);
    return Number.isFinite(code) ? String.fromCharCode(code < 0 ? code + 65536 : code) : "";
  });
  s = s.replace(/\\par[d]?/g, "\n");
  s = s.replace(/\\line/g, "\n");
  s = s.replace(/\\tab/g, "\t");
  s = s.replace(/\{\\\*[^{}]*\}/g, "");
  s = s.replace(/\\[a-z]+-?\d* ?/gi, "");
  s = s.replace(/[{}]/g, "");
  return s.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").trim();
}

function odtXmlToBlocks(xml) {
  const safe = assertSafeXml(xml);
  const blocks = [];
  let currentSection = "Document";
  let seq = 1;
  let line = 1;
  const rx = /<text:(h|p)\b[^>]*>([\s\S]*?)<\/text:\1>/gi;
  let m;
  while ((m = rx.exec(safe)) !== null) {
    const text = decodeXmlEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (m[1].toLowerCase() === "h") {
      currentSection = text;
      blocks.push({ id: "blk_" + seq++, type: "heading", section: currentSection, page: null, line: line++, text });
    } else {
      blocks.push({ id: "blk_" + seq++, type: "paragraph", section: currentSection, page: null, line: line++, text });
    }
  }
  if (blocks.length === 0) {
    const text = stripXmlToText(safe);
    if (text) blocks.push({ id: "blk_1", type: "paragraph", section: "Document", page: null, line: 1, text });
  }
  return blocks;
}

function epubToHtml(zipFiles) {
  const container = zipFiles.get("META-INF/container.xml") || zipFiles.get("meta-inf/container.xml");
  if (!container) throw new Error("EPUB is missing META-INF/container.xml.");
  const containerXml = assertSafeXml(container.toString("utf8"));
  const rootMatch = containerXml.match(/full-path\s*=\s*["']([^"']+)["']/i);
  if (!rootMatch) throw new Error("EPUB container.xml does not name a package document.");
  const opfPath = rootMatch[1].replace(/\\/g, "/");
  const opfBuf = zipFiles.get(opfPath);
  if (!opfBuf) throw new Error("EPUB package document is missing.");
  const opf = assertSafeXml(opfBuf.toString("utf8"));
  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";

  const manifest = new Map();
  const itemRx = /<item\b[^>]*>/gi;
  let im;
  while ((im = itemRx.exec(opf)) !== null) {
    const tag = im[0];
    const id = (tag.match(/\bid\s*=\s*["']([^"']+)["']/i) || [])[1];
    const href = (tag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (id && href) manifest.set(id, href);
  }

  const hrefs = [];
  const spineRx = /<itemref\b[^>]*\bidref\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let sm;
  while ((sm = spineRx.exec(opf)) !== null) {
    const href = manifest.get(sm[1]);
    if (href) hrefs.push(href);
  }
  if (hrefs.length === 0) {
    for (const href of manifest.values()) {
      if (/\.(x?html?|xml)$/i.test(href)) hrefs.push(href);
    }
  }

  const htmlParts = [];
  for (const href of hrefs) {
    const full = (opfDir + href).replace(/\\/g, "/");
    const file = zipFiles.get(full) || zipFiles.get(decodeURIComponent(full));
    if (!file) continue;
    htmlParts.push(file.toString("utf8"));
  }
  return htmlParts.join("\n");
}

function blocksFromPlain(text) {
  return parsePlainLinesToBlocks(String(text || "").split(/\r?\n/), null);
}

function blocksFromRows(rows, section) {
  return rowsToTableBlocks(rows, section || "Spreadsheet", 1).blocks;
}

async function parseDocument({ filename, buffer, textContent }) {
  const sourceBuffer = Buffer.isBuffer(buffer)
    ? buffer
    : Buffer.from(String(textContent || ""), "utf8");
  const guarded = validateUpload({ filename, buffer: sourceBuffer });
  const ext = guarded.ext;
  const id = "doc_" + crypto.randomUUID().slice(0, 10);
  let blocks = [];
  let format = guarded.format;
  let pageCount = null;
  let warning = null;

  if (ext === ".pdf") {
    const res = await parsePdfBuffer(guarded.buffer);
    blocks = res.blocks;
    pageCount = res.pageCount;
    if (blocks.length === 0) {
      warning = "No selectable text found in this PDF. Scanned/image-only PDFs require OCR, which is not included in the offline parser.";
    }
  } else if (ext === ".docx") {
    const result = await mammoth.convertToHtml({ buffer: guarded.buffer });
    blocks = parseHtmlToBlocks(result.value || "");
  } else if (ext === ".doc") {
    const extractor = new WordExtractor();
    const extracted = await extractor.extract(guarded.buffer);
    blocks = blocksFromPlain(extracted.getBody() || "");
  } else if (ext === ".odt") {
    const xml = guarded.zip.files.get("content.xml");
    if (!xml) throw new Error("ODT file is missing content.xml.");
    blocks = odtXmlToBlocks(xml.toString("utf8"));
  } else if (ext === ".epub") {
    blocks = parseHtmlToBlocks(epubToHtml(guarded.zip.files));
  } else if (ext === ".rtf") {
    blocks = blocksFromPlain(rtfToText(guarded.text));
  } else if (ext === ".html" || ext === ".htm" || ext === ".xhtml") {
    format = ext === ".xhtml" ? "xhtml" : "html";
    blocks = parseHtmlToBlocks(guarded.text || "");
  } else if (ext === ".csv" || ext === ".tsv") {
    const rows = parseDelimited(guarded.text || "", ext === ".tsv" ? "\t" : ",");
    blocks = blocksFromRows(rows, ext.toUpperCase().slice(1));
  } else if (ext === ".xlsx" || ext === ".xls" || ext === ".ods") {
    const sheets = workbookToRows(guarded.buffer);
    let seq = 1;
    for (const sheet of sheets) {
      blocks.push({ id: "blk_" + seq++, type: "heading", section: sheet.name, page: null, line: 1, text: sheet.name });
      const converted = rowsToTableBlocks(sheet.rows, sheet.name, seq);
      blocks.push(...converted.blocks);
      seq = converted.nextSeq;
    }
  } else if (ext === ".json" || ext === ".yaml" || ext === ".yml" || ext === ".raml") {
    const kind = ext === ".json" ? "json" : ext === ".raml" ? "raml" : "yaml";
    let parsed;
    try {
      parsed = parseJsonOrYamlSpec(guarded.text || "", kind);
    } catch (err) {
      throw new Error(`Could not parse ${ext} specification: ${err.message}`);
    }
    if (parsed.blocks) {
      blocks = parsed.blocks;
      format = parsed.format || format;
    } else if (parsed.rows) {
      blocks = blocksFromRows(parsed.rows, "Specification");
    } else {
      const strings = [];
      collectRequirementStrings(parsed.doc, strings);
      blocks = strings.map((text, i) => ({
        id: "blk_" + (i + 1),
        type: "paragraph",
        section: "Specification",
        page: null,
        line: i + 1,
        text,
      }));
      if (blocks.length === 0) blocks = blocksFromPlain(guarded.text || "");
    }
  } else if (ext === ".graphql") {
    blocks = extractGraphqlRequirements(guarded.text || "");
  } else if (ext === ".xml") {
    const xml = guarded.text || "";
    assertSafeXml(xml);
    if (/<(html|body|h1|p)\b/i.test(xml)) blocks = parseHtmlToBlocks(xml);
    else blocks = blocksFromPlain(xmlToRequirementText(xml));
  } else {
    format = ext === ".md" || ext === ".markdown" ? "markdown" : format;
    blocks = blocksFromPlain(guarded.text || "");
  }

  return {
    id,
    name: guarded.filename || "document." + format,
    format,
    pageCount,
    warning,
    uploadedAt: new Date().toISOString(),
    blocks,
  };
}

module.exports = {
  parseDocument,
};