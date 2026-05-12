(function installWorkflowRecorderHook() {
  if (window.__workflowRecorderHookInstalled) return;
  window.__workflowRecorderHookInstalled = true;

  const sensitiveHeaderNames = new Set([
    "authorization",
    "cookie",
    "set-cookie",
    "x-api-key",
    "x-auth-token",
    "proxy-authorization"
  ]);

  const sensitiveFieldPattern = /(password|token|secret|authorization|cookie|card|cvv|cvc|ssn|session)/i;

  function makeId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function normalizeHeaders(headers) {
    const output = {};
    if (!headers) return output;

    try {
      new Headers(headers).forEach((value, key) => {
        output[key] = sensitiveHeaderNames.has(key.toLowerCase()) ? "[REDACTED]" : value;
      });
    } catch (_error) {
      return output;
    }

    return output;
  }

  function parseMaybeJson(text) {
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch (_error) {
      return text.length > 5000 ? `${text.slice(0, 5000)}...[TRUNCATED]` : text;
    }
  }

  function bodyMetadataFromText(text) {
    return { body: parseMaybeJson(text) };
  }

  function queryFromUrl(url) {
    const query = {};
    try {
      const parsed = new URL(url, location.href);
      parsed.searchParams.forEach((value, key) => {
        if (sensitiveFieldPattern.test(key)) {
          query[key] = "[REDACTED]";
        } else if (query[key]) {
          query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
        } else {
          query[key] = value;
        }
      });
    } catch (_error) {
      return query;
    }
    return query;
  }

  function resolveUrl(input) {
    const rawUrl = typeof input === "string" ? input : input?.url;
    return new URL(rawUrl, location.href).href;
  }

  function shouldSilenceTelemetryFetch(input) {
    try {
      const parsed = new URL(typeof input === "string" ? input : input?.url, location.href);
      const hostname = parsed.hostname.toLowerCase();
      const path = parsed.pathname.toLowerCase();

      return (
        (hostname === "www.google.com" && path === "/ccm/collect") ||
        (hostname === "google.com" && path === "/ccm/collect") ||
        (hostname === "analytics.google.com" && ["/collect", "/g/collect", "/mp/collect"].includes(path)) ||
        (hostname.endsWith(".google-analytics.com") && ["/collect", "/g/collect", "/mp/collect"].includes(path)) ||
        (hostname === "www.google-analytics.com" && ["/collect", "/g/collect", "/mp/collect"].includes(path)) ||
        (hostname === "stats.g.doubleclick.net" && path.includes("/collect"))
      );
    } catch (_error) {
      return false;
    }
  }

  function postApiCall(payload) {
    window.postMessage(
      {
        source: "workflow-recorder-page",
        type: "api.call",
        payload
      },
      "*"
    );
  }

  async function requestBodyText(input, init) {
    try {
      if (init?.body !== undefined) {
        if (typeof init.body === "string") return init.body;
        if (init.body instanceof URLSearchParams) return JSON.stringify(Object.fromEntries(init.body.entries()));
        if (init.body instanceof FormData) return JSON.stringify(Object.fromEntries(init.body.entries()));
        return String(init.body);
      }
      if (input instanceof Request) {
        const clone = input.clone();
        return await clone.text();
      }
    } catch (_error) {
      return "";
    }
    return "";
  }

  const originalFetch = window.fetch;
  window.fetch = new Proxy(originalFetch, {
    apply(target, thisArg, args) {
      const [input, init = {}] = args;
      if (shouldSilenceTelemetryFetch(input)) {
        return Promise.resolve(new Response(null, { status: 204, statusText: "No Content" }));
      }

      const startedAt = performance.now();
      const timestamp = nowIso();
      const id = makeId("api");
      try {
        const url = resolveUrl(input);
        const method = (init.method || input?.method || "GET").toUpperCase();
        const requestHeaders = normalizeHeaders(init.headers || input?.headers);
        const requestBodyPromise = requestBodyText(input, init).then(bodyMetadataFromText);
        const fetchPromise = Reflect.apply(target, thisArg, args);

        fetchPromise.then(
          async (response) => {
            const responseClone = response.clone();
            const [requestBody, responseText] = await Promise.all([
              requestBodyPromise,
              responseClone.text().catch(() => "")
            ]);
            const responseBody = bodyMetadataFromText(responseText);

            postApiCall({
              id,
              type: "api.call",
              timestamp,
              durationMs: Math.round(performance.now() - startedAt),
              method,
              url,
              request: {
                headers: requestHeaders,
                query: queryFromUrl(url),
                ...requestBody
              },
              response: {
                status: response.status,
                statusText: response.statusText,
                headers: normalizeHeaders(response.headers),
                ...responseBody
              }
            });
          },
          async (error) => {
            const requestBody = await requestBodyPromise;
            postApiCall({
              id,
              type: "api.call",
              timestamp,
              durationMs: Math.round(performance.now() - startedAt),
              method,
              url,
              request: {
                headers: requestHeaders,
                query: queryFromUrl(url),
                ...requestBody
              },
              response: {
                status: 0,
                statusText: error?.message || "Network error",
                headers: {}
              }
            });
          }
        );

        return fetchPromise;
      } catch (_error) {
        return Reflect.apply(target, thisArg, args);
      }
    }
  });

  const xhrMetadata = new WeakMap();
  const xhrPrototype = window.XMLHttpRequest?.prototype;
  if (xhrPrototype) {
    const originalOpen = xhrPrototype.open;
    const originalSetRequestHeader = xhrPrototype.setRequestHeader;
    const originalSend = xhrPrototype.send;

    xhrPrototype.open = function patchedOpen(nextMethod, nextUrl) {
      xhrMetadata.set(this, {
        method: String(nextMethod || "GET").toUpperCase(),
        requestUrl: String(nextUrl || ""),
        requestHeaders: {},
        requestText: "",
        timestamp: "",
        startedAt: 0,
        id: ""
      });
      return originalOpen.apply(this, arguments);
    };

    xhrPrototype.setRequestHeader = function patchedSetRequestHeader(key, value) {
      const metadata = xhrMetadata.get(this);
      if (metadata) {
        metadata.requestHeaders[key] = sensitiveHeaderNames.has(String(key).toLowerCase()) ? "[REDACTED]" : String(value);
      }
      return originalSetRequestHeader.apply(this, arguments);
    };

    xhrPrototype.send = function patchedSend(body) {
      const metadata = xhrMetadata.get(this) || {
        method: "GET",
        requestUrl: "",
        requestHeaders: {}
      };
      metadata.startedAt = performance.now();
      metadata.timestamp = nowIso();
      metadata.id = makeId("api");
      metadata.requestText = typeof body === "string" ? body : body ? String(body) : "";
      xhrMetadata.set(this, metadata);

      this.addEventListener(
        "loadend",
        () => {
          const current = xhrMetadata.get(this);
          if (!current) return;

          let url;
          try {
            url = resolveUrl(current.requestUrl);
          } catch (_error) {
            return;
          }

          let responseText = "";
          try {
            responseText = this.responseType === "" || this.responseType === "text" ? this.responseText : "";
          } catch (_error) {
            responseText = "";
          }

          const requestBody = bodyMetadataFromText(current.requestText);
          const responseBody = bodyMetadataFromText(responseText);

          postApiCall({
            id: current.id,
            type: "api.call",
            timestamp: current.timestamp,
            durationMs: Math.round(performance.now() - current.startedAt),
            method: current.method,
            url,
            request: {
              headers: current.requestHeaders,
              query: queryFromUrl(url),
              ...requestBody
            },
            response: {
              status: this.status,
              statusText: this.statusText,
              headers: {},
              ...responseBody
            }
          });
        },
        { once: true }
      );

      return originalSend.apply(this, arguments);
    };
  }
})();
