# AGENTS.md

## Project Goal

Build a consent-based browser extension that records an authorized user's SaaS workflow and exports clean metadata for generating an AI assistant tool.

The extension must not collect data silently. Recording is explicit, user-started, and user-stopped from a visible extension drawer.

## Core Workflow

1. The user opens the extension drawer on the right side of the SaaS page.
2. The user enters a workflow name, for example `Book Flight`.
3. The user clicks `Start`.
4. The user performs the workflow in the SaaS application.
5. The extension records UI events and API calls as a timeline.
6. The user clicks `Stop`.
7. The extension shows distinct hostnames captured during the workflow.
8. The user unchecks noisy hostnames.
9. The extension exports clean workflow metadata to a file.
10. Unchecked hostnames are persisted as excluded hostnames for future recordings.

## Hostname Filtering

Keep hostname filtering simple in the first version.

- Do not use `include`, `exclude`, or `review` states.
- Show a checkbox list of distinct hostnames after recording stops.
- Checked hostnames remain in the export.
- Unchecked hostnames are removed from the export.
- Unchecked hostnames are saved as previously excluded hostnames.
- On future recordings for the same SaaS origin, API calls from previously excluded hostnames must not be stored.

Store exclusions per SaaS origin, with optional global exclusions later if needed.

```ts
type HostFilterStore = {
  excludedHostnamesByAppOrigin: Record<string, string[]>;
};
```

Capture-time filtering:

```ts
function isExcludedHostname(
  pageOrigin: string,
  hostname: string,
  store: HostFilterStore
) {
  return store.excludedHostnamesByAppOrigin[pageOrigin]?.includes(hostname) ?? false;
}
```

If a hostname is already excluded, do not store request headers, request bodies, response headers, response bodies, or full URL query values for that call.

## Timeline Model

The exported metadata should be a chronological timeline containing UI events and complete API call events.

API requests and responses must not be stored as separate timeline event types. Use a single `api.call` event with nested `request` and `response` fields.

```ts
type TimelineEvent = UiEvent | ApiCallEvent | NavigationEvent;

type ApiCallEvent = {
  id: string;
  type: "api.call";
  timestamp: string;
  durationMs: number;
  method: string;
  url: string;
  hostname: string;
  path: string;
  request: {
    headers: Record<string, string>;
    query: Record<string, string | string[]>;
    body?: unknown;
    bodyShape?: unknown;
    redactions: Redaction[];
  };
  response: {
    status: number;
    statusText?: string;
    headers: Record<string, string>;
    body?: unknown;
    bodyShape?: unknown;
    redactions: Redaction[];
  };
  correlation?: {
    previousUiEventId?: string;
    previousUiLabel?: string;
    timeSincePreviousUiMs?: number;
    routeAtCall?: string;
  };
};
```

## UI Event Capture

Capture UI metadata that explains the user's workflow without depending only on raw DOM selectors.

For clicked or submitted elements, prefer accessible labels:

1. `aria-label`
2. visible text
3. `title`
4. `alt`
5. associated form label
6. element role and tag

Record useful context such as current URL, route, element tag, role, text, accessible name, and nearby form metadata.

## API Capture

The extension should observe page-level `fetch` and `XMLHttpRequest` calls.

Because content scripts run in an isolated world, use an injected page script to wrap `window.fetch` and `XMLHttpRequest`. The injected script posts sanitized API call metadata back to the content script with `window.postMessage`. The content script forwards accepted events to extension storage.

Store API calls as complete `api.call` objects containing request and response context together.

## Storage

Use browser-local storage only for the first version.

Prefer IndexedDB for workflow timelines because API payloads may exceed `chrome.storage.local` limits. `chrome.storage.local` is acceptable for small settings such as hostname exclusions.

Suggested storage split:

- IndexedDB: workflow sessions, timeline events, API payload metadata.
- `chrome.storage.local`: excluded hostnames and extension settings.

## Export Shape

The exported JSON should include:

- workflow name and slug
- recording start and stop timestamps
- SaaS page origin
- hostname exclusions applied to this export
- chronological timeline
- UI events
- `api.call` events with nested request and response fields
- redaction report
- derived tool candidate

Example derived tool candidate:

```json
{
  "toolCandidate": {
    "name": "book-flight",
    "description": "Use this tool when you need to search, select, and book a flight.",
    "observedApiCalls": [
      "POST /flights/search",
      "POST /flights/hold",
      "POST /bookings"
    ],
    "observedUiSteps": [
      "Search flights",
      "Select flight",
      "Book flight",
      "Confirm booking"
    ]
  }
}
```

## Privacy And Safety Requirements

The extension must be consent-based and visible while recording.

Redact sensitive data by default:

- `Authorization` headers
- cookies
- tokens
- passwords
- payment fields
- session identifiers
- secrets
- highly sensitive personal data

Avoid storing raw payload values unless needed for authorized assistant-generation work. Prefer schema shapes where possible.

The user must be able to stop recording, delete recorded workflow data, and restore previously excluded hostnames.

## Implementation Notes

Prefer a Chrome Manifest V3 extension architecture:

- side panel or drawer UI for workflow controls
- content script for UI event capture and page-script injection
- injected page script for `fetch` and `XMLHttpRequest` interception
- background service worker for coordination and persistence
- IndexedDB for large session timelines
- `chrome.storage.local` for settings and hostname exclusions

Keep the first version focused on explicit recording, clean timeline export, and persistent hostname exclusion. Add advanced classification later only if the simple checkbox workflow is not enough.
