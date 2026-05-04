let recording = false;
let recordingStateResolved = false;
let hookInjected = false;
let lastUiEvent = null;
let pendingApiCalls = [];
let extensionContextInvalidated = false;

injectHook();
initializeRecordingState();

function injectHook() {
  if (hookInjected) return;
  hookInjected = true;

  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("src/page-hook.js");
  script.async = false;
  script.onload = () => script.remove();
  (document.documentElement || document.head).appendChild(script);
}

async function initializeRecordingState() {
  try {
    const state = await sendRuntimeMessage({ type: "getContentRecordingState", url: location.href });
    if (state?.recording) {
      recording = true;
      recordPageLoad("page-load");
      flushPendingApiCalls();
    } else {
      pendingApiCalls = [];
    }
  } catch (_error) {
    pendingApiCalls = [];
  } finally {
    recordingStateResolved = true;
  }
}

function isContextInvalidatedError(error) {
  return String(error?.message || error).includes("Extension context invalidated");
}

function handleRuntimeSendError(error) {
  if (isContextInvalidatedError(error)) {
    extensionContextInvalidated = true;
    recording = false;
    recordingStateResolved = true;
    pendingApiCalls = [];
  }
}

function sendRuntimeMessage(message) {
  if (extensionContextInvalidated) return Promise.resolve(null);

  try {
    return chrome.runtime.sendMessage(message).catch((error) => {
      handleRuntimeSendError(error);
      return null;
    });
  } catch (error) {
    handleRuntimeSendError(error);
    return Promise.resolve(null);
  }
}

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function textOf(element) {
  const text = element?.innerText || element?.textContent || "";
  return text.replace(/\s+/g, " ").trim().slice(0, 240) || null;
}

function associatedLabel(element) {
  if (!element) return null;
  if (element.labels?.length) {
    return Array.from(element.labels)
      .map((label) => textOf(label))
      .filter(Boolean)
      .join(" ");
  }

  const parentLabel = element.closest?.("label");
  return parentLabel ? textOf(parentLabel) : null;
}

function describeElement(element) {
  if (!element || element.nodeType !== Node.ELEMENT_NODE) return null;

  return {
    tag: element.tagName.toLowerCase(),
    role: element.getAttribute("role"),
    text: textOf(element),
    ariaLabel: element.getAttribute("aria-label"),
    title: element.getAttribute("title"),
    alt: element.getAttribute("alt"),
    name: element.getAttribute("name"),
    id: element.id || null,
    type: element.getAttribute("type"),
    label: associatedLabel(element)
  };
}

function elementLabel(element) {
  const details = describeElement(element);
  return (
    details?.ariaLabel ||
    details?.text ||
    details?.title ||
    details?.alt ||
    details?.label ||
    details?.name ||
    details?.id ||
    details?.tag ||
    null
  );
}

function sendTimelineEvent(event) {
  if (!recording) return;
  sendRuntimeMessage({ type: "timelineEvent", event });
}

function recordPageLoad(reason) {
  const event = {
    id: makeId("evt"),
    type: "ui.page-load",
    timestamp: nowIso(),
    url: location.href,
    label: "page-load",
    reason,
    element: {
      tag: "document",
      role: "document",
      text: document.title || null,
      ariaLabel: null,
      title: document.title || null,
      alt: null,
      name: null,
      id: null,
      type: null,
      label: "page-load"
    }
  };
  lastUiEvent = event;
  sendTimelineEvent(event);
}

function recordUiEvent(type, target) {
  const event = {
    id: makeId("evt"),
    type,
    timestamp: nowIso(),
    url: location.href,
    label: elementLabel(target),
    element: describeElement(target)
  };
  lastUiEvent = event;
  sendTimelineEvent(event);
}

function recordNavigation(reason) {
  sendTimelineEvent({
    id: makeId("nav"),
    type: "navigation",
    timestamp: nowIso(),
    url: location.href,
    reason
  });
}

function correlateApiCall(apiCall) {
  return {
    ...apiCall,
    correlation: lastUiEvent
      ? {
          previousUiEventId: lastUiEvent.id,
          previousUiLabel: lastUiEvent.label,
          timeSincePreviousUiMs: Math.max(0, Date.now() - Date.parse(lastUiEvent.timestamp)),
          routeAtCall: location.href
        }
      : {
          routeAtCall: location.href
        }
  };
}

function handleApiCall(apiCall) {
  if (!recordingStateResolved && !recording) {
    pendingApiCalls.push(apiCall);
    return;
  }

  if (!recording) return;
  sendTimelineEvent(correlateApiCall(apiCall));
}

function flushPendingApiCalls() {
  const calls = pendingApiCalls;
  pendingApiCalls = [];
  for (const apiCall of calls) {
    sendTimelineEvent(correlateApiCall(apiCall));
  }
}

document.addEventListener(
  "click",
  (event) => {
    const target = event.target?.closest?.("button,a,input,select,textarea,[role='button'],[role='menuitem']");
    if (target) recordUiEvent("ui.click", target);
  },
  true
);

document.addEventListener(
  "submit",
  (event) => {
    recordUiEvent("ui.submit", event.target);
  },
  true
);

window.addEventListener("hashchange", () => recordNavigation("hashchange"));
window.addEventListener("popstate", () => recordNavigation("popstate"));

for (const method of ["pushState", "replaceState"]) {
  const original = history[method];
  history[method] = function patchedHistoryMethod(...args) {
    const result = original.apply(this, args);
    recordNavigation(method);
    return result;
  };
}

window.addEventListener("message", (event) => {
  if (event.source !== window || event.data?.source !== "workflow-recorder-page") return;
  if (event.data.type !== "api.call") return;
  handleApiCall(event.data.payload);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "startContentRecording") {
    recording = true;
    recordingStateResolved = true;
    recordPageLoad("recording-started");
    flushPendingApiCalls();
    sendResponse({ ok: true });
    return true;
  }

  if (message?.type === "stopContentRecording") {
    recordNavigation("recording-stopped");
    recording = false;
    pendingApiCalls = [];
    sendResponse({ ok: true });
    return true;
  }

  return false;
});
