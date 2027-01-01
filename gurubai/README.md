# GuruBai

A local, self-contained API input-validation, contract testing, and fuzzing workbench designed for authorized security testing, business-logic auditing, and workshops.

## Quick Start on macOS (Apple Silicon / Intel)

### 1. Install Node.js 18+ (one-time)
Using Homebrew:
```bash
brew install node
```
Or download the macOS installer from [https://nodejs.org/](https://nodejs.org/).

### 2. Run the app
**Option A — Double-click (easiest):**
Unzip the GuruBai archive, open the `gurubai` folder, and double-click `start.command`.
*(If macOS Gatekeeper asks on first run, right-click `start.command` → Open, or run Option B in Terminal.)*

**Option B — Terminal (one command):**
```bash
cd gurubai
npm install && npm start
```
Then open [http://127.0.0.1:4747](http://127.0.0.1:4747) in your browser.

> **Custom port:** `PORT=5050 npm start`

## Try It Immediately (Built-in Demo API)
Click **Load Demo API** on Step 1. It imports the built-in weak API (`/demo-api/openapi.json`) which intentionally contains:
1. Missing mandatory `email` still accepted with HTTP 200 (Critical Red Alert)
2. Wrong type / negative values for `age` accepted with HTTP 200 (High Red Alert)
3. Extra mass-assignment keys (`isAdmin`, `role`) accepted and persisted (Critical Red Alert)
4. Emoji in `name` causing HTTP 500 with a leaked stack trace (High Red Alert)
5. Proper HTTP 400 rejections on missing `name`, missing `profile`, control characters, and overly long `phone` (marked **Good**)

## Features
- **3-Step Flow:** Import (Swagger/OpenAPI 2.0 & 3.x JSON/YAML, Paste cURL, Manual) → Configure (Baseline, Mandatory/Optional keys, Pass/Fail Assertions, Fuzz Categories) → Run & Report.
- **Full Key Coverage:** Recursively mutates every key including nested objects and arrays (key removal, null/empty, type confusion, boundary numbers, duplicated raw JSON keys, extra mass-assignment keys, case variations).
- **Naughty Strings:** Curated categories (Emoji, Zero-width/RTL/Bidi, Arabic, Chinese, Kannada & Devanagari, Wingdings/symbols, Zalgo, control chars/null bytes, Unicode normalization, format strings, special-character probes, very long strings) plus the bundled **Big List of Naughty Strings** (515 strings, MIT license in `LICENSE-BLNS.txt`).
- **Local Server Proxy:** Avoids browser CORS, supports HTTP/HTTPS, custom headers/auth, timeouts, optional TLS ignore for staging, concurrency, delay, and a Stop button.
- **Reports & History:** Export HTML (print-to-PDF ready), Markdown, and JSON. Past runs are saved in `./data/runs.json` with side-by-side comparison.
- **Requirements → Tests (100% Rule-Based, Zero AI):** Upload a text or document PRD/specification. Supported formats: `.docx`, `.doc`, `.odt`, `.rtf`, `.pdf`, `.epub`, `.md`, `.markdown`, `.txt`, `.text`, `.rst`, `.adoc`, `.asciidoc`, `.org`, `.tex`, `.html`, `.htm`, `.xhtml`, `.xlsx`, `.xls`, `.ods`, `.csv`, `.tsv`, `.json`, `.yaml`, `.yml`, `.xml`, `.raml`, `.graphql`. The extension and file content must match. Executables, scripts, archives, images, and macro-enabled Office files are rejected. Each file is capped at 25 MB. Spreadsheet rows are treated as requirement candidates using header detection (ID / Requirement / Description / Field / Type / Required / Constraints). OpenAPI/Swagger JSON or YAML is expanded into schema-constraint requirements. Deterministic rules (`lib/reqRules.js`) extract obligations, field constraints (lengths, numeric ranges, enums, formats), BOLA/BFLA access control, state transitions, idempotency, rate limits, and error codes—linking every generated test back to its exact section and page/line. Tests mapped to imported endpoint fields run automatically with Requirement-violation Red Alerts; unmapped tests become a manual Pass/Fail checklist exportable as CSV. Sample specs are bundled in `./samples/`. *(Note: scanned image-only PDFs require OCR, which is not included.)*
- **Bring Your Own AI Research Chat:** Connects to any OpenAI-compatible endpoint (Ollama `http://localhost:11434/v1`, LM Studio, OpenAI, xAI Grok, OpenRouter). API keys are stored only in `./data/ai.json` on your Mac and masked in the UI.
- **Maintenance Mode:** Toggle HTTP 503 maintenance mode at `http://127.0.0.1:4747/owner/maintenance` using the token in `./data/settings.json` (or `MAINTENANCE_TOKEN` env var), or force it on at boot with `MAINTENANCE_MODE=on`.

## Data & Privacy
All projects, run history, settings, and AI keys are stored locally in `./data/` on your machine. The server binds to `127.0.0.1` only.

## Licenses
- Bundled Big List of Naughty Strings (`lib/blns.json`): MIT License — see `LICENSE-BLNS.txt`.
