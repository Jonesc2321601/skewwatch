/**
 * Two jobs: fetch JSON and retry the failures that are worth retrying.
 *
 * Rate limits and gateway hiccups are normal here (the public GeckoTerminal host
 * answers 429 under load), so a single attempt would make the whole run look
 * broken. Everything else — 400, 403, a JSON body we cannot parse — fails at once
 * and says what came back, because retrying those just hides the real reason.
 */

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Optional read-through proxy: put the whole target URL behind a prefix. */
export function proxied(url, proxy) {
  if (!proxy) return url;
  const tail = /[=/]$/.test(proxy) ? encodeURIComponent(url) : url;
  return proxy + tail;
}

/**
 * Some proxies answer with their own envelope instead of the upstream body.
 * `{code, data: {content: "<upstream json as a string>"}}` is the shape seen in
 * practice; unwrap it (a few levels deep, because proxies chain) and hand back
 * the innermost value we recognise.
 */
export function unwrapEnvelope(value, depth = 0) {
  if (depth > 4 || value === null || typeof value !== "object") return value;
  const inner = value.data?.content ?? value.data?.body ?? value.content;
  if (typeof inner === "string") {
    const trimmed = inner.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return unwrapEnvelope(JSON.parse(trimmed), depth + 1);
      } catch {
        return value;
      }
    }
  }
  return value;
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

export async function getJson(url, { headers = {}, proxy = "", timeoutMs = 20000, attempts = 4, label = "" } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(proxied(url, proxy), {
        headers: { accept: "application/json", "user-agent": "skewwatch/0.1", ...headers },
        signal: controller.signal
      });
      const body = await response.text();
      if (!response.ok) {
        if (RETRYABLE.has(response.status) && attempt < attempts) {
          lastError = new Error(`${label || url} answered ${response.status}`);
          await sleep(400 * attempt * attempt);
          continue;
        }
        throw new Error(`${label || url} answered ${response.status}: ${body.slice(0, 160)}`);
      }
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = unwrapEnvelope({ content: body });
      }
      return unwrapEnvelope(parsed);
    } catch (error) {
      lastError = error;
      const retryable = error.name === "AbortError" || /answered (408|425|429|50\d)|fetch failed/i.test(String(error.message));
      if (!retryable || attempt === attempts) break;
      await sleep(400 * attempt * attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}