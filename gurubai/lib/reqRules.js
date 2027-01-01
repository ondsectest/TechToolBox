/**
 * Maintainable, deterministic rule set for Requirements -> Tests extraction.
 * Zero AI / zero external calls. Edit or extend patterns here.
 */

const REQ_ID_PATTERN = /\b((?:REQ|FR|NFR|US|AC|BR|SEC|API|UC|SPEC|TC)[-_ ]?\d+(?:\.\d+)*)\b/i;

const OBLIGATION_RULES = [
  { id: "prohibition", label: "Prohibition", regex: /\b(must not|shall not|cannot|can not|may not|never|prohibited|forbidden|not allowed|disallowed)\b/i, polarity: "negative" },
  { id: "mandatory", label: "Mandatory", regex: /\b(must|shall|is required|are required|mandatory|required field|required)\b/i, polarity: "positive" },
  { id: "recommended", label: "Recommended", regex: /\b(should|recommended|ought to)\b/i, polarity: "positive" },
  { id: "optional", label: "Optional", regex: /\b(optional|may be omitted|not required)\b/i, polarity: "optional" },
];

const FIELD_CONSTRAINT_RULES = {
  maxLength: [
    /(?:max(?:imum)?\s*(?:length)?\s*(?:of|is|:|=)?|up\s+to|at\s+most|no\s+more\s+than|<=|≤)\s*(\d{1,6})\s*(?:characters?|chars?|bytes?)\b/i,
    /\b(?:maxlength|max_length|max)\s*[:=]\s*(\d{1,6})\b/i,
  ],
  minLength: [
    /(?:min(?:imum)?\s*(?:length)?\s*(?:of|is|:|=)?|at\s+least|no\s+(?:fewer|less)\s+than|>=|≥)\s*(\d{1,6})\s*(?:characters?|chars?|bytes?)\b/i,
    /\b(?:minlength|min_length|min)\s*[:=]\s*(\d{1,6})\b/i,
  ],
  lengthBetween: [
    /(?:between\s+(\d{1,6})\s+and\s+(\d{1,6})|(\d{1,6})\s*[-–to]+\s*(\d{1,6}))\s*(?:characters?|chars?)\b/i,
  ],
  numericBetween: [
    /(?:between\s+(-?\d+(?:\.\d+)?)\s+and\s+(-?\d+(?:\.\d+)?)|from\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)|range\s*[:=]?\s*\[?\s*(-?\d+(?:\.\d+)?)\s*[-–,]\s*(-?\d+(?:\.\d+)?)\s*\]?)/i,
  ],
  numericMin: [
    /(?:>=|≥|at\s+least|minimum(?:\s+value)?(?:\s+of|\s+is)?|no\s+less\s+than|greater\s+than\s+or\s+equal\s+to)\s*(-?\d+(?:\.\d+)?)\b(?!\s*(?:characters?|chars?|bytes?|requests?|req|min|hour|day|sec))/i,
  ],
  numericMax: [
    /(?:<=|≤|at\s+most|maximum(?:\s+value)?(?:\s+of|\s+is)?|no\s+more\s+than|up\s+to|less\s+than\s+or\s+equal\s+to)\s*(-?\d+(?:\.\d+)?)\b(?!\s*(?:characters?|chars?|bytes?|requests?|req|min|hour|day|sec))/i,
  ],
  nonNegative: /\b(non[- ]?negative|positive\s+(?:integer|number|amount|value)|cannot\s+be\s+negative|must\s+be\s+(?:greater\s+than\s+0|>\s*0|>=\s*0))\b/i,
  enumList: [
    /(?:one\s+of|allowed\s+values?|valid\s+values?|enum|must\s+be\s+one\s+of|values?\s*(?:are|include))\s*[:=]?\s*([A-Za-z0-9_\-`"' ]+(?:[,|\/][A-Za-z0-9_\-`"' ]+)+)/i,
  ],
  formats: [
    { id: "email", regex: /\b(e-?mail(?:\s+address)?|rfc\s*5322)\b/i, validSample: "valid.user@example.com", invalidSamples: ["not-an-email", "missing@domain", "@example.com"] },
    { id: "phone", regex: /\b(phone(?:\s+number)?|mobile(?:\s+number)?|e\.164|telephone)\b/i, validSample: "+919876543210", invalidSamples: ["abc-not-a-phone", "123", "+91-99999999999999999999999"] },
    { id: "url", regex: /\b(url|uri|https?\s+link|webhook\s+url)\b/i, validSample: "https://example.com/callback", invalidSamples: ["not-a-url", "javascript:alert(1)", "ftp://invalid"] },
    { id: "uuid", regex: /\b(uuid(?:v4)?|guid)\b/i, validSample: "550e8400-e29b-41d4-a716-446655440000", invalidSamples: ["not-a-uuid", "12345", "550e8400-e29b-41d4-a716-zzzzzzzzzzzz"] },
    { id: "date", regex: /\b(iso\s*[- ]?8601|yyyy-mm-dd|date(?:\s+format)?|timestamp)\b/i, validSample: "2026-12-31T10:00:00Z", invalidSamples: ["2026-13-45", "not-a-date", "0000-00-00"] },
    { id: "currency", regex: /\b(iso\s*4217|currency(?:\s+code)?|two\s+decimal\s+places|2\s+decimal\s+places)\b/i, validSample: "INR", invalidSamples: ["INVALID", "123", ""] },
  ],
  regexPattern: /(?:regex|pattern|match(?:es)?)\s*[:=]?\s*\/([^/\n]{2,80})\//i,
  unique: /\b(unique|must\s+be\s+unique|no\s+duplicates?|already\s+exists)\b/i,
  nullable: /\b(cannot\s+be\s+null|non[- ]?null|not\s+null|nullable)\b/i,
  caseSensitivity: /\b(case[- ]?sensitive|case[- ]?insensitive)\b/i,
  defaultValue: /\bdefault(?:s\s+to|\s+value(?:\s+is)?)?\s*[:=]?\s*["'`]?([A-Za-z0-9_.-]+)["'`]?/i,
};

const ACCESS_CONTROL_RULES = [
  { id: "bola", label: "Object Ownership (BOLA)", regex: /\b(only\s+(?:view|access|read|edit|update|delete|modify)\s+(?:their|his|her)\s+own|own\s+(?:profile|orders?|records?|data|account)|another\s+user(?:'s)?|other\s+users?'?|tenant\s+isolation|cross[- ]?tenant|owner\s+only)\b/i, owasp: "API1:2023 BOLA" },
  { id: "bfla", label: "Role / Privilege Enforcement (BFLA)", regex: /\b(only\s+admins?|admin(?:istrator)?s?\s+only|staff\s+only|manager\s+only|role[- ]?based|rbac|privilege|permission|unauthorized\s+role|admin\s+role|standard\s+user(?:s)?\s+(?:cannot|must\s+not|shall\s+not))\b/i, owasp: "API5:2023 BFLA" },
  { id: "mass_assignment_req", label: "Restricted / Read-Only Fields", regex: /\b(read[- ]?only|immutable|server[- ]?controlled|cannot\s+(?:modify|set|change|escalate)\s+(?:their\s+own\s+)?(?:role|isadmin|admin|price|status|balance|permissions?)|ignored\s+if\s+supplied)\b/i, owasp: "API3:2023 BOPLA" },
];

const BUSINESS_RULE_PATTERNS = [
  { id: "state_transition", label: "Workflow / State Transition", regex: /\b(cannot\s+be\s+\w+\s+after|must\s+be\s+\w+\s+before|transition(?:s)?\s+from|state\s+machine|status\s+flow|->|→|only\s+when\s+(?:status|state)\s+is|after\s+(?:shipped|paid|cancelled|completed|approved))\b/i, owasp: "API6:2023 Business Flows" },
  { id: "idempotency", label: "Idempotency & Replay", regex: /\b(idempoten\w*|duplicate\s+(?:request|submission|payment|order|charge)|replay|same\s+idempotency[- ]?key|prevent\s+double)\b/i, owasp: "API6:2023 Business Flows" },
  { id: "rate_limit", label: "Rate Limit / Quota", regex: /\b(rate[- ]?limit|throttl\w*|\d+\s*(?:requests?|req|calls?|attempts?)\s*(?:per|\/)\s*(?:second|sec|minute|min|hour|day)|quota|max(?:imum)?\s+\d+\s+per\s+(?:user|day|hour|minute))\b/i, owasp: "API4:2023 Resource Consumption" },
  { id: "time_window", label: "Time Window / Expiry", regex: /\b(expir\w*|valid\s+for\s+\d+\s*(?:seconds?|minutes?|hours?|days?)|within\s+\d+\s*(?:seconds?|minutes?|hours?|days?)|ttl|timeout|window)\b/i, owasp: "API6:2023 Business Flows" },
  { id: "financial", label: "Pricing / Discount / Rounding", regex: /\b(discount|coupon|promo|refund|price|total\s+amount|currency\s+rounding|decimal\s+places|cannot\s+exceed\s+100%|negative\s+(?:amount|price|quantity|total))\b/i, owasp: "API6:2023 Business Flows" },
];

const ERROR_HANDLING_PATTERNS = {
  statusCode: /\b(?:http\s*|status\s*(?:code)?\s*|returns?\s*|respond(?:s|ing)?\s+with\s*)?(400|401|403|404|405|409|413|415|422|429|500|503)\b/gi,
  quotedMessage: /["“]([^"”]{4,80})["”]/g,
  noStackTrace: /\b(stack\s*trace|internal\s+error\s+details|debug\s+info|never\s+expose|must\s+not\s+leak)\b/i,
};

const SECURITY_AUTH_RULES = [
  { id: "auth_token", label: "Authentication / Token", regex: /\b(jwt|bearer\s+token|api\s+key|access\s+token|refresh\s+token|session\s+token|authenticated|unauthenticated|missing\s+token|expired\s+token)\b/i, owasp: "API2:2023 Broken Auth" },
  { id: "password_lockout", label: "Password / Lockout / OTP", regex: /\b(password|lockout|failed\s+(?:login\s+)?attempts?|otp|one[- ]?time\s+(?:code|password)|mfa|2fa|brute[- ]?force)\b/i, owasp: "API2:2023 Broken Auth" },
  { id: "pii_masking", label: "PII & Data Masking", regex: /\b(pii|mask(?:ed|ing)?|redact(?:ed)?|sensitive\s+data|never\s+returned\s+in\s+response|encrypt(?:ed)?|hash(?:ed)?)\b/i, owasp: "API3:2023 BOPLA" },
];

const FIELD_SYNONYMS = {
  email: ["email", "e-mail", "emailaddress", "email_address", "mail"],
  name: ["name", "fullname", "full_name", "username", "displayname", "display_name"],
  phone: ["phone", "phonenumber", "phone_number", "mobile", "mobilenumber", "telephone", "contactnumber"],
  age: ["age", "userage", "user_age", "years"],
  city: ["city", "location", "town", "profilecity"],
  bio: ["bio", "biography", "about", "description", "profilebio"],
  password: ["password", "passwd", "passphrase", "secret"],
  role: ["role", "userrole", "user_role", "isadmin", "is_admin", "permissions"],
  quantity: ["quantity", "qty", "count", "units"],
  price: ["price", "amount", "total", "cost", "unitprice"],
  item: ["item", "itemname", "product", "productname", "sku"],
  coupon: ["coupon", "couponcode", "promocode", "discountcode", "voucher"],
  status: ["status", "state", "orderstatus", "order_status"],
};

module.exports = {
  REQ_ID_PATTERN,
  OBLIGATION_RULES,
  FIELD_CONSTRAINT_RULES,
  ACCESS_CONTROL_RULES,
  BUSINESS_RULE_PATTERNS,
  ERROR_HANDLING_PATTERNS,
  SECURITY_AUTH_RULES,
  FIELD_SYNONYMS,
};
