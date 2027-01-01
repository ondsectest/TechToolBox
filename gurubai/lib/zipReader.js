const zlib = require("node:zlib");

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;

function fail(message) {
  const err = new Error(message);
  err.code = "UNSAFE_ARCHIVE";
  throw err;
}

function findEocd(buffer) {
  const min = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= min; i--) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

function readZipEntries(buffer, limits) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    fail("File is not a valid ZIP archive.");
  }
  if (buffer.length >= 4 && buffer.readUInt32LE(0) !== SIG_LOCAL && buffer.readUInt32LE(0) !== SIG_EOCD) {
    fail("ZIP archive is missing a local file header.");
  }

  const eocd = findEocd(buffer);
  if (eocd < 0) fail("ZIP archive is truncated or corrupt (missing end of central directory).");

  if (eocd >= 20 && buffer.readUInt32LE(eocd - 20) === SIG_ZIP64_EOCD) {
    fail("ZIP64 archives are not accepted.");
  }

  const entryCount = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);

  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    fail("ZIP64 archives are not accepted.");
  }
  if (entryCount > limits.maxEntries) {
    fail(`Archive has too many entries (${entryCount}). Maximum is ${limits.maxEntries}.`);
  }
  if (centralOffset + centralSize > buffer.length) {
    fail("ZIP central directory is out of bounds.");
  }

  const entries = [];
  let offset = centralOffset;
  let totalUncompressed = 0;
  let totalCompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== SIG_CENTRAL) {
      fail("ZIP central directory is corrupt.");
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > buffer.length) {
      fail("ZIP central directory entry is truncated.");
    }
    const name = buffer.slice(nameStart, nameEnd).toString("utf8");

    if (flags & 0x1) fail(`Encrypted ZIP entry "${name}" is not allowed.`);
    if (method !== 0 && method !== 8) {
      fail(`ZIP entry "${name}" uses unsupported compression method ${method}.`);
    }
    if (name.includes("..") || name.startsWith("/") || name.startsWith("\\") || /^[a-zA-Z]:[\\/]/.test(name)) {
      fail(`ZIP entry "${name}" has an unsafe path.`);
    }
    if (uncompressedSize > limits.maxUncompressedBytes) {
      fail(`ZIP entry "${name}" exceeds the uncompressed size limit.`);
    }

    totalUncompressed += uncompressedSize;
    totalCompressed += compressedSize;
    if (totalUncompressed > limits.maxUncompressedBytes) {
      fail(`Archive uncompressed size exceeds the ${limits.maxUncompressedBytes} byte limit.`);
    }

    entries.push({
      name,
      method,
      flags,
      compressedSize,
      uncompressedSize,
      localOffset,
    });
    offset = nameEnd + extraLen + commentLen;
  }

  if (totalCompressed > 0 && totalUncompressed / totalCompressed > limits.maxRatio && totalUncompressed > 1024 * 1024) {
    fail("Archive compression ratio is too high (possible zip bomb).");
  }

  return entries;
}

function extractEntry(buffer, entry, remainingBudget) {
  const local = entry.localOffset;
  if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== SIG_LOCAL) {
    fail(`ZIP local header for "${entry.name}" is corrupt.`);
  }
  const nameLen = buffer.readUInt16LE(local + 26);
  const extraLen = buffer.readUInt16LE(local + 28);
  const dataStart = local + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) fail(`ZIP entry "${entry.name}" is truncated.`);

  const compressed = buffer.slice(dataStart, dataEnd);
  const cap = Math.min(entry.uncompressedSize || remainingBudget, remainingBudget);
  if (cap < 0) fail("Archive uncompressed size exceeds the limit.");

  let out;
  if (entry.method === 0) {
    out = compressed;
  } else {
    try {
      out = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(cap, 1) });
    } catch (err) {
      if (err && (err.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|larger than/.test(String(err.message)))) {
        fail(`ZIP entry "${entry.name}" expands beyond the uncompressed size limit (possible zip bomb).`);
      }
      fail(`ZIP entry "${entry.name}" could not be decompressed.`);
    }
  }

  if (out.length > remainingBudget) {
    fail("Archive uncompressed size exceeds the limit.");
  }
  if (entry.uncompressedSize && out.length !== entry.uncompressedSize && entry.method === 0) {
    fail(`ZIP entry "${entry.name}" size does not match its directory record.`);
  }
  return out;
}

function inspectAndExtractZip(buffer, limits) {
  const entries = readZipEntries(buffer, limits);
  const files = new Map();
  let extracted = 0;

  for (const entry of entries) {
    const isDir = entry.name.endsWith("/");
    const data = isDir ? Buffer.alloc(0) : extractEntry(buffer, entry, limits.maxUncompressedBytes - extracted);
    extracted += data.length;
    if (extracted > limits.maxUncompressedBytes) {
      fail(`Archive uncompressed size exceeds the ${limits.maxUncompressedBytes} byte limit.`);
    }
    files.set(entry.name.replace(/\\/g, "/"), data);
  }

  return { entries, files, totalUncompressed: extracted };
}

function listZipNames(buffer, limits) {
  return readZipEntries(buffer, limits).map((e) => e.name.replace(/\\/g, "/"));
}

module.exports = {
  inspectAndExtractZip,
  listZipNames,
  readZipEntries,
};
