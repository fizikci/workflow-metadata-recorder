const DB_NAME = "workflow-recorder";
const DB_VERSION = 1;
const SETTINGS_KEY = "hostFilters";
const ACTIVE_SESSIONS_KEY = "activeSessionsByTabId";

let dbPromise;
let activeSessionByTabId = new Map();

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

function openDb() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("sessions")) {
        db.createObjectStore("sessions", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("events")) {
        const store = db.createObjectStore("events", { keyPath: "id" });
        store.createIndex("sessionId", "sessionId");
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

async function tx(storeName, mode, callback) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    const result = callback(store);
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error);
  });
}

async function getOne(storeName, key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readonly");
    const request = transaction.objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getEvents(sessionId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("events", "readonly");
    const index = transaction.objectStore("events").index("sessionId");
    const request = index.getAll(sessionId);
    request.onsuccess = () => resolve(request.result.sort((a, b) => a.sequence - b.sequence));
    request.onerror = () => reject(request.error);
  });
}

async function putSession(session) {
  await tx("sessions", "readwrite", (store) => store.put(session));
}

async function putEvent(sessionId, event, sequence) {
  await tx("events", "readwrite", (store) => store.put({ ...event, sessionId, sequence }));
}

async function deleteSessionData(sessionId) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(["sessions", "events"], "readwrite");
    transaction.objectStore("sessions").delete(sessionId);
    const index = transaction.objectStore("events").index("sessionId");
    const request = index.openCursor(IDBKeyRange.only(sessionId));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
}

async function getHostFilters() {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  return result[SETTINGS_KEY] || { excludedHostnamesByAppOrigin: {} };
}

async function setHostFilters(filters) {
  await chrome.storage.local.set({ [SETTINGS_KEY]: filters });
}

async function persistActiveSessions() {
  await chrome.storage.local.set({
    [ACTIVE_SESSIONS_KEY]: Object.fromEntries(activeSessionByTabId)
  });
}

async function loadActiveSessions() {
  const result = await chrome.storage.local.get(ACTIVE_SESSIONS_KEY);
  const sessions = result[ACTIVE_SESSIONS_KEY] || {};
  activeSessionByTabId = new Map(Object.entries(sessions).map(([key, value]) => [Number(key), value]));
  return activeSessionByTabId;
}

async function activeSessionForTab(tabId) {
  if (activeSessionByTabId.has(tabId)) {
    return activeSessionByTabId.get(tabId);
  }

  await loadActiveSessions();
  return activeSessionByTabId.get(tabId);
}

async function setActiveSession(tabId, session) {
  activeSessionByTabId.set(tabId, session);
  await persistActiveSessions();
}

async function clearActiveSession(tabId) {
  activeSessionByTabId.delete(tabId);
  await persistActiveSessions();
}

async function clearActiveSessionEverywhere(sessionId) {
  await loadActiveSessions();
  for (const [tabId, active] of activeSessionByTabId.entries()) {
    if (active?.sessionId === sessionId) {
      activeSessionByTabId.delete(tabId);
    }
  }
  await persistActiveSessions();
}

async function tabIdsForSession(sessionId) {
  await loadActiveSessions();
  return Array.from(activeSessionByTabId.entries())
    .filter(([, active]) => active?.sessionId === sessionId)
    .map(([tabId]) => tabId);
}

function originFromUrl(url) {
  try {
    return new URL(url).origin;
  } catch (_error) {
    return null;
  }
}

function hostnameFromUrl(url) {
  try {
    return new URL(url).hostname;
  } catch (_error) {
    return null;
  }
}

function pathnameFromUrl(url) {
  try {
    return new URL(url).pathname;
  } catch (_error) {
    return url;
  }
}

function domainFromHostname(hostname) {
  if (!hostname) return null;
  const normalized = hostname.toLowerCase();
  if (normalized === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(normalized)) return normalized;

  const parts = normalized.split(".").filter(Boolean);
  if (parts.length <= 2) return normalized;

  const twoPartSuffixes = new Set([
    "co.uk",
    "com.au",
    "com.br",
    "com.tr",
    "com.mx",
    "co.jp",
    "co.in",
    "co.nz",
    "org.uk",
    "net.au"
  ]);
  const suffix = parts.slice(-2).join(".");
  const keep = twoPartSuffixes.has(suffix) ? 3 : 2;
  return parts.slice(-keep).join(".");
}

function domainFromUrl(url) {
  return domainFromHostname(hostnameFromUrl(url));
}

function sessionDomain(session) {
  return session.pageDomain || domainFromUrl(session.pageOrigin);
}

async function activeSessionForUrl(url) {
  const domain = domainFromUrl(url);
  if (!domain) return null;

  await loadActiveSessions();
  const candidatesBySessionId = new Map();
  for (const active of activeSessionByTabId.values()) {
    if (active?.sessionId) candidatesBySessionId.set(active.sessionId, active);
  }

  const candidates = [];
  for (const active of candidatesBySessionId.values()) {
    const session = await getOne("sessions", active.sessionId);
    if (session?.status === "recording" && sessionDomain(session) === domain) {
      candidates.push({ session, active });
    }
  }

  candidates.sort((a, b) => Date.parse(b.session.startedAt) - Date.parse(a.session.startedAt));
  return candidates[0]?.active ?? null;
}

async function activeSessionForTabOrUrl(tabId, url) {
  const active = await activeSessionForTab(tabId);
  if (active) return active;

  const domainActive = await activeSessionForUrl(url);
  if (domainActive && tabId != null) {
    await setActiveSession(tabId, domainActive);
  }
  return domainActive;
}

function isExcludedHostname(pageOrigin, hostname, filters) {
  return filters.excludedHostnamesByAppOrigin[pageOrigin]?.includes(hostname) ?? false;
}

function isExcludedHostnameForSession(session, hostname, filters) {
  return (
    isExcludedHostname(sessionDomain(session), hostname, filters) ||
    isExcludedHostname(session.pageOrigin, hostname, filters)
  );
}

function excludedHostnamesForKey(filters, primaryKey, fallbackKey) {
  return filters.excludedHostnamesByAppOrigin[primaryKey] || filters.excludedHostnamesByAppOrigin[fallbackKey] || [];
}

async function addExcludedHostnames(pageOrigin, hostnames) {
  if (!pageOrigin || hostnames.length === 0) return;

  const filters = await getHostFilters();
  const existing = new Set(filters.excludedHostnamesByAppOrigin[pageOrigin] || []);
  for (const hostname of hostnames) existing.add(hostname);
  filters.excludedHostnamesByAppOrigin[pageOrigin] = Array.from(existing).sort();
  await setHostFilters(filters);
}

async function restoreExcludedHostname(pageOrigin, hostname) {
  if (!pageOrigin || !hostname) return;

  const filters = await getHostFilters();
  const hostnames = filters.excludedHostnamesByAppOrigin[pageOrigin] || [];
  filters.excludedHostnamesByAppOrigin[pageOrigin] = hostnames.filter((item) => item !== hostname);
  await setHostFilters(filters);
}

async function setHostnameExcluded(pageOrigin, hostname, excluded) {
  if (excluded) {
    await addExcludedHostnames(pageOrigin, [hostname]);
  } else {
    await restoreExcludedHostname(pageOrigin, hostname);
  }
}

function makeSessionId() {
  return `session_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function makeFilename(slug) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `workflow-metadata-${slug || "workflow"}-${timestamp}.json`;
}

function buildToolCandidate(session, timeline) {
  const observedUiSteps = timeline
    .filter((event) => event.type?.startsWith("ui."))
    .map((event) => event.label)
    .filter(Boolean);

  const observedApiCalls = timeline
    .filter((event) => event.type === "api.call")
    .map((event) => `${event.method} ${pathnameFromUrl(event.url)}`);

  return {
    name: session.workflowSlug,
    description: `Use this tool when you need to ${session.workflowName.toLowerCase()}.`,
    observedUiSteps: Array.from(new Set(observedUiSteps)),
    observedApiCalls: Array.from(new Set(observedApiCalls))
  };
}

function stripInternalFields({ sessionId, sequence, ...event }) {
  return event;
}

function stripSummaryFields({ sessionId, ...event }) {
  return event;
}

async function summaryForTab(tabId, url) {
  const active = await activeSessionForTabOrUrl(tabId, url);
  if (!active) {
    const filters = await getHostFilters();
    const pageOrigin = originFromUrl(url);
    const pageDomain = domainFromUrl(url);
    return {
      status: "idle",
      pageOrigin,
      pageDomain,
      hostFilterKey: pageDomain || pageOrigin,
      workflowName: "",
      uiEventCount: 0,
      apiCallCount: 0,
      hosts: [],
      uiEvents: [],
      apiCalls: [],
      excludedHostnames: excludedHostnamesForKey(filters, pageDomain, pageOrigin)
    };
  }

  const session = await getOne("sessions", active.sessionId);
  const events = await getEvents(active.sessionId);
  const filters = await getHostFilters();
  const hostCounts = new Map();
  let uiEventCount = 0;
  let apiCallCount = 0;

  for (const event of events) {
    if (event.type === "api.call") {
      apiCallCount += 1;
      hostCounts.set(hostnameFromUrl(event.url), (hostCounts.get(hostnameFromUrl(event.url)) || 0) + 1);
    }
    if (event.type?.startsWith("ui.")) uiEventCount += 1;
  }

  return {
    status: session.status,
    pageOrigin: session.pageOrigin,
    pageDomain: sessionDomain(session),
    hostFilterKey: sessionDomain(session),
    workflowName: session.workflowName,
    uiEventCount,
    apiCallCount,
    hosts: Array.from(hostCounts, ([hostname, count]) => ({ hostname, count })).sort((a, b) =>
      a.hostname.localeCompare(b.hostname)
    ),
    uiEvents: events.filter((event) => event.type?.startsWith("ui.")).map(stripSummaryFields),
    apiCalls: events.filter((event) => event.type === "api.call").map(stripSummaryFields),
    excludedHostnames: excludedHostnamesForKey(filters, sessionDomain(session), session.pageOrigin)
  };
}

async function notifyPanel(tabId) {
  chrome.runtime.sendMessage({ type: "sessionUpdated", tabId }).catch(() => {});
}

async function startRecording(message) {
  const pageOrigin = originFromUrl(message.tabUrl);
  const pageDomain = domainFromUrl(message.tabUrl);
  const session = {
    id: makeSessionId(),
    tabId: message.tabId,
    status: "recording",
    workflowName: message.workflowName,
    workflowSlug: message.workflowSlug,
    pageOrigin,
    pageDomain,
    startedAt: new Date().toISOString(),
    stoppedAt: null,
    sequence: 0
  };

  await setActiveSession(message.tabId, { sessionId: session.id });
  await putSession(session);
  await chrome.tabs.sendMessage(message.tabId, { type: "startContentRecording" }).catch(() => {});
  await notifyPanel(message.tabId);
  return { ok: true, sessionId: session.id };
}

async function stopRecording(tabId, url) {
  const active = await activeSessionForTabOrUrl(tabId, url);
  if (!active) return { ok: false };

  const session = await getOne("sessions", active.sessionId);
  session.status = "stopped";
  session.stoppedAt = new Date().toISOString();
  await putSession(session);
  for (const mappedTabId of await tabIdsForSession(session.id)) {
    await chrome.tabs.sendMessage(mappedTabId, { type: "stopContentRecording" }).catch(() => {});
  }
  await notifyPanel(tabId);
  return { ok: true };
}

async function contentRecordingState(tabId, url) {
  const active = await activeSessionForTabOrUrl(tabId, url);
  if (!active) return { recording: false };

  const session = await getOne("sessions", active.sessionId);
  if (!session || session.status !== "recording") return { recording: false };

  const pageDomain = domainFromUrl(url);
  return {
    recording: pageDomain === sessionDomain(session),
    sessionId: session.id,
    pageOrigin: session.pageOrigin,
    pageDomain: sessionDomain(session)
  };
}

async function storeTimelineEvent(tabId, event) {
  const active = await activeSessionForTabOrUrl(tabId, event.url);
  if (!active) return;

  const session = await getOne("sessions", active.sessionId);
  if (!session || session.status !== "recording") return;

  if (event.type === "api.call") {
    const filters = await getHostFilters();
    if (isExcludedHostnameForSession(session, hostnameFromUrl(event.url), filters)) {
      return;
    }
  }

  session.sequence += 1;
  await putEvent(session.id, event, session.sequence);
  await putSession(session);
  await notifyPanel(tabId);
}

async function exportSession(tabId, url, includedHostnames) {
  const active = await activeSessionForTabOrUrl(tabId, url);
  if (!active) throw new Error("No active session");

  const session = await getOne("sessions", active.sessionId);
  const events = await getEvents(session.id);
  const included = new Set(includedHostnames);
  const allHosts = Array.from(new Set(events.filter((event) => event.type === "api.call").map((event) => hostnameFromUrl(event.url))));
  const newlyExcluded = allHosts.filter((hostname) => !included.has(hostname));
  await addExcludedHostnames(sessionDomain(session), newlyExcluded);

  const timeline = events
    .filter((event) => event.type !== "api.call" || included.has(hostnameFromUrl(event.url)))
    .map(stripInternalFields);
  const metadata = {
    workflow: {
      name: session.workflowName,
      slug: session.workflowSlug,
      startedAt: session.startedAt,
      stoppedAt: session.stoppedAt,
      pageOrigin: session.pageOrigin,
      pageDomain: sessionDomain(session)
    },
    excludedHostnamesApplied: newlyExcluded,
    timeline,
    toolCandidate: buildToolCandidate(session, timeline)
  };

  return {
    filename: makeFilename(session.workflowSlug),
    metadata
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message.type === "startRecording") return startRecording(message);
    if (message.type === "stopRecording") return stopRecording(message.tabId, message.tabUrl);
    if (message.type === "timelineEvent") {
      await storeTimelineEvent(sender.tab?.id, message.event);
      return { ok: true };
    }
    if (message.type === "getContentRecordingState") return contentRecordingState(sender.tab?.id, message.url);
    if (message.type === "getSummary") return summaryForTab(message.tabId, message.tabUrl);
    if (message.type === "exportSession") return exportSession(message.tabId, message.tabUrl, message.includedHostnames);
    if (message.type === "restoreExcludedHostname") {
      await restoreExcludedHostname(message.pageOrigin, message.hostname);
      return { ok: true };
    }
    if (message.type === "setHostnameExcluded") {
      await setHostnameExcluded(message.pageOrigin, message.hostname, message.excluded);
      return { ok: true };
    }
    if (message.type === "deleteCurrentSession") {
      const active = await activeSessionForTabOrUrl(message.tabId, message.tabUrl);
      if (active) {
        await deleteSessionData(active.sessionId);
        await clearActiveSessionEverywhere(active.sessionId);
      }
      return { ok: true };
    }
    if (message.type === "deleteTimelineEvent") {
      const active = await activeSessionForTabOrUrl(message.tabId, message.tabUrl);
      if (active) {
        await tx("events", "readwrite", (store) => store.delete(message.eventId));
      }
      return { ok: true };
    }
    return { ok: false };
  })()
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});
