function fail(message) {
  const err = new Error(message);
  err.code = "UNSAFE_XML";
  throw err;
}

function assertSafeXml(xml) {
  const text = String(xml || "");
  if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text) || /SYSTEM\s+["']/i.test(text) || /PUBLIC\s+["']/i.test(text)) {
    fail("XML with a DTD or external entities is not allowed.");
  }
  if (/<\?xml-stylesheet/i.test(text)) {
    fail("XML stylesheets are not allowed.");
  }
  return text;
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => {
      const code = parseInt(n, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    });
}

function stripXmlToText(xml) {
  const safe = assertSafeXml(xml);
  return decodeXmlEntities(
    safe
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

function xmlLocalName(tag) {
  const t = String(tag || "");
  const idx = t.indexOf(":");
  return (idx >= 0 ? t.slice(idx + 1) : t).toLowerCase();
}

module.exports = {
  assertSafeXml,
  decodeXmlEntities,
  stripXmlToText,
  xmlLocalName,
};
