const XLSX = require("xlsx");

function splitDelimitedLine(line, delimiter) {
  const cells = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseDelimited(text, delimiter) {
  const lines = String(text || "").split(/\r?\n/).filter((ln, idx, arr) => ln.trim() !== "" || idx < arr.length - 1);
  const rows = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    rows.push(splitDelimitedLine(line, delimiter));
  }
  return rows;
}

function headerLooksUseful(headers) {
  const norm = headers.map((h) => String(h || "").toLowerCase());
  return norm.some((h) =>
    /\b(id|requirement|description|field|type|required|mandatory|constraint|acceptance|rule)\b/.test(h)
  );
}

function findHeaderRow(rows) {
  const limit = Math.min(rows.length, 10);
  for (let i = 0; i < limit; i++) {
    if (headerLooksUseful(rows[i] || [])) return i;
  }
  return 0;
}

function rowToRequirementText(headers, cells) {
  const parts = [];
  headers.forEach((h, i) => {
    const value = String(cells[i] ?? "").trim();
    if (!value) return;
    parts.push(`${h}: ${value}`);
  });
  return parts.join(". ");
}

function rowsToTableBlocks(rows, section, startSeq) {
  const blocks = [];
  if (!rows.length) return { blocks, nextSeq: startSeq };
  const headerIdx = findHeaderRow(rows);
  const headers = (rows[headerIdx] || []).map((h) => String(h || "").trim() || "Column");
  let seq = startSeq;
  let line = headerIdx + 2;

  for (let r = headerIdx + 1; r < rows.length; r++) {
    const cells = rows[r] || [];
    if (cells.every((c) => !String(c || "").trim())) continue;
    const text = rowToRequirementText(headers, cells);
    const tableData = {
      isFieldTable: headers.some((h) => /\b(field|name|parameter)\b/i.test(h)) &&
        headers.some((h) => /\b(type|required|constraint|description)\b/i.test(h)),
      headers,
      cells,
      byHeader: Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? ""])),
      fieldName: "",
      fieldType: "",
      required: null,
      constraints: "",
    };

    const findCol = (rx) => {
      const idx = headers.findIndex((h) => rx.test(String(h).toLowerCase()));
      return idx >= 0 ? String(cells[idx] || "").trim() : "";
    };
    tableData.fieldName = findCol(/\b(field|name|parameter|param|property)\b/).replace(/\*+$/, "").trim();
    tableData.fieldType = findCol(/\b(type|data\s*type|format)\b/);
    const reqRaw = findCol(/\b(required|mandatory|optional)\b/);
    if (/^(yes|y|true|required|mandatory|must|\*|✓|✔)$/i.test(reqRaw)) tableData.required = true;
    else if (/^(no|n|false|optional|opt|—|-)$/i.test(reqRaw)) tableData.required = false;
    tableData.constraints = [
      findCol(/\b(constraint|validation|rule|limit|range|length)\b/),
      findCol(/\b(requirement|description|details|notes|acceptance)\b/),
    ]
      .filter(Boolean)
      .join(". ");

    blocks.push({
      id: "blk_" + seq++,
      type: tableData.isFieldTable && tableData.fieldName ? "table_row" : "list_item",
      section,
      page: null,
      line: line++,
      text,
      tableData: tableData.isFieldTable && tableData.fieldName ? tableData : undefined,
    });
  }

  return { blocks, nextSeq: seq };
}

function workbookToRows(buffer) {
  const workbook = XLSX.read(buffer, {
    type: "buffer",
    cellFormula: false,
    cellHTML: false,
    cellNF: false,
    cellStyles: false,
    bookVBA: true,
    dense: false,
  });
  if (workbook.vbaraw) {
    const err = new Error("Macro-enabled Office files are not allowed.");
    err.code = "REJECTED_UPLOAD";
    throw err;
  }
  const sheets = [];
  for (const name of workbook.SheetNames || []) {
    const sheet = workbook.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" });
    sheets.push({ name, rows: rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : [])) });
  }
  return sheets;
}

module.exports = {
  parseDelimited,
  rowsToTableBlocks,
  workbookToRows,
  headerLooksUseful,
};
