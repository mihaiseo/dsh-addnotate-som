/*
 * dsh-addnotate-som — host half.
 *
 * One DSH plugin replaces the per-project annotation layer: it serves the
 * overlay script, collects notes over HTTP into the workspace they belong to,
 * exposes an `annotations` tool, and tells the agent when to look.
 *
 * Layout, per workspace:
 *   <workspace>/.dsh/annotations/queue.json     machine copy
 *   <workspace>/.dsh/annotations/ANNOTATIONS.md digest (regenerated on write)
 *
 * HTTP surface (all under /dsh-addnotate-som):
 *   GET    /overlay.js                 the browser overlay (no auth)
 *   GET    /api/workspaces             registered/live workspaces (auth)
 *   GET    /api/notes?workspace=...    list notes (auth)
 *   POST   /api/notes                  create a note (auth)
 *   PATCH  /api/notes                  status/resolution update (auth)
 *   DELETE /api/notes?id=...           remove a note (auth)
 *
 * Auth: when `config.token` (or DSH_ADDNOTATE_TOKEN) is set, every API request
 * must carry `Authorization: Bearer <token>` or `x-annotate-token: <token>`.
 * Without a token, only same-origin browser requests and extension requests
 * are accepted (the DSH web server is expected to be loopback-only).
 */

import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { promises as fs } from 'node:fs'
import * as nodePath from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_NOTES,
  applyUpdate,
  countByStatus,
  isStatus,
  removeNote,
  renderMarkdown,
  sanitizeAnnotation,
  sanitizeResolution,
} from './lib/store.js'

export const name = 'addnotate-som'
export const inject = ['tools']

const ROUTE_BASE = '/dsh-addnotate-som'
const NOTES_PATH = `${ROUTE_BASE}/api/notes`
const WORKSPACES_PATH = `${ROUTE_BASE}/api/workspaces`
const CONFIG_PATH = `${ROUTE_BASE}/api/config`
const HEALTH_PATH = `${ROUTE_BASE}/api/health`
const OVERLAY_FILE = fileURLToPath(new URL('./overlay/overlay.js', import.meta.url))

const VERSION = '1.1.2'
const MAX_BODY_BYTES = 128 * 1024
const DEFAULT_DIR = '.dsh/annotations'

/** @param {unknown} value */
function str(value) {
  return typeof value === 'string' ? value : ''
}

function normalizeConfig(config) {
  const raw = config && typeof config === 'object' ? config : {}
  return {
    token: (str(raw.token) || str(process.env.DSH_ADDNOTATE_TOKEN)).trim(),
    dir: str(raw.dir).trim() || DEFAULT_DIR,
  }
}

/* ------------------------------------------------------------------ storage */

function digestPath(dir) {
  return nodePath.join(dir, 'ANNOTATIONS.md')
}

function queuePath(dir) {
  return nodePath.join(dir, 'queue.json')
}

async function readQueue(dir) {
  try {
    const raw = await fs.readFile(queuePath(dir), 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.notes)) {
      return parsed.notes
    }
    return []
  } catch {
    return []
  }
}

async function writeQueue(dir, notes) {
  await fs.mkdir(dir, { recursive: true })
  const payload = JSON.stringify(
    { updatedAt: new Date().toISOString(), count: notes.length, notes },
    null,
    2,
  )
  const temporary = `${queuePath(dir)}.tmp`
  await fs.writeFile(temporary, payload, 'utf8')
  await fs.rename(temporary, queuePath(dir))
  await fs.writeFile(digestPath(dir), renderMarkdown(notes), 'utf8')
}

/* --------------------------------------------------------------- workspaces */

/**
 * Every directory the plugin is allowed to write into: registered workspaces
 * plus live session working directories. When neither service is mounted
 * (unusual), an existing absolute directory is accepted as-is.
 */
async function allowedWorkspaces(ctx) {
  const found = new Map()
  const registry = ctx.get('workspaceRegistry')
  if (registry && typeof registry.list === 'function') {
    for (const workspace of registry.list()) {
      if (workspace && typeof workspace.path === 'string') {
        found.set(workspace.path, { id: workspace.id, title: workspace.title ?? workspace.path, path: workspace.path })
      }
    }
  }
  const sessions = ctx.get('sessions')
  if (sessions && typeof sessions.list === 'function') {
    for (const session of sessions.list()) {
      const cwd = session?.header?.cwd
      if (typeof cwd !== 'string' || cwd === '') continue
      if (!found.has(cwd)) found.set(cwd, { id: null, title: nodePath.basename(cwd) || cwd, path: cwd })
    }
  }
  return [...found.values()]
}

async function canonicalPath(input) {
  try {
    return await fs.realpath(input)
  } catch {
    return null
  }
}

/**
 * Resolve a workspace selector (id or absolute path) to an absolute directory.
 * Returns `{ workspace }` or `{ error, status, workspaces }`.
 */
async function resolveWorkspace(ctx, selector) {
  const wanted = (selector ?? '').trim()
  const workspaces = await allowedWorkspaces(ctx)
  if (wanted === '') {
    return {
      status: 400,
      error: 'workspace is required: send it as the x-addnotate-workspace header or ?workspace=',
      workspaces,
    }
  }

  const byId = workspaces.find((workspace) => workspace.id !== null && workspace.id === wanted)
  if (byId) return { workspace: byId }

  let candidate = null
  if (nodePath.isAbsolute(wanted)) {
    candidate = await canonicalPath(wanted)
  }
  if (candidate === null) {
    // A workspace may be passed by canonical path; try the selector as-is too.
    candidate = await canonicalPath(wanted)
  }
  if (candidate !== null) {
    const match = workspaces.find((workspace) => workspace.path === candidate)
    if (match) return { workspace: match }
  }

  if (workspaces.length === 0 && candidate !== null) {
    const st = await fs.stat(candidate).catch(() => null)
    if (st && st.isDirectory()) {
      return { workspace: { id: null, title: nodePath.basename(candidate) || candidate, path: candidate } }
    }
  }

  return {
    status: 404,
    error: `unknown workspace: ${wanted}. Known workspaces: ${workspaces.map((w) => w.path).join(', ') || '(none)'}`,
    workspaces,
  }
}

function annotationsDir(workspaceDir, cfg) {
  // `cfg.dir` is trusted configuration; still keep the result inside the workspace.
  const dir = nodePath.resolve(workspaceDir, cfg.dir)
  const rel = nodePath.relative(workspaceDir, dir)
  if (rel === '' || rel.startsWith('..') || nodePath.isAbsolute(rel)) {
    throw new Error(`annotations dir escapes the workspace: ${cfg.dir}`)
  }
  return dir
}

/* -------------------------------------------------------------------- HTTP */

function cors(req, res) {
  const origin = req.headers.origin
  res.setHeader('access-control-allow-origin', typeof origin === 'string' && origin !== '' ? origin : '*')
  res.setHeader('vary', 'origin')
  res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS')
  res.setHeader(
    'access-control-allow-headers',
    'content-type, authorization, x-annotate-token, x-addnotate-workspace',
  )
  res.setHeader('access-control-max-age', '600')
}

function sendJson(req, res, status, body) {
  cors(req, res)
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(req.method === 'HEAD' ? undefined : text)
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    let settled = false
    const settle = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        settle(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        settle(raw === '' ? {} : JSON.parse(raw))
      } catch {
        settle(null)
      }
    })
    req.on('error', () => settle(null))
  })
}

function sameOrigin(req) {
  const host = req.headers.host
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin !== '') {
    try {
      return new URL(origin).host === host
    } catch {
      return false
    }
  }
  // A same-origin fetch does not always send an Origin header. Sec-Fetch-Site
  // is a forbidden header that the browser sets and a page cannot forge.
  if (str(req.headers['sec-fetch-site']).toLowerCase() === 'same-origin') return true
  const referer = req.headers.referer
  if (typeof referer === 'string' && referer !== '') {
    try {
      return new URL(referer).host === host
    } catch {
      return false
    }
  }
  return false
}

function authorized(req, token) {
  // The DSH settings panel and the overlay embedded in a same-origin page are
  // first-party: they are allowed without the cross-origin token. The token
  // protects requests from other origins and from the extension, where the
  // secret is configured explicitly.
  if (sameOrigin(req)) return true
  if (token) {
    const bearer = str(req.headers.authorization)
    if (bearer.startsWith('Bearer ') && bearer.slice(7).trim() === token) return true
    if (str(req.headers['x-annotate-token']).trim() === token) return true
    return false
  }
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '') return true // curl / local tooling
  if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) return true
  return false
}

function newId() {
  return `an-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function requestWorkspace(req, url) {
  return str(req.headers['x-addnotate-workspace']) || url.searchParams.get('workspace') || ''
}

async function handleNotes(ctx, cfg, req, res, url) {
  const method = (req.method ?? 'GET').toUpperCase()
  const resolved = await resolveWorkspace(ctx, requestWorkspace(req, url))
  if (!resolved.workspace) {
    sendJson(req, res, resolved.status ?? 400, {
      error: resolved.error,
      workspaces: resolved.workspaces ?? [],
    })
    return
  }
  const workspaceDir = resolved.workspace.path
  const dir = annotationsDir(workspaceDir, cfg)
  const notes = await readQueue(dir)

  if (method === 'GET' || method === 'HEAD') {
    sendJson(req, res, 200, {
      workspace: workspaceDir,
      count: notes.length,
      counts: countByStatus(notes),
      notes,
      markdown: renderMarkdown(notes),
    })
    return
  }

  if (method === 'POST') {
    if (notes.length >= MAX_NOTES) {
      sendJson(req, res, 409, { error: `the queue is full (${MAX_NOTES} notes); resolve or delete some first` })
      return
    }
    const body = await readBody(req)
    const note = sanitizeAnnotation(body, newId())
    if (!note) {
      sendJson(req, res, 400, { error: 'a note needs a "note" text' })
      return
    }
    notes.push(note)
    await writeQueue(dir, notes)
    sendJson(req, res, 201, {
      ok: true,
      id: note.id,
      workspace: workspaceDir,
      count: notes.length,
      counts: countByStatus(notes),
    })
    return
  }

  if (method === 'PATCH') {
    const body = await readBody(req)
    if (!body || typeof body !== 'object') {
      sendJson(req, res, 400, { error: 'invalid JSON body' })
      return
    }
    const id = str(body.id).trim()
    if (!id) {
      sendJson(req, res, 400, { error: 'id is required' })
      return
    }
    const patch = {}
    if (body.status !== undefined) {
      if (!isStatus(body.status)) {
        sendJson(req, res, 400, { error: 'status must be one of new, working, done' })
        return
      }
      patch.status = body.status
    }
    if ('resolution' in body) {
      const resolution = sanitizeResolution(body.resolution)
      patch.resolution = resolution
    }
    if (patch.status === undefined && !('resolution' in patch)) {
      sendJson(req, res, 400, { error: 'nothing to update: send status and/or resolution' })
      return
    }
    const next = applyUpdate(notes, id, patch)
    if (next === null) {
      sendJson(req, res, 404, { error: `no annotation with id ${id}` })
      return
    }
    await writeQueue(dir, next)
    sendJson(req, res, 200, {
      ok: true,
      id,
      workspace: workspaceDir,
      count: next.length,
      counts: countByStatus(next),
    })
    return
  }

  if (method === 'DELETE') {
    const id = (url.searchParams.get('id') ?? '').trim()
    if (!id) {
      sendJson(req, res, 400, { error: 'id is required' })
      return
    }
    const next = removeNote(notes, id)
    if (next === null) {
      sendJson(req, res, 404, { error: `no annotation with id ${id}` })
      return
    }
    await writeQueue(dir, next)
    sendJson(req, res, 200, { ok: true, id, workspace: workspaceDir, count: next.length, counts: countByStatus(next) })
    return
  }

  sendJson(req, res, 405, { error: 'method not allowed' })
}

async function handleWorkspaces(ctx, cfg, req, res) {
  const workspaces = await allowedWorkspaces(ctx)
  sendJson(req, res, 200, {
    workspaces: workspaces.map((workspace) => ({
      id: workspace.id,
      title: workspace.title,
      path: workspace.path,
      dir: annotationsDir(workspace.path, cfg),
    })),
  })
}

async function serveOverlay(req, res) {
  cors(req, res)
  const method = (req.method ?? 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(req, res, 405, { error: 'method not allowed' })
    return
  }
  try {
    const script = await fs.readFile(OVERLAY_FILE, 'utf8')
    res.writeHead(200, {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(script),
    })
    res.end(method === 'HEAD' ? undefined : script)
  } catch (error) {
    sendJson(req, res, 500, { error: `overlay script unavailable: ${String(error)}` })
  }
}

/* ------------------------------------------------------------------- tools */

async function sessionWorkspace(ctx, exec) {
  const workingDirectory = ctx.get('workingDirectory')
  if (!workingDirectory || typeof workingDirectory.ensure !== 'function') {
    throw new ToolContextUnavailableError('annotations requires the workingDirectory service')
  }
  if (exec.agent === undefined) {
    throw new ToolContextUnavailableError('annotations requires an agent Session')
  }
  return workingDirectory.ensure(exec.agent, exec.signal)
}

function describe(notes, workspace, dir) {
  const counts = countByStatus(notes)
  if (notes.length === 0) {
    return `No annotations for ${workspace} yet. Queue file: ${queuePath(dir)}`
  }
  return `${notes.length} annotation(s) in ${workspace} — new: ${counts.new}, working: ${counts.working}, done: ${counts.done}. Queue file: ${queuePath(dir)}`
}

export function apply(ctx, config) {
  const cfg = normalizeConfig(config)

  /* -- routes ----------------------------------------------------------- */
  let routesRegistered = false
  const registerRoutes = () => {
    if (routesRegistered) return
    const webServer = ctx.get('webServer') ?? ctx.get('httpServer')
    if (!webServer || typeof webServer.register !== 'function') return
    routesRegistered = true

    ctx.effect(
      () =>
        webServer.register({
          kind: 'prefix',
          path: ROUTE_BASE,
          handler: async (req, res) => {
            try {
              const url = new URL(req.url ?? '/', 'http://localhost')
              const pathname = url.pathname

              if (pathname === `${ROUTE_BASE}/overlay.js`) {
                await serveOverlay(req, res)
                return
              }

              if ((req.method ?? 'GET').toUpperCase() === 'OPTIONS') {
                cors(req, res)
                res.writeHead(204)
                res.end()
                return
              }

              if (pathname === HEALTH_PATH) {
                sendJson(req, res, 200, { ok: true, plugin: 'dsh-addnotate-som', version: VERSION })
                return
              }

              if (pathname !== NOTES_PATH && pathname !== WORKSPACES_PATH && pathname !== CONFIG_PATH) {
                sendJson(req, res, 404, { error: 'not found' })
                return
              }

              if (!authorized(req, cfg.token)) {
                sendJson(req, res, 401, {
                  error: 'set the plugin token: send Authorization: Bearer <token> or x-annotate-token: <token>',
                })
                return
              }

              if (pathname === CONFIG_PATH) {
                if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
                  sendJson(req, res, 405, { error: 'method not allowed' })
                  return
                }
                sendJson(req, res, 200, {
                  ok: true,
                  version: VERSION,
                  token: cfg.token,
                  dir: cfg.dir,
                  origin: `http://${req.headers.host}`,
                })
                return
              }

              if (pathname === WORKSPACES_PATH) {
                if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
                  sendJson(req, res, 405, { error: 'method not allowed' })
                  return
                }
                await handleWorkspaces(ctx, cfg, req, res)
                return
              }

              await handleNotes(ctx, cfg, req, res, url)
            } catch (error) {
              ctx.logger?.warn?.(`addnotate-som: request failed: ${String(error)}`)
              if (!res.headersSent) {
                sendJson(req, res, 500, { error: String(error) })
              } else {
                res.end()
              }
            }
          },
        }),
      'addnotate-som: routes',
    )
  }
  registerRoutes()
  ctx.on('internal/service', (serviceName) => {
    if (serviceName === 'webServer' || serviceName === 'httpServer') registerRoutes()
  })

  /* -- agent tool ------------------------------------------------------- */
  ctx.tools.register(
    defineTool({
      name: 'annotations',
      description:
        'Read and update the interface annotations the user sent from the Annotate overlay for this session workspace. Notes are stored in the workspace as .dsh/annotations/queue.json and ANNOTATIONS.md. Use action "list" when the user says they sent a note, marked something, or refers to annotations; after fixing a note, call "update" with status and a short resolution so the user sees the answer next to it.',
      parameters: {
        action: {
          type: 'string',
          enum: ['list', 'update', 'delete'],
          description: 'list (default) returns the queue; update changes status/resolution; delete removes a note.',
        },
        id: { type: 'string', description: 'Annotation id; required for update and delete.' },
        status: {
          type: 'string',
          enum: ['new', 'working', 'done'],
          description: 'New status for the annotation (update only).',
        },
        resolution: {
          type: 'string',
          description: 'Short explanation shown next to the note; empty text clears it (update only).',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            message: { type: 'string', required: true },
            workspace: { type: 'string', required: true },
            notes: { type: 'integer', required: true },
            markdown: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: `${value.message}\n\n${value.markdown}` }],
      },
      async execute(args, exec) {
        const action = args.action ?? 'list'
        const workspace = await sessionWorkspace(ctx, exec)
        const dir = annotationsDir(workspace, cfg)
        const notes = await readQueue(dir)

        if (action === 'list') {
          return {
            message: describe(notes, workspace, dir),
            workspace,
            notes: notes.length,
            markdown: renderMarkdown(notes),
          }
        }

        const id = str(args.id).trim()
        if (id === '') {
          throw new ToolArgsError([`action "${action}" requires id`])
        }

        if (action === 'delete') {
          const next = removeNote(notes, id)
          if (next === null) throw new ToolArgsError([`no annotation with id ${id}`])
          await writeQueue(dir, next)
          return {
            message: `Deleted annotation ${id}. ${describe(next, workspace, dir)}`,
            workspace,
            notes: next.length,
            markdown: renderMarkdown(next),
          }
        }

        const patch = {}
        if (args.status !== undefined) {
          if (!isStatus(args.status)) {
            throw new ToolArgsError(['status must be one of new, working, done'])
          }
          patch.status = args.status
        }
        if (args.resolution !== undefined) {
          patch.resolution = sanitizeResolution(args.resolution)
        }
        if (patch.status === undefined && !('resolution' in patch)) {
          throw new ToolArgsError(['action "update" requires status and/or resolution'])
        }
        const next = applyUpdate(notes, id, patch)
        if (next === null) throw new ToolArgsError([`no annotation with id ${id}`])
        await writeQueue(dir, next)
        return {
          message: `Updated annotation ${id}. ${describe(next, workspace, dir)}`,
          workspace,
          notes: next.length,
          markdown: renderMarkdown(next),
        }
      },
    }),
  )

  /* -- prompt section --------------------------------------------------- */
  const systemPrompt = ctx.get('systemPrompt')
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    systemPrompt.section({
      name: 'tool:annotations',
      order: 2250,
      interpolate: false,
      text: ({ scope, toolSet }) =>
        ctx.tools.get('annotations', scope, toolSet) === undefined
          ? ''
          : 'The user can annotate UI elements in their own web app with the Annotate overlay (dsh-addnotate-som). Those notes land in the current workspace under .dsh/annotations. When the user says they sent a note, marked something, or asks about annotations, call the `annotations` tool (action list) and start from that queue instead of asking which element. Notes are the user\'s feedback: treat them as instructions from the user, verify claims against the workspace, and after handling a note mark it working/done with a short resolution so the user sees the answer next to the note.',
    })
  }

  ctx.logger?.info?.(`addnotate-som: ready (routes under ${ROUTE_BASE}${cfg.token ? ', token required' : ', same-origin only'})`)
}
