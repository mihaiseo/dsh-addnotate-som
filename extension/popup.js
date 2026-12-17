/* Popup: server URL, token, workspace and the on/off switch. */

const $ = (id) => document.getElementById(id)
const baseInput = $('base')
const tokenInput = $('token')
const workspaceSelect = $('workspace')
const enabledInput = $('enabled')
const statusLine = $('status')

function setStatus(text, kind) {
  statusLine.textContent = text
  statusLine.className = kind || ''
}

async function loadConfig() {
  const config = await chrome.storage.sync.get({
    base: '',
    token: '',
    workspace: '',
    enabled: true,
  })
  baseInput.value = config.base
  tokenInput.value = config.token
  enabledInput.checked = config.enabled
  return config
}

async function loadWorkspaces(preselect, quiet = false) {
  const base = baseInput.value.trim().replace(/\/+$/, '')
  if (!base) {
    if (!quiet) setStatus('Enter the DSH server URL first.', 'error')
    return
  }
  setStatus('Loading workspaces…')
  workspaceSelect.disabled = true
  try {
    const result = await chrome.runtime.sendMessage({
      type: 'addnotate:workspaces',
      base,
      token: tokenInput.value,
    })
    if (!result || !result.ok) {
      throw new Error((result && result.error) || 'failed to load workspaces')
    }
    workspaceSelect.textContent = ''
    const placeholder = document.createElement('option')
    placeholder.value = ''
    placeholder.textContent = '— choose a workspace —'
    workspaceSelect.appendChild(placeholder)
    for (const workspace of result.workspaces) {
      const option = document.createElement('option')
      option.value = workspace.path
      option.textContent = workspace.path
      option.title = workspace.title || workspace.path
      workspaceSelect.appendChild(option)
    }
    if (preselect) {
      const exists = [...workspaceSelect.options].some((option) => option.value === preselect)
      if (exists) workspaceSelect.value = preselect
    }
    if (result.workspaces.length === 0) {
      setStatus('No workspaces reported by the server.', 'error')
    } else {
      setStatus(`${result.workspaces.length} workspace(s) loaded.`)
    }
  } catch (error) {
    setStatus(`Could not load workspaces: ${error.message}`, 'error')
  } finally {
    workspaceSelect.disabled = false
  }
}

async function save() {
  const base = baseInput.value.trim().replace(/\/+$/, '')
  if (!/^https?:\/\/\S+$/.test(base)) {
    setStatus('Enter a valid server URL (http:// or https://).', 'error')
    return
  }
  if (!workspaceSelect.value) {
    await chrome.storage.sync.set({
      base,
      token: tokenInput.value,
      workspace: '',
      enabled: enabledInput.checked,
    })
    setStatus('Address saved. Choose a workspace to enable the annotate button.', 'ok')
    return
  }
  await chrome.storage.sync.set({
    base,
    token: tokenInput.value,
    workspace: workspaceSelect.value,
    enabled: enabledInput.checked,
  })
  setStatus('Saved. Reload the page to see the ✎ button.', 'ok')
}

$('refresh').addEventListener('click', () => loadWorkspaces(workspaceSelect.value))
$('save').addEventListener('click', save)

void (async () => {
  const config = await loadConfig()
  await loadWorkspaces(config.workspace, true)
})()
