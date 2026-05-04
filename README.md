# Workflow Metadata Recorder

A small personal Chrome Manifest V3 extension for explicitly recording SaaS workflows as local metadata.

## What It Does

- Opens a right-side extension panel.
- Starts and stops named workflow recordings.
- Captures UI events such as clicks, submits, and route changes.
- Captures page `fetch` and `XMLHttpRequest` calls as single `api.call` timeline events with nested request and response data.
- Shows distinct API hostnames after recording.
- Lets you uncheck noisy hostnames before export.
- Remembers unchecked hostnames per SaaS origin and skips storing them in future recordings.
- Exports clean JSON metadata for later LLM tool generation.

## Load In Chrome

1. Open `chrome://extensions`.
2. Enable Developer Mode.
3. Click `Load unpacked`.
4. Select this project folder.
5. Open a SaaS page and click the extension icon.

## Notes

This extension is intended for authorized personal workflow discovery. Recording is explicit and visible in the side panel. Sensitive headers and common sensitive fields are redacted by default.
