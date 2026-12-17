/*
 * Pure part of the annotation queue: validation and Markdown rendering.
 *
 * No disk, no network, no DOM — so it can be tested directly. The collector
 * calls these functions; the agent tool renders the same Markdown the browser
 * panel shows.
 *
 * `sanitizeAnnotation` is the only path through which a payload from a browser
 * becomes a stored note: every field has a type, a length limit, and (where it
 * matters) a closed value list. Text is stored as text, never as HTML, and
 * newlines are flattened so a note cannot break the Markdown digest.
 */

export const MAX_NOTES = 300;
export const MAX_NOTE_TEXT = 2000;
export const MAX_SHORT_TEXT = 300;
export const MAX_STYLE_ENTRIES = 24;
export const MAX_COMPONENTS = 6;
export const MAX_ATTR_ENTRIES = 10;
export const MAX_ATTR_VALUE = 120;

export const ANNOTATION_TAGS = ['bug', 'design', 'copy', 'spacing', 'data', 'idea', 'other'];
export const ANNOTATION_STATUSES = ['new', 'working', 'done'];
export const STATUS_LABELS = { new: 'nou', working: 'în lucru', done: 'rezolvat' };

export const ANNOTATION_ATTR_KEYS = [
  'type', 'disabled', 'aria-disabled', 'href', 'formaction', 'name', 'value',
  'placeholder', 'checked', 'target',
];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function flattenText(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s*\n+\s*/g, ' ⏎ ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function shortText(value, max = MAX_SHORT_TEXT) {
  if (typeof value !== 'string') return null;
  const cleaned = flattenText(value, max);
  return cleaned === '' ? null : cleaned;
}

function finiteInt(value, max = 100000) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(max, Math.round(value)));
}

function rect(value) {
  if (!isRecord(value)) return null;
  const x = finiteInt(value.x);
  const y = finiteInt(value.y);
  const width = finiteInt(value.width);
  const height = finiteInt(value.height);
  if (x === null || y === null || width === null || height === null) return null;
  return { x, y, width, height };
}

function styles(value) {
  if (!isRecord(value)) return {};
  const out = {};
  for (const key of Object.keys(value)) {
    if (Object.keys(out).length >= MAX_STYLE_ENTRIES) break;
    const cleanedKey = flattenText(key, 40);
    const cleanedValue = flattenText(value[key], 80);
    if (cleanedKey && cleanedValue) out[cleanedKey] = cleanedValue;
  }
  return out;
}

function attrs(value) {
  if (!isRecord(value)) return {};
  const out = {};
  for (const key of Object.keys(value)) {
    if (Object.keys(out).length >= MAX_ATTR_ENTRIES) break;
    if (!ANNOTATION_ATTR_KEYS.includes(key)) continue;
    const cleanedValue = flattenText(value[key], MAX_ATTR_VALUE);
    if (cleanedValue) out[key] = cleanedValue;
  }
  return out;
}

function components(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    const name = flattenText(entry, 60);
    if (name && !out.includes(name)) out.push(name);
    if (out.length >= MAX_COMPONENTS) break;
  }
  return out;
}

function target(value) {
  if (!isRecord(value)) return null;
  const tag = flattenText(value.tag, 40);
  if (!tag) return null;
  return {
    selector: shortText(value.selector),
    tag,
    role: shortText(value.role, 60),
    name: shortText(value.name, 160),
    text: shortText(value.text, 240),
    attrs: attrs(value.attrs),
    components: components(value.components),
    styles: styles(value.styles),
    rect: rect(value.rect),
  };
}

function targets(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of value) {
    const parsed = target(entry);
    if (!parsed) continue;
    const key = parsed.selector ?? `${parsed.tag}:${out.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
    if (out.length >= MAX_COMPONENTS) break;
  }
  return out;
}

function viewport(value) {
  const record = isRecord(value) ? value : {};
  return {
    width: finiteInt(record.width, 20000) ?? 0,
    height: finiteInt(record.height, 20000) ?? 0,
  };
}

/** The only path from browser payload to stored note. Returns null without a note. */
export function sanitizeAnnotation(input, id, now = new Date()) {
  if (!isRecord(input)) return null;
  const note = flattenText(input.note, MAX_NOTE_TEXT);
  if (!note) return null;

  const rawTag = flattenText(input.tag, 20);
  const tag = ANNOTATION_TAGS.includes(rawTag) ? rawTag : 'other';

  return {
    id,
    createdAt: now.toISOString(),
    status: 'new',
    tag,
    note,
    route: shortText(input.route, 200) ?? '/',
    url: shortText(input.url, 500) ?? '',
    viewport: viewport(input.viewport),
    target: target(input.target),
    region: rect(input.region),
    regionTargets: targets(input.regionTargets),
  };
}

export function isStatus(value) {
  return typeof value === 'string' && ANNOTATION_STATUSES.includes(value);
}

/** Clean the resolution text. `undefined` clears it. */
export function sanitizeResolution(value) {
  const cleaned = flattenText(value, MAX_SHORT_TEXT);
  return cleaned === '' ? undefined : cleaned;
}

/** Apply a status and/or resolution patch. Returns null when the id is unknown. */
export function applyUpdate(notes, id, patch) {
  let found = false;
  const next = notes.map((note) => {
    if (note.id !== id) return note;
    found = true;
    const updated = { ...note };
    if (patch.status) updated.status = patch.status;
    if ('resolution' in patch) {
      if (patch.resolution) updated.resolution = patch.resolution;
      else delete updated.resolution;
    }
    return updated;
  });
  return found ? next : null;
}

export function applyStatus(notes, id, status) {
  return applyUpdate(notes, id, { status });
}

/** Remove a note. Returns null when the id is unknown. */
export function removeNote(notes, id) {
  const next = notes.filter((note) => note.id !== id);
  return next.length === notes.length ? null : next;
}

export function countByStatus(notes) {
  const counts = { new: 0, working: 0, done: 0 };
  for (const note of notes) {
    if (isStatus(note?.status)) counts[note.status] += 1;
  }
  return counts;
}

function renderTarget(note) {
  const lines = [];
  const element = note.target;
  if (element) {
    const label = [
      element.tag,
      element.role ? `role=${element.role}` : null,
      element.name ? `„${element.name}"` : null,
    ].filter(Boolean).join(' · ');
    lines.push(`- **Element:** ${label}`);
    if (element.selector) lines.push(`- **Selector:** \`${element.selector}\``);
    if (element.text) lines.push(`- **Text:** ${element.text}`);
    const elementAttrs = Object.entries(element.attrs ?? {});
    if (elementAttrs.length > 0) {
      lines.push(`- **Atribute:** ${elementAttrs.map(([key, value]) => `${key}=${value}`).join(' · ')}`);
    }
    if (element.components.length > 0) {
      lines.push(`- **Componente:** ${element.components.join(' › ')}`);
    }
    const elementStyles = Object.entries(element.styles);
    if (elementStyles.length > 0) {
      lines.push(`- **Stiluri:** ${elementStyles.map(([key, value]) => `${key}: ${value}`).join(' · ')}`);
    }
    if (element.rect) {
      lines.push(
        `- **Poziție:** x=${element.rect.x} y=${element.rect.y} w=${element.rect.width} h=${element.rect.height}`,
      );
    }
  }
  if (note.region) {
    lines.push(
      `- **Zonă desenată:** x=${note.region.x} y=${note.region.y} w=${note.region.width} h=${note.region.height}`,
    );
  }
  const regionTargets = Array.isArray(note.regionTargets) ? note.regionTargets : [];
  if (regionTargets.length > 0) {
    lines.push('- **Elemente atinse de zonă:**');
    for (const item of regionTargets) {
      const label = item.selector ? `\`${item.selector}\`` : item.tag;
      lines.push(`  - ${label}${item.text ? ` — ${item.text}` : ''}`);
    }
  }
  return lines;
}

/** Render the queue as Markdown — the digest the agent reads. */
export function renderMarkdown(notes, now = new Date()) {
  const usable = notes.filter(
    (note) => isRecord(note) && typeof note.note === 'string' && note.note !== '',
  );
  const counts = countByStatus(usable);
  const lines = [
    '# Coada de adnotări',
    '',
    `Generat: ${now.toISOString()} · total ${usable.length} (nou: ${counts.new}, în lucru: ${counts.working}, rezolvat: ${counts.done})`,
    '',
    '> Fișier generat de pluginul `dsh-addnotate-som` din `queue.json`. Nu se editează',
    '> manual: orice modificare se pierde la următoarea scriere. Stările se schimbă',
    '> prin unealta `annotations` (sau `PATCH`), ștergerea prin `DELETE`.',
    '',
  ];

  for (const status of ANNOTATION_STATUSES) {
    const group = usable.filter((note) => note.status === status);
    if (group.length === 0) continue;
    lines.push(`## ${STATUS_LABELS[status]} (${group.length})`, '');
    for (const note of group) {
      lines.push(`### ${note.id} · ${note.tag} · \`${note.route}\``);
      lines.push(`- **Notă:** ${note.note}`);
      if (typeof note.resolution === 'string' && note.resolution !== '') {
        lines.push(`- **Lămurit:** ${note.resolution}`);
      }
      lines.push(...renderTarget(note));
      if (note.url) lines.push(`- **Context:** ${note.url}`);
      lines.push(
        `- **Viewport:** ${note.viewport.width}×${note.viewport.height} · creat ${note.createdAt}`,
      );
      lines.push('');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
