/*
 * dsh-addnotate-som — Client half.
 *
 * Adds the "Annotations" page to Settings. The page is a management surface:
 * it lists workspaces reported by the Host, shows the notes for the selected
 * workspace, and lets the user change status, write a resolution or delete a
 * note. It also carries the install guide for the DSH plugin and the browser
 * extension, including the current DSH address and the shared token.
 *
 * The Host routes live under /dsh-addnotate-som and follow the same origin as
 * this page, so the panel calls them with a plain relative fetch.
 */

window.__ModuleLoader__.load({
  id: 'dsh-addnotate-som',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect

    const NS = 'dsh-addnotate-som'
    const API = '/dsh-addnotate-som'
    const NS_EN = {
      nav: 'Annotations',
      title: 'Annotations',
      subtitle: 'Notes sent from the browser overlay, grouped by workspace.',
      workspace: 'Workspace',
      noWorkspaces: 'No workspaces are registered yet. Open a session in the workspace you want to annotate.',
      refresh: 'Refresh',
      loading: 'Loading…',
      empty: 'No annotations for this workspace yet.',
      allDone: 'All annotations are resolved. Open a page and annotate something, or switch workspace.',
      new: 'New',
      working: 'Working',
      done: 'Done',
      resolution: 'Resolution',
      resolutionPlaceholder: 'What was changed? (shown next to the note)',
      save: 'Save',
      saved: 'Saved.',
      delete: 'Delete',
      confirmDelete: 'Delete this annotation?',
      selector: 'Selector',
      route: 'Route',
      status: 'Status',
      count: '{count} annotation(s) — new: {new}, working: {working}, done: {done}',
      guide: 'Install guide',
      guideIntro: 'Everything below is scoped to this DSH instance and this workspace.',
      dshAddress: 'DSH address',
      dshAddressHint: 'Use this value as the server address in the browser extension.',
      reachability: 'If DSH runs on another machine, replace 127.0.0.1 with an address that machine can reach (tunnel, reverse proxy or LAN).',
      token: 'Token',
      tokenHint: 'Leave empty if the plugin has no token configured.',
      tokenNone: 'No token configured',
      copy: 'Copy',
      copied: 'Copied.',
      installPlugin: '1. Install the plugin',
      installPluginHint:
        'From a shell, install the bundle into a DSH profile. Replace the profile name if you do not use "web".',
      installExtension: '2. Install the browser extension',
      installExtensionHint:
        'Download the zip, unzip it, open chrome://extensions, enable Developer mode and choose "Load unpacked".',
      downloadExtension: 'Download extension zip',
      configureExtension: '3. Connect the extension',
      configureExtensionHint:
        'Open the extension popup. Set the DSH address and token above, press Load, choose this workspace, then Save. Reload the page you want to annotate; the ✎ button appears in the corner.',
      embed: '4. Or embed the overlay directly',
      embedHint: 'Put this tag in the page when you cannot install the extension. The token is only needed when the page is on another origin.',
      github: 'GitHub repository',
      githubHint: 'Docs, releases and the extension zip.',
      openGithub: 'Open on GitHub',
      disconnected: 'Could not reach the collector.',
      retry: 'Retry',
    }

    const CSS = `
.dsha-panel { display: flex; flex-direction: column; gap: 18px; padding: 4px 0 32px; color: var(--dsw-alias-label-primary); }
.dsha-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.dsha-title { margin: 0; font-size: 18px; font-weight: 600; line-height: 1.35; }
.dsha-subtitle { margin: 4px 0 0; font-size: 13px; color: var(--dsw-alias-label-tertiary); }
.dsha-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dsha-card { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); border-radius: 10px; padding: 12px; }
.dsha-muted { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.dsha-btn { appearance: none; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); border-radius: 7px; padding: 5px 10px; font: inherit; font-size: 12px; line-height: 1.4; cursor: pointer; }
.dsha-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dsha-btn:disabled { opacity: .5; cursor: default; }
.dsha-btn-primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.dsha-btn-primary:hover { background: var(--dsw-alias-button-primary-hover); }
.dsha-btn-danger { color: var(--dsw-alias-state-error-primary); }
.dsha-select, .dsha-input, .dsha-textarea { box-sizing: border-box; width: 100%; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-radius: 7px; padding: 7px 9px; font: inherit; font-size: 13px; }
.dsha-select { width: auto; max-width: 100%; }
.dsha-input:focus, .dsha-textarea:focus, .dsha-select:focus { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dsha-textarea { min-height: 60px; resize: vertical; }
.dsha-note { display: flex; flex-direction: column; gap: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); border-radius: 9px; padding: 11px; }
.dsha-note-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.dsha-pill { display: inline-flex; align-items: center; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); padding: 2px 8px; font-size: 11px; line-height: 1.4; }
.dsha-pill-new { color: var(--dsw-alias-state-warn-primary); }
.dsha-pill-working { color: var(--dsw-alias-brand-primary); }
.dsha-pill-done { color: var(--dsw-alias-state-success-primary); }
.dsha-note-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.dsha-code { margin: 0; padding: 9px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background: var(--dsw-alias-bg-layer-2); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.dsha-link { color: var(--dsw-alias-link); text-decoration: none; }
.dsha-link:hover { text-decoration: underline; }
.dsha-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.dsha-guide { display: flex; flex-direction: column; gap: 10px; }
.dsha-guide h3 { margin: 4px 0 0; font-size: 13px; font-weight: 600; }
.dsha-guide p { margin: 0; font-size: 12px; color: var(--dsw-alias-label-secondary); line-height: 1.55; }
.dsha-kv { display: grid; grid-template-columns: 110px minmax(0, 1fr); gap: 6px 10px; align-items: center; font-size: 12px; }
.dsha-kv code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
`

    async function request(path, options) {
      const response = await fetch(path, {
        cache: 'no-store',
        ...options,
        headers: { 'content-type': 'application/json', ...(options && options.headers) },
      })
      const text = await response.text()
      let body = {}
      try {
        body = text ? JSON.parse(text) : {}
      } catch {
        body = { error: text.slice(0, 300) }
      }
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`)
      return body
    }

    function statusLabel(status, t) {
      return t(status === 'working' ? 'working' : status === 'done' ? 'done' : 'new')
    }

    function Panel(props) {
      const t = props.t
      const [workspaces, setWorkspaces] = useState([])
      const [workspace, setWorkspace] = useState('')
      const [config, setConfig] = useState({ version: '', token: '' })
      const [notes, setNotes] = useState([])
      const [counts, setCounts] = useState({ new: 0, working: 0, done: 0 })
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(true)
      const [tick, setTick] = useState(0)
      const [busy, setBusy] = useState('')
      const [drafts, setDrafts] = useState({})
      const [copied, setCopied] = useState('')

      useEffect(() => {
        let alive = true
        void (async () => {
          try {
            const [ws, cfg] = await Promise.all([request(`${API}/api/workspaces`), request(`${API}/api/config`)])
            if (!alive) return
            setWorkspaces(Array.isArray(ws.workspaces) ? ws.workspaces : [])
            setConfig({ version: cfg.version || '', token: cfg.token || '' })
            setWorkspace((current) => current || (ws.workspaces && ws.workspaces[0] && ws.workspaces[0].path) || '')
          } catch (failure) {
            if (alive) setError(failure.message)
          } finally {
            if (alive) setLoading(false)
          }
        })()
        return () => {
          alive = false
        }
      }, [])

      useEffect(() => {
        if (!workspace) return undefined
        let alive = true
        const load = async () => {
          try {
            const body = await request(`${API}/api/notes?workspace=${encodeURIComponent(workspace)}`)
            if (!alive) return
            setNotes(Array.isArray(body.notes) ? body.notes : [])
            setCounts(body.counts || { new: 0, working: 0, done: 0 })
            setError('')
          } catch (failure) {
            if (alive) setError(failure.message)
          } finally {
            if (alive) setLoading(false)
          }
        }
        void load()
        const timer = setInterval(load, 5000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [workspace, tick])

      async function mutate(note, patch, done) {
        setBusy(note.id)
        try {
          await request(`${API}/api/notes?workspace=${encodeURIComponent(workspace)}`, {
            method: 'PATCH',
            body: JSON.stringify({ id: note.id, ...patch }),
          })
          if (done) setError('')
          setTick((value) => value + 1)
        } catch (failure) {
          setError(failure.message)
        } finally {
          setBusy('')
        }
      }

      async function remove(note) {
        if (!window.confirm(t('confirmDelete'))) return
        setBusy(note.id)
        try {
          await request(`${API}/api/notes?workspace=${encodeURIComponent(workspace)}&id=${encodeURIComponent(note.id)}`, {
            method: 'DELETE',
          })
          setTick((value) => value + 1)
        } catch (failure) {
          setError(failure.message)
        } finally {
          setBusy('')
        }
      }

      function copy(text, key) {
        if (!navigator.clipboard || !navigator.clipboard.writeText) return
        navigator.clipboard.writeText(text).then(
          () => {
            setCopied(key)
            window.setTimeout(() => setCopied(''), 1800)
          },
          () => setCopied(''),
        )
      }

      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const installCommand = `dsh plugin --profile <profile> add github:mihaiseo/dsh-addnotate-som#v${config.version || '1.1.1'}`
      const zipUrl = `https://github.com/mihaiseo/dsh-addnotate-som/releases/download/v${config.version || '1.1.1'}/dsh-addnotate-som-chrome-${config.version || '1.1.1'}.zip`
      const embed = `<script src="${origin}/dsh-addnotate-som/overlay.js"\n        data-workspace="${workspace || '/path/to/workspace'}"\n        data-token="${config.token || '<token>'}" defer></script>`

      return h(
        'div',
        { className: 'dsha-panel' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'dsha-head' },
          h(
            'div',
            null,
            h('h2', { className: 'dsha-title' }, t('title')),
            h('p', { className: 'dsha-subtitle' }, t('subtitle')),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsha-btn',
              onClick: () => setTick((value) => value + 1),
              disabled: !workspace,
            },
            t('refresh'),
          ),
        ),
        error ? h('div', { className: 'dsha-error', role: 'alert' }, `${t('disconnected')} ${error}`) : null,
        h(
          'div',
          { className: 'dsha-card' },
          h(
            'div',
            { className: 'dsha-row', style: { justifyContent: 'space-between' } },
            h(
              'label',
              { className: 'dsha-row', style: { gap: '6px' } },
              h('span', { className: 'dsha-muted' }, t('workspace')),
              h(
                'select',
                {
                  className: 'dsha-select',
                  value: workspace,
                  onChange: (event) => setWorkspace(event.target.value),
                  disabled: workspaces.length === 0,
                },
                workspaces.map((entry) =>
                  h('option', { key: entry.path, value: entry.path }, entry.path),
                ),
              ),
            ),
            h(
              'span',
              { className: 'dsha-muted' },
              t('count', { count: notes.length, new: counts.new || 0, working: counts.working || 0, done: counts.done || 0 }),
            ),
          ),
          workspaces.length === 0 && !loading
            ? h('p', { className: 'dsha-muted', style: { margin: '10px 0 0' } }, t('noWorkspaces'))
            : null,
          loading ? h('p', { className: 'dsha-muted', style: { margin: '10px 0 0' } }, t('loading')) : null,
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '9px' } },
          notes.length === 0 && !loading && workspace
            ? h('div', { className: 'dsha-card dsha-muted' }, t('empty'))
            : null,
          notes
            .slice()
            .reverse()
            .map((note) => {
              const draft = drafts[note.id] !== undefined ? drafts[note.id] : note.resolution || ''
              return h(
                'div',
                { key: note.id, className: 'dsha-note' },
                h(
                  'div',
                  { className: 'dsha-note-head' },
                  h('span', { className: `dsha-pill dsha-pill-${note.status || 'new'}` }, statusLabel(note.status, t)),
                  h('span', null, note.id),
                  note.tag ? h('span', null, `· ${note.tag}`) : null,
                  note.route ? h('span', null, `· ${note.route}`) : null,
                ),
                h('div', { className: 'dsha-note-text' }, note.note),
                note.target && note.target.selector
                  ? h('div', { className: 'dsha-muted' }, `${t('selector')}: `, h('code', null, note.target.selector))
                  : null,
                h(
                  'div',
                  { className: 'dsha-row' },
                  ['new', 'working', 'done'].map((status) =>
                    h(
                      'button',
                      {
                        key: status,
                        type: 'button',
                        className: 'dsha-btn',
                        disabled: busy === note.id || note.status === status,
                        onClick: () => mutate(note, { status }),
                      },
                      statusLabel(status, t),
                    ),
                  ),
                  h('span', { style: { flex: 1 } }),
                  h(
                    'button',
                    { type: 'button', className: 'dsha-btn dsha-btn-danger', disabled: busy === note.id, onClick: () => remove(note) },
                    t('delete'),
                  ),
                ),
                h(
                  'div',
                  { className: 'dsha-row', style: { alignItems: 'stretch' } },
                  h(
                    'div',
                    { style: { flex: 1, minWidth: '220px' } },
                    h('textarea', {
                      className: 'dsha-textarea',
                      placeholder: t('resolutionPlaceholder'),
                      value: draft,
                      onChange: (event) => setDrafts({ ...drafts, [note.id]: event.target.value }),
                    }),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsha-btn',
                      disabled: busy === note.id,
                      onClick: () => mutate(note, { resolution: draft }),
                    },
                    t('save'),
                  ),
                ),
              )
            }),
        ),
        h(
          'div',
          { className: 'dsha-card dsha-guide' },
          h('h2', { className: 'dsha-title' }, t('guide')),
          h('p', null, t('guideIntro')),
          h(
            'div',
            { className: 'dsha-kv' },
            h('span', { className: 'dsha-muted' }, t('dshAddress')),
            h(
              'div',
              { className: 'dsha-row' },
              h('code', null, origin),
              h('button', { type: 'button', className: 'dsha-btn', onClick: () => copy(origin, 'address') }, copied === 'address' ? t('copied') : t('copy')),
            ),
            h('span', { className: 'dsha-muted' }, t('token')),
            h(
              'div',
              { className: 'dsha-row' },
              h('code', null, config.token || t('tokenNone')),
              config.token
                ? h('button', { type: 'button', className: 'dsha-btn', onClick: () => copy(config.token, 'token') }, copied === 'token' ? t('copied') : t('copy'))
                : null,
            ),
          ),
          h('p', { className: 'dsha-muted' }, t('dshAddressHint')),
          h('p', { className: 'dsha-muted' }, t('reachability')),
          h('p', { className: 'dsha-muted' }, t('tokenHint')),
          h('h3', null, t('installPlugin')),
          h('p', null, t('installPluginHint')),
          h(
            'div',
            { className: 'dsha-row' },
            h('pre', { className: 'dsha-code', style: { flex: 1, minWidth: '240px' } }, installCommand),
            h('button', { type: 'button', className: 'dsha-btn', onClick: () => copy(installCommand, 'install') }, copied === 'install' ? t('copied') : t('copy')),
          ),
          h('h3', null, t('installExtension')),
          h('p', null, t('installExtensionHint')),
          h(
            'div',
            { className: 'dsha-row' },
            h('a', { className: 'dsha-link', href: zipUrl, target: '_blank', rel: 'noreferrer', download: '' }, t('downloadExtension')),
            h('a', { className: 'dsha-link', href: 'https://github.com/mihaiseo/dsh-addnotate-som/releases/latest', target: '_blank', rel: 'noreferrer' }, t('openGithub')),
          ),
          h('h3', null, t('configureExtension')),
          h('p', null, t('configureExtensionHint')),
          h('h3', null, t('embed')),
          h('p', null, t('embedHint')),
          h(
            'div',
            { className: 'dsha-row' },
            h('pre', { className: 'dsha-code', style: { flex: 1, minWidth: '240px' } }, embed),
            h('button', { type: 'button', className: 'dsha-btn', onClick: () => copy(embed, 'embed') }, copied === 'embed' ? t('copied') : t('copy')),
          ),
          h('p', { className: 'dsha-muted' }, t('githubHint')),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        let t = (key, params) => {
          const template = NS_EN[key] || key
          if (!params) return template
          return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
        }
        if (ctx.locale) {
          ctx.effect(() => ctx.locale.register(NS, 'en', NS_EN), 'addnotate-som: locale')
          t = ctx.locale.bind(NS)
        }
        const Bound = (props) => h(Panel, { ...props, t })
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'addnotate-som',
              order: 80,
              label: () => t('nav'),
            },
            Bound,
          ),
        )
      },
    }
  },
})
