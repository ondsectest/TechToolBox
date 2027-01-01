const path = require("node:path");
const crypto = require("node:crypto");
const mammoth = require("mammoth");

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
      const cleanHeading = trimmed.replace(/^#{1,6}\s+/, "").trim();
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

async function parseDocument({ filename, buffer, textContent }) {
  const ext = path.extname(filename || "").toLowerCase();
  const id = "doc_" + crypto.randomUUID().slice(0, 10);
  let blocks = [];
  let format = ext.replace(".", "") || "txt";
  let pageCount = null;
  let warning = null;

  if (ext === ".pdf") {
    format = "pdf";
    const res = await parsePdfBuffer(buffer);
    blocks = res.blocks;
    pageCount = res.pageCount;
    if (blocks.length === 0) {
      warning = "No selectable text found in this PDF. Scanned/image-only PDFs require OCR, which is not included in the offline parser.";
    }
  } else if (ext === ".docx") {
    format = "docx";
    const result = await mammoth.convertToHtml({ buffer });
    blocks = parseHtmlToBlocks(result.value || "");
  } else if (ext === ".html" || ext === ".htm") {
    format = "html";
    const html = textContent ?? buffer.toString("utf8");
    blocks = parseHtmlToBlocks(html);
  } else {
    format = ext === ".md" || ext === ".markdown" ? "markdown" : "txt";
    const txt = textContent ?? buffer.toString("utf8");
    const lines = txt.split(/\r?\n/);
    blocks = parsePlainLinesToBlocks(lines, null);
  }

  return {
    id,
    name: filename || "document." + format,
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