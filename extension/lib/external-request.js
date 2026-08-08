/** Pure validation and fetch logic used by the extension service-worker broker. */

export function getOriginPattern(value) {
  const url = parseHttpUrl(value);
  // Chrome match patterns do not include ports; permissions still distinguish
  // the scheme and host and cover a configured development-server port.
  return `${url.protocol}//${url.hostname}/*`;
}

export async function executeExternalRequest(request, options = {}) {
  const url = parseHttpUrl(request?.url);
  const method = String(request?.method || 'GET').toUpperCase();
  if (!['GET', 'POST'].includes(method)) throw new Error('Unsupported external request method.');

  const headers = sanitizeHeaders(request?.headers);
  const response = await (options.fetchImpl || fetch)(url.href, {
    method,
    headers,
    body: method === 'POST' ? String(request?.body || '') : undefined,
    signal: options.signal,
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { /* preserve non-JSON error text */ }
  }
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    data,
    text: text.slice(0, 4000),
  };
}

function parseHttpUrl(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { throw new Error('Invalid model server URL.'); }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only HTTP(S) model servers are supported.');
  }
  return url;
}

function sanitizeHeaders(input) {
  const headers = {};
  for (const [name, value] of Object.entries(input || {})) {
    const normalized = name.toLowerCase();
    if (normalized === 'content-type' || normalized === 'authorization') {
      headers[name] = String(value);
    }
  }
  return headers;
}
