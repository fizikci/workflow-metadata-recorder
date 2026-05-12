const workflowNameInput = document.getElementById("workflowName");
const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const exportBtn = document.getElementById("exportBtn");
const deleteBtn = document.getElementById("deleteBtn");
const selectAllBtn = document.getElementById("selectAllBtn");
const statusBadge = document.getElementById("statusBadge");
const originEl = document.getElementById("origin");
const timelineCountEl = document.getElementById("timelineCount");
const hostCountEl = document.getElementById("hostCount");
const timelineViewBtn = document.getElementById("timelineViewBtn");
const hostsViewBtn = document.getElementById("hostsViewBtn");
const dataTitle = document.getElementById("dataTitle");
const dataHint = document.getElementById("dataHint");
const treeList = document.getElementById("treeList");
const timelineSearch = document.getElementById("timelineSearch");
const noticeEl = document.getElementById("notice");
const noticeTitleEl = document.getElementById("noticeTitle");
const noticeMessageEl = document.getElementById("noticeMessage");

let currentSummary = null;
let activeView = "timeline";
let hostSelections = {};

function hostnameFromUrl(url) {
  try {
    return new URL(url).hostname;
  } catch (_error) {
    return "";
  }
}

function isContextInvalidatedError(error) {
  return String(error?.message || error).includes("Extension context invalidated");
}

function showNotice(title, message) {
  noticeTitleEl.textContent = title;
  noticeMessageEl.textContent = message;
  noticeEl.classList.remove("hidden");
}

function hideNotice() {
  noticeEl.classList.add("hidden");
}

async function sendMessage(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    if (isContextInvalidatedError(error)) {
      showNotice(
        "Extension context changed",
        "Reload this extension panel and the target page, then restart the workflow if the recorder stopped."
      );
    } else {
      showNotice("Recorder message failed", error?.message || "Reload the target page, then try again.");
    }
    return null;
  }
}

function slugify(value) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function getActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  } catch (error) {
    if (isContextInvalidatedError(error)) {
      showNotice(
        "Extension context changed",
        "Reload this extension panel and the target page, then restart the workflow if the recorder stopped."
      );
    } else {
      showNotice("Unable to read active tab", error?.message || "Reload the extension panel, then try again.");
    }
    return null;
  }
}

function renderStatus(status) {
  statusBadge.className = `badge ${status}`;
  statusBadge.textContent = status.charAt(0).toUpperCase() + status.slice(1);
  startBtn.disabled = status === "recording";
  stopBtn.disabled = status !== "recording";
  exportBtn.disabled = status === "recording";
}

function renderSummary(summary) {
  currentSummary = summary;
  renderStatus(summary?.status ?? "idle");
  originEl.textContent = summary?.pageOrigin ?? "No active session";
  workflowNameInput.value = summary?.workflowName ?? workflowNameInput.value;
  hostCountEl.textContent = String(summary?.hosts?.length ?? 0);
  syncHostSelections(summary?.hosts ?? [], summary?.excludedHostnames ?? []);
  renderTimelineCount();
  renderActiveView();
}

function syncHostSelections(hosts, excludedHostnames) {
  const excluded = new Set(excludedHostnames);
  const nextSelections = {};
  for (const host of hosts) {
    nextSelections[host.hostname] = hostSelections[host.hostname] ?? !excluded.has(host.hostname);
  }
  hostSelections = nextSelections;
}

function filteredTimeline() {
  const events = [...(currentSummary?.uiEvents ?? []), ...(currentSummary?.apiCalls ?? [])];
  return events
    .filter((event) => event.type !== "api.call" || (hostSelections[hostnameFromUrl(event.url)] ?? true))
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
}

function renderTimelineCount() {
  timelineCountEl.textContent = String(filteredTimeline().length);
}

async function persistHostSelection(hostname, checked) {
  if (!hostname) return;
  await sendMessage({
    type: "setHostnameExcluded",
    pageOrigin: currentSummary?.hostFilterKey || currentSummary?.pageDomain || currentSummary?.pageOrigin,
    hostname,
    excluded: !checked
  });
}

function setActiveView(nextView) {
  activeView = nextView;
  renderActiveView();
}

function renderActiveView() {
  timelineViewBtn.classList.toggle("active", activeView === "timeline");
  hostsViewBtn.classList.toggle("active", activeView === "hosts");
  selectAllBtn.classList.toggle("hidden", activeView !== "hosts");

  if (activeView === "timeline") {
    dataTitle.textContent = "Timeline";
    dataHint.textContent = "";
    timelineSearch.classList.remove("hidden");
    renderTimeline(filteredTimeline());
  }

  if (activeView === "hosts") {
    timelineSearch.classList.add("hidden");
    dataTitle.textContent = "Hosts";
    dataHint.textContent = "Uncheck noisy hosts before exporting. Unchecked hosts are remembered for this SaaS origin.";
    renderHosts(currentSummary?.hosts ?? []);
  }
}

function uiEventTitle(event, index) {
  return event.label || event.element?.tag || `${event.type} ${index + 1}`;
}

function apiCallTitle(event) {
  try {
    return `${event.method} ${new URL(event.url).pathname}`;
  } catch (_error) {
    return `${event.method} ${event.url}`;
  }
}

function timelineTitle(event, index) {
  if (event.type === "api.call") return apiCallTitle(event);
  return uiEventTitle(event, index);
}

function timelineDetail(event) {
  if (event.type === "api.call") {
    return {
      type: event.type,
      method: event.method,
      url: event.url,
      durationMs: event.durationMs,
      request: event.request,
      response: event.response
    };
  }

  return {
    type: event.type,
    timestamp: event.timestamp,
    url: event.url,
    label: event.label,
    element: event.element
  };
}

function matchesSearch(item, keyword) {
  if (!keyword) return true;
  return JSON.stringify(timelineDetail(item)).toLowerCase().includes(keyword);
}

function renderTimeline(items) {
  treeList.replaceChildren();
  const keyword = timelineSearch.value.trim().toLowerCase();
  const visible = items.filter((item) => matchesSearch(item, keyword));

  if (items.length === 0) {
    treeList.append(emptyState("No data recorded yet."));
    return;
  }

  if (visible.length === 0) {
    treeList.append(emptyState("No items match your search."));
    return;
  }

  items = visible;

  items.forEach((item, index) => {
    const details = document.createElement("details");
    details.className = `tree-item ${item.type === "api.call" ? "timeline-api-call" : "timeline-ui-event"}`;

    const summary = document.createElement("summary");
    summary.className = "tree-summary";

    const title = document.createElement("span");
    title.className = "tree-title";
    title.textContent = timelineTitle(item, index);

    const meta = document.createElement("span");
    meta.className = "tree-meta";
    meta.textContent = item.type === "api.call" ? item.hostname : item.type;

    const trashBtn = document.createElement("button");
    trashBtn.className = "timeline-delete-btn";
    trashBtn.title = "Delete this event";
    trashBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
    trashBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      event.preventDefault();
      const tab = await getActiveTab();
      await sendMessage({ type: "deleteTimelineEvent", tabId: tab?.id, tabUrl: tab?.url, eventId: item.id });
      await refresh();
    });

    summary.append(title, meta, trashBtn);
    details.append(summary, renderJsonTree(timelineDetail(item)));
    treeList.append(details);
  });
}

function renderHosts(hosts) {
  treeList.replaceChildren();

  if (hosts.length === 0) {
    treeList.append(emptyState("No API hosts recorded yet."));
  } else {
    for (const host of hosts) {
      const details = document.createElement("details");
      details.className = "tree-item host-tree-item";

      const summary = document.createElement("summary");
      summary.className = "tree-summary";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = hostSelections[host.hostname] ?? true;
      checkbox.dataset.hostname = host.hostname;
      checkbox.addEventListener("click", (event) => event.stopPropagation());
      checkbox.addEventListener("change", async () => {
        hostSelections[host.hostname] = checkbox.checked;
        renderTimelineCount();
        if (activeView === "timeline") {
          renderActiveView();
        }
        await persistHostSelection(host.hostname, checkbox.checked);
        await refresh();
      });

      const title = document.createElement("span");
      title.className = "tree-title";
      title.textContent = host.hostname;

      const meta = document.createElement("span");
      meta.className = "tree-meta";
      meta.textContent = `${host.count} call${host.count === 1 ? "" : "s"}`;

      summary.append(checkbox, title, meta);
      details.append(summary, renderJsonTree(host));
      treeList.append(details);
    }
  }

  renderExcludedInHosts(currentSummary?.excludedHostnames ?? []);
}

function renderJsonTree(value) {
  const container = document.createElement("div");
  container.className = "json-tree";
  container.append(renderJsonNode(value, { expanded: true }));
  return container;
}

function renderJsonNode(value, options = {}) {
  if (!isExpandable(value)) {
    const leaf = document.createElement("span");
    leaf.className = `json-leaf ${jsonType(value)}`;
    leaf.textContent = formatPrimitive(value);
    return leaf;
  }

  const details = document.createElement("details");
  details.className = "json-node";
  details.open = options.expanded ?? false;

  const summary = document.createElement("summary");
  summary.className = "json-summary";

  const marker = document.createElement("span");
  marker.className = "json-marker";
  marker.textContent = Array.isArray(value) ? "Array" : "Object";

  const count = document.createElement("span");
  count.className = "json-count";
  count.textContent = Array.isArray(value) ? `${value.length}` : `${Object.keys(value).length}`;

  summary.append(marker, count);
  details.append(summary);

  const entries = document.createElement("div");
  entries.className = "json-entries";

  const iterable = Array.isArray(value) ? value.entries() : Object.entries(value);
  for (const [key, nested] of iterable) {
    const row = document.createElement("div");
    row.className = "json-row";

    const keyEl = document.createElement("span");
    keyEl.className = "json-key";
    keyEl.textContent = Array.isArray(value) ? `[${key}]` : key;

    row.append(keyEl, renderJsonNode(nested));
    entries.append(row);
  }

  details.append(entries);
  return details;
}

function isExpandable(value) {
  return value !== null && typeof value === "object";
}

function jsonType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function formatPrimitive(value) {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === undefined) return "undefined";
  return String(value);
}

function emptyState(text) {
  const div = document.createElement("div");
  div.className = "empty-state";
  div.textContent = text;
  return div;
}

function renderExcludedInHosts(hostnames) {
  const section = document.createElement("div");
  section.className = "excluded-hosts";

  const header = document.createElement("div");
  header.className = "subsection-title";

  const title = document.createElement("h3");
  title.textContent = "Previously excluded";

  const refreshButton = document.createElement("button");
  refreshButton.className = "link-button";
  refreshButton.textContent = "Refresh";
  refreshButton.addEventListener("click", refresh);

  header.append(title, refreshButton);
  section.append(header);

  if (hostnames.length === 0) {
    section.append(emptyState("None"));
    treeList.append(section);
    return;
  }

  for (const hostname of hostnames) {
    const row = document.createElement("div");
    row.className = "excluded-row";

    const name = document.createElement("span");
    name.className = "hostname";
    name.textContent = hostname;

    const button = document.createElement("button");
    button.className = "link-button";
    button.textContent = "Restore";
    button.addEventListener("click", async () => {
      await sendMessage({
        type: "restoreExcludedHostname",
        pageOrigin: currentSummary?.hostFilterKey || currentSummary?.pageDomain || currentSummary?.pageOrigin,
        hostname
      });
      await refresh();
    });

    row.append(name, button);
    section.append(row);
  }

  treeList.append(section);
}

function checkedHostnames() {
  return Object.entries(hostSelections)
    .filter(([, checked]) => checked)
    .map(([hostname]) => hostname);
}

async function refresh() {
  const tab = await getActiveTab();
  const summary = await sendMessage({ type: "getSummary", tabId: tab?.id, tabUrl: tab?.url });
  if (summary) {
    hideNotice();
    renderSummary(summary);
  } else {
    renderStatus("idle");
  }
}

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

startBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  const workflowName = workflowNameInput.value.trim();
  if (!workflowName) {
    workflowNameInput.focus();
    return;
  }

  await sendMessage({
    type: "startRecording",
    tabId: tab.id,
    tabUrl: tab.url,
    workflowName,
    workflowSlug: slugify(workflowName)
  });
  await refresh();
});

stopBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  await sendMessage({ type: "stopRecording", tabId: tab?.id, tabUrl: tab?.url });
  activeView = "hosts";
  await refresh();
});

exportBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  const exportData = await sendMessage({
    type: "exportSession",
    tabId: tab?.id,
    tabUrl: tab?.url,
    includedHostnames: checkedHostnames()
  });
  if (!exportData) return;

  downloadJson(exportData.filename, exportData.metadata);
  await refresh();
});

selectAllBtn.addEventListener("click", async () => {
  const hostnames = [];
  for (const input of treeList.querySelectorAll("input[type='checkbox']")) {
    input.checked = true;
    hostSelections[input.dataset.hostname] = true;
    hostnames.push(input.dataset.hostname);
  }
  renderTimelineCount();
  await Promise.all(hostnames.map((hostname) => persistHostSelection(hostname, true)));
  await refresh();
});

timelineSearch.addEventListener("input", () => {
  if (activeView === "timeline") renderTimeline(filteredTimeline());
});

timelineViewBtn.addEventListener("click", () => setActiveView("timeline"));
hostsViewBtn.addEventListener("click", () => setActiveView("hosts"));

deleteBtn.addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  await sendMessage({ type: "deleteCurrentSession", tabId: tab?.id, tabUrl: tab?.url });
  activeView = "timeline";
  await refresh();
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "sessionUpdated") {
    refresh();
  }
});

refresh();
