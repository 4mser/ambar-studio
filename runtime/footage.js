// Footage: real video cut into a composition, frame-exact. An edit list
// (edit.json) says which source plays when; `ambar footage` extracts each
// source's frames, and footage() shows the right frame for any t, with its
// framing (zoom and position) and light (brightness, contrast, saturation,
// warmth). `ambar edit` writes the same edit.json from a timeline editor.
//
//   edit.json  { sources: { id: { file, name } },
//                cuts: [{ source, start, end, from, speed, zoom, x, y, light, fade, note }] }
//
// Everything above footage() is plain math with no DOM, shared with the
// editor (studio/edit.js) and tested in Node.

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const round = (x) => Math.round(x * 1000) / 1000

export const LIGHT_KEYS = ['brightness', 'contrast', 'saturation', 'warmth']

/** A number, or the fallback when it is missing or not a number */
const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : fallback)

/** A cut with every field filled in */
export function normalizeCut (cut) {
  const light = {}
  for (const key of LIGHT_KEYS) light[key] = clamp(num(cut.light?.[key], 0), -1, 1)
  return {
    source: cut.source,
    start: round(num(cut.start, 0)),
    end: round(num(cut.end, 0)),
    from: round(Math.max(0, num(cut.from, 0))),
    speed: clamp(num(cut.speed, 1), 0.1, 8),
    zoom: clamp(num(cut.zoom, 1), 1, 4),
    x: clamp(num(cut.x, 0.5)),
    y: clamp(num(cut.y, 0.5)),
    light,
    fade: clamp(num(cut.fade, 0), 0, 3),
    ...(cut.note ? { note: String(cut.note) } : {})
  }
}

/** The edit with sorted, filled-in cuts and no empty ones */
export function normalizeEdit (edit = {}) {
  const cuts = (edit.cuts ?? []).map(normalizeCut).filter((c) => c.source && c.end - c.start > 0.001)
  cuts.sort((a, b) => a.start - b.start)
  return { sources: { ...(edit.sources ?? {}) }, cuts }
}

/** Index of the cut on screen at t (the later one wins where two overlap), or -1 */
export function cutIndexAt (cuts, t) {
  for (let i = cuts.length - 1; i >= 0; i--) if (t >= cuts[i].start && t < cuts[i].end) return i
  return -1
}

/** Second of the source a cut shows at composition time t */
export const sourceTime = (cut, t) => cut.from + (t - cut.start) * cut.speed

/** Seconds of source a cut uses */
export const sourceSpan = (cut) => (cut.end - cut.start) * cut.speed

/**
 * Frame number (1-based, as extracted) for source second s. Past the end it
 * holds the last frame, so a cut longer than its source never goes black.
 */
export const frameOf = (s, fps, frames) => clamp(Math.floor(s * fps + 1e-6) + 1, 1, Math.max(1, frames))

/** CSS filter for a cut's light, each value in [-1, 1] */
export function lightFilter (light = {}) {
  const b = light.brightness || 0
  const c = light.contrast || 0
  const s = light.saturation || 0
  const w = light.warmth || 0
  let f = ''
  if (b) f += ` brightness(${(1 + b * 0.6).toFixed(3)})`
  if (c) f += ` contrast(${(1 + c * 0.5).toFixed(3)})`
  if (s) f += ` saturate(${Math.max(0, 1 + s).toFixed(3)})`
  if (w > 0) f += ` sepia(${(w * 0.32).toFixed(3)}) saturate(${(1 + w * 0.25).toFixed(3)}) hue-rotate(${(-w * 6).toFixed(1)}deg)`
  if (w < 0) f += ` hue-rotate(${(-w * 14).toFixed(1)}deg) saturate(${(1 + w * 0.15).toFixed(3)})`
  return f.trim() || 'none'
}

/**
 * Where the source sits in the frame: it covers the frame, then zooms around
 * (x, y). Returns the window of the source that is visible, in source
 * fractions { left, top, width, height } — the editor draws it as a box.
 */
export function framing (cut, frame, source) {
  const cover = Math.max(frame.width / source.width, frame.height / source.height) * cut.zoom
  const width = frame.width / (source.width * cover)
  const height = frame.height / (source.height * cover)
  return { left: (1 - width) * cut.x, top: (1 - height) * cut.y, width, height }
}

// ── edits (pure: they return new cut lists) ───────────────────────────────

/** Splits the cut under t in two; the second half continues the source */
export function splitAt (cuts, t, min = 0.1) {
  const i = cutIndexAt(cuts, t)
  if (i < 0) return { cuts, index: -1 }
  const c = cuts[i]
  if (t - c.start < min || c.end - t < min) return { cuts, index: -1 }
  const a = { ...c, end: round(t) }
  const b = { ...c, start: round(t), from: round(sourceTime(c, t)), fade: 0 }
  return { cuts: [...cuts.slice(0, i), a, b, ...cuts.slice(i + 1)], index: i + 1 }
}

/**
 * Moves the joint between cut i and the next one (they touch): one grows, the
 * other shrinks, the total stays. The next cut keeps showing the same moment
 * at its new start, so its `from` moves with the joint.
 */
export function moveJoint (cuts, i, t, min = 0.2) {
  const a = cuts[i]
  const b = cuts[i + 1]
  if (!a || !b) return cuts
  // b cannot start before the first second of its clip
  const lo = Math.max(a.start + min, b.start - b.from / b.speed)
  const at = round(clamp(t, lo, Math.max(lo, b.end - min)))
  const shift = at - b.start
  const next = cuts.slice()
  next[i] = { ...a, end: at }
  next[i + 1] = { ...b, start: at, from: round(Math.max(0, b.from + shift * b.speed)) }
  return next
}

/** Moves one edge of cut i to t, without crossing its neighbours */
export function trimEdge (cuts, i, edge, t, min = 0.2) {
  const c = cuts[i]
  if (!c) return cuts
  const prev = cuts[i - 1]
  const next = cuts[i + 1]
  const next2 = cuts.slice()
  if (edge === 'start') {
    const lo = Math.max(prev ? prev.end : 0, c.start - c.from / c.speed)
    const at = round(clamp(t, lo, c.end - min))
    next2[i] = { ...c, start: at, from: round(Math.max(0, c.from + (at - c.start) * c.speed)) }
  } else {
    // up to the next cut; when they already overlap, never shorter than now because of it
    const hi = next ? Math.max(next.start, c.end) : Infinity
    const at = round(clamp(t, c.start + min, Math.max(c.start + min, hi)))
    next2[i] = { ...c, end: at }
  }
  return next2
}

/**
 * Reorders cut i to position j inside the run of touching cuts it belongs
 * to. Each cut keeps its length; the run keeps its start and end.
 */
export function reorder (cuts, i, j) {
  const [a, b] = runOf(cuts, i)
  j = clamp(j, a, b)
  if (i === j) return cuts
  const run = cuts.slice(a, b + 1)
  const [moved] = run.splice(i - a, 1)
  run.splice(j - a, 0, moved)
  let t = cuts[a].start
  const placed = run.map((c) => {
    const len = c.end - c.start
    const out = { ...c, start: round(t), end: round(t + len) }
    t += len
    return out
  })
  placed[placed.length - 1].end = cuts[b].end
  return [...cuts.slice(0, a), ...placed, ...cuts.slice(b + 1)]
}

/** [first, last] indexes of the run of touching cuts around i */
export function runOf (cuts, i, gap = 0.01) {
  let a = i
  let b = i
  while (a > 0 && Math.abs(cuts[a - 1].end - cuts[a].start) < gap) a--
  while (b < cuts.length - 1 && Math.abs(cuts[b].end - cuts[b + 1].start) < gap) b++
  return [a, b]
}

/**
 * Puts a source on the timeline at t. Over a cut: 'replace' swaps its source,
 * 'before'/'after' split it in half and put the new source in that half.
 * Over empty time: a new cut of `length` seconds, up to the next cut.
 */
export function place (cuts, source, t, { where = 'replace', length = 3, max = Infinity } = {}) {
  const i = cutIndexAt(cuts, t)
  if (i < 0) {
    const nextStart = Math.min(...cuts.filter((c) => c.start > t).map((c) => c.start), Infinity)
    const end = round(Math.min(t + length, nextStart, max))
    if (end - t < 0.2) return { cuts, index: -1 }
    const cut = normalizeCut({ source, start: t, end })
    const list = [...cuts, cut].sort((a, b) => a.start - b.start)
    return { cuts: list, index: list.indexOf(cut) }
  }
  const c = cuts[i]
  if (where === 'replace') {
    const list = cuts.slice()
    list[i] = { ...c, source, from: 0, zoom: 1, x: 0.5, y: 0.5, light: normalizeCut({}).light }
    return { cuts: list, index: i }
  }
  const mid = round((c.start + c.end) / 2)
  const { note, ...base } = c
  const fresh = { source, from: 0, speed: 1, zoom: 1, x: 0.5, y: 0.5, light: normalizeCut({}).light, fade: 0 }
  const a = where === 'before' ? { ...base, ...fresh, fade: c.fade, start: c.start, end: mid } : { ...c, end: mid }
  const b = where === 'before' ? { ...c, start: mid, from: round(sourceTime(c, mid)), fade: 0 } : { ...base, ...fresh, start: mid, end: c.end }
  return { cuts: [...cuts.slice(0, i), a, b, ...cuts.slice(i + 1)], index: where === 'before' ? i : i + 1 }
}

/** Removes cut i; the time it held stays empty (or closes up with `ripple`) */
export function remove (cuts, i, { ripple = false } = {}) {
  const c = cuts[i]
  if (!c) return cuts
  const rest = cuts.filter((_, k) => k !== i)
  // closing the gap pulls later cuts back only as far as the time that is really empty
  const covered = Math.max(c.start, ...rest.filter((x) => x.start < c.end - 1e-6).map((x) => Math.min(x.end, c.end)))
  const len = Math.max(0, c.end - covered)
  return rest.map((x) => (ripple && len > 0 && x.start >= c.end - 1e-6 ? { ...x, start: round(x.start - len), end: round(x.end - len) } : x))
}

// ── in the page ───────────────────────────────────────────────────────────

const pending = (img) => {
  window.AMBAR_PENDING ??= []
  window.AMBAR_PENDING.push(img.decode().catch(() => {}))
}

async function loadJson (url, fallback) {
  try {
    const response = await fetch(url, { cache: 'no-store' })
    return response.ok ? await response.json() : fallback
  } catch {
    return fallback
  }
}

/**
 * Mounts the footage layer in `parent` (usually the stage) and returns
 * { render(t), edit, set(edit), cutAt(t) }. Call render(t) from the
 * composition's render; put titles and graphics above the layer.
 *   edit     the edit list URL (edit.json) or an edit object
 *   frames   the frames index `ambar footage` writes
 */
export async function footage (parent, { edit = 'edit.json', frames = 'footage/.frames/index.json', width, height } = {}) {
  const index = await loadJson(frames, {})
  let current = normalizeEdit(typeof edit === 'string' ? await loadJson(edit, {}) : edit)

  const layer = document.createElement('div')
  layer.className = 'ambar-footage'
  Object.assign(layer.style, { position: 'absolute', inset: '0', overflow: 'hidden', background: '#000' })
  parent.prepend(layer)
  const w = width ?? parent.clientWidth ?? 1920
  const h = height ?? parent.clientHeight ?? 1080

  // two layers: the cut on screen and, while it fades in, the one before it
  const make = () => {
    const img = document.createElement('img')
    img.alt = ''
    img.decoding = 'sync'
    Object.assign(img.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'cover', opacity: '0', willChange: 'transform' })
    layer.append(img)
    return img
  }
  const under = make()
  const over = make()

  const urlOf = (cut, t) => {
    const meta = index[cut.source]
    if (!meta) return null
    const n = frameOf(sourceTime(cut, t), meta.fps, meta.frames)
    return `footage/.frames/${cut.source}/${String(n).padStart(5, '0')}.jpg`
  }

  const paint = (img, cut, t, opacity) => {
    const src = cut && urlOf(cut, t)
    if (!src) { img.style.opacity = '0'; return }
    if (img.getAttribute('src') !== src) { img.setAttribute('src', src); pending(img) }
    const pos = `${(cut.x * 100).toFixed(2)}% ${(cut.y * 100).toFixed(2)}%`
    img.style.objectPosition = pos
    img.style.transformOrigin = pos
    img.style.transform = cut.zoom !== 1 ? `scale(${cut.zoom.toFixed(4)})` : 'none'
    img.style.filter = lightFilter(cut.light)
    img.style.opacity = String(opacity)
  }

  let last = 0
  const api = {
    get edit () { return current },
    /** Replaces the edit list (the editor calls this on every change) */
    set (next) { current = normalizeEdit(next); api.render(last) },
    cutAt: (t) => current.cuts[cutIndexAt(current.cuts, t)] ?? null,
    render (t) {
      last = t
      const i = cutIndexAt(current.cuts, t)
      const cut = current.cuts[i]
      const prev = cut && cut.fade > 0 && t < cut.start + cut.fade ? current.cuts[i - 1] : null
      if (prev && Math.abs(prev.end - cut.start) < 0.01) {
        const k = clamp((t - cut.start) / cut.fade)
        paint(under, prev, Math.min(t, prev.end - 1e-3), 1)
        paint(over, cut, t, k)
      } else {
        paint(under, cut, t, 1)
        over.style.opacity = '0'
      }
    },
    size: { width: w, height: h }
  }
  window.AMBAR_FOOTAGE = api
  return api
}
