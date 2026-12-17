/*
 * Service worker for the DSH Addnotate extension.
 *
 * The content script cannot reach the DSH server directly (CORS, and the token
 * should not live in the page world), so requests arrive here as messages and
 * are sent with the extension's host permissions.
 */

const API_PREFIX = '/dsh-addnotate-som'

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined

  if (message.type === 'addnotate:api') {
    handleApi(message.request).then(
      (result) => sendResponse(result),
      (error) => sendResponse({ ok: false, status: 0, body: { error: String(error?.message || error) } }),
    )
    return true
  }

  if (message.type === 'addnotate:workspaces') {
    handleWorkspaces(message).then(
      (result) => sendResponse(result),
      (error) => sendResponse({ ok: false, workspaces: [], error: String(error?.message || error) }),
    )
    return true
  }

  return undefined
})

async function handleApi(request) {
  const headers = { ...(request.headers || {}) }
  if (!headers['content-type']) headers['content-type'] = 'application/json'
  const response = await fetch(request.url, {
    method: request.method || 'GET',
    headers,
    body:
      request.body === undefined || request.body === null
        ? undefined
        : JSON.stringify(request.body),
    cache: 'no-store',
  })
  const text = await response.text()
  let body = {}
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = { error: text.slice(0, 300) }
  }
  return { ok: response.ok, status: response.status, body }
}

async function handleWorkspaces(message) {
  const base = String(message.base || '').replace(/\/+$/, '')
  if (!base) return { ok: false, workspaces: [], error: 'set the DSH server URL first' }
  const token = String(message.token || '')
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  const response = await fetch(`${base}${API_PREFIX}/api/workspaces`, { headers, cache: 'no-store' })
  const text = await response.text()
  let body = {}
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = {}
  }
  return {
    ok: response.ok,
    status: response.status,
    workspaces: Array.isArray(body.workspaces) ? body.workspaces : [],
    error: response.ok ? undefined : body.error || `HTTP ${response.status}`,
  }
}
