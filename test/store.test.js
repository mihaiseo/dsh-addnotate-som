import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  ANNOTATION_TAGS,
  MAX_NOTE_TEXT,
  applyStatus,
  applyUpdate,
  countByStatus,
  removeNote,
  renderMarkdown,
  sanitizeAnnotation,
  sanitizeResolution,
} from '../lib/store.js'

const at = new Date('2026-01-01T00:00:00.000Z')

test('sanitizeAnnotation rejects a payload without a note', () => {
  assert.equal(sanitizeAnnotation({ tag: 'bug' }, 'a', at), null)
  assert.equal(sanitizeAnnotation({ note: '   ' }, 'a', at), null)
  assert.equal(sanitizeAnnotation(null, 'a', at), null)
})

test('sanitizeAnnotation keeps the useful fields and defaults the rest', () => {
  const note = sanitizeAnnotation({ note: 'Butonul e prea mic', tag: 'design', route: '/start' }, 'a', at)
  assert.equal(note.id, 'a')
  assert.equal(note.status, 'new')
  assert.equal(note.tag, 'design')
  assert.equal(note.route, '/start')
  assert.equal(note.url, '')
  assert.equal(note.target, null)
  assert.deepEqual(note.regionTargets, [])
  assert.equal(note.createdAt, at.toISOString())
})

test('tag falls back to other and note text is clamped and flattened', () => {
  const long = 'x'.repeat(MAX_NOTE_TEXT + 100)
  const note = sanitizeAnnotation({ note: `line1\n\nline2 \u0000${long}`, tag: 'not-a-tag' }, 'a', at)
  assert.equal(note.tag, 'other')
  assert.ok(note.note.startsWith('line1 ⏎ line2 x'))
  assert.ok(note.note.endsWith('x'))
  assert.equal(note.note.length, MAX_NOTE_TEXT)
  assert.ok(ANNOTATION_TAGS.includes(note.tag))
})

test('target keeps only whitelisted attributes and bounded styles', () => {
  const note = sanitizeAnnotation(
    {
      note: 'x',
      target: {
        selector: '#go',
        tag: 'button',
        attrs: { disabled: 'true', class: 'a b c', style: 'color:red', onclick: 'alert(1)' },
        styles: { width: '100px', height: '40px' },
        components: ['Start', 'Start', 'StartButton'],
      },
    },
    'a',
    at,
  )
  assert.equal(note.target.selector, '#go')
  assert.deepEqual(note.target.attrs, { disabled: 'true' })
  assert.deepEqual(note.target.styles, { width: '100px', height: '40px' })
  assert.deepEqual(note.target.components, ['Start', 'StartButton'])
})

test('applyUpdate changes status and resolution, and reports unknown ids', () => {
  const notes = [sanitizeAnnotation({ note: 'a' }, 'one', at), sanitizeAnnotation({ note: 'b' }, 'two', at)]
  const next = applyUpdate(notes, 'one', { status: 'done', resolution: 'fixed' })
  assert.equal(next[0].status, 'done')
  assert.equal(next[0].resolution, 'fixed')
  assert.equal(next[1].status, 'new')
  assert.equal(applyUpdate(notes, 'nope', { status: 'done' }), null)
  assert.equal(applyStatus(notes, 'two', 'working')[1].status, 'working')
})

test('applyUpdate clears a resolution with empty text', () => {
  const notes = [sanitizeAnnotation({ note: 'a' }, 'one', at)]
  const withResolution = applyUpdate(notes, 'one', { resolution: 'ok' })
  const cleared = applyUpdate(withResolution, 'one', { resolution: sanitizeResolution('') })
  assert.equal('resolution' in cleared[0], false)
})

test('removeNote removes exactly one note', () => {
  const notes = [sanitizeAnnotation({ note: 'a' }, 'one', at), sanitizeAnnotation({ note: 'b' }, 'two', at)]
  const next = removeNote(notes, 'one')
  assert.deepEqual(next.map((note) => note.id), ['two'])
  assert.equal(removeNote(notes, 'missing'), null)
})

test('countByStatus and renderMarkdown order new before working before done', () => {
  const notes = [
    sanitizeAnnotation({ note: 'done note' }, '3', at),
    sanitizeAnnotation({ note: 'new note' }, '1', at),
    sanitizeAnnotation({ note: 'working note' }, '2', at),
  ]
  notes[0].status = 'done'
  notes[2].status = 'working'
  assert.deepEqual(countByStatus(notes), { new: 1, working: 1, done: 1 })
  const markdown = renderMarkdown(notes, at)
  const iNew = markdown.indexOf('## nou (1)')
  const iWorking = markdown.indexOf('## în lucru (1)')
  const iDone = markdown.indexOf('## rezolvat (1)')
  assert.ok(iNew >= 0 && iWorking > iNew && iDone > iWorking)
  assert.ok(markdown.includes('### 1 · other · `/`'))
  assert.ok(markdown.includes('- **Notă:** new note'))
})

test('renderMarkdown includes the resolution next to the note', () => {
  const note = sanitizeAnnotation({ note: 'question' }, 'q', at)
  note.resolution = 'answered in the code'
  const markdown = renderMarkdown([note], at)
  assert.ok(markdown.includes('- **Lămurit:** answered in the code'))
})

test('overlay points at the plugin endpoint and supports the extension transport', async () => {
  const source = await readFile(new URL('../overlay/overlay.js', import.meta.url), 'utf8')
  assert.ok(source.includes('/dsh-addnotate-som/api/notes'))
  assert.ok(source.includes('__ADDNOTATE_TRANSPORT__'))
  assert.ok(source.includes('encodeURIComponent(WORKSPACE)'))
})
