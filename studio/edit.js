// AMBAR Edit: the footage editor. The composition plays live on the left with
// the edit in memory; the middle column shows the library or the source of
// the selected cut (its framing as a box you drag, the part it plays as a
// window on a strip); the inspector sets speed, zoom, light and fades; the
// timeline shows the sound, the narration cues and every cut. All edits are
// the pure functions of runtime/footage.js, so the editor and the render
// agree on every frame.
import {
  normalizeEdit, normalizeCut, cutIndexAt, sourceTime, sourceSpan, framing,
  splitAt, moveJoint, trimEdge, reorder, runOf, place, remove, LIGHT_KEYS
} from '/@ambar/runtime/footage.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
const entry = params.get('entry') ?? 'index.html'
const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
const PALETTE = ['#f2a324', '#c9a0ff', '#8fe6f5', '#6fd6b0', '#ec6aa8', '#ff9d5c', '#8fb8ff', '#ffd27a']
const LIGHT_LABELS = { brightness: 'Brightness', contrast: 'Contrast', saturation: 'Saturation', warmth: 'Warmth' }

let P = null // project data from the API
let sources = {} // id → { file, name, fps, frames, thumbs, duration, width, height }
let cuts = []
let sel = -1
let duration = 10
let pps = 10
let fitPps = 10
let dirty = false
let comp = null // the composition window
let live = null // its AMBAR_FOOTAGE
let compSize = { width: 1920, height: 1080 }
const undoStack = []
const redoStack = []

// ── clock: the sound plays and leads; without sound a clock of our own ────
const sound = $('sound')
let hasSound = false
let clockT = 0
let clockPlaying = false
let clockLast = 0
const now = () => (hasSound ? sound.currentTime : clockT)
const playing = () => (hasSound ? !sound.paused : clockPlaying)
function seek (t) {
  t = Math.max(0, Math.min(duration, t))
  if (hasSound) sound.currentTime = t
  clockT = t
  force = true
}
function setPlaying (on) {
  if (hasSound) {
    if (on) { if (sound.currentTime >= duration - 0.05) sound.currentTime = 0; sound.play().catch(() => {}) } else sound.pause()
  } else {
    clockPlaying = on
    clockLast = performance.now()
    if (on && clockT >= duration - 0.05) clockT = 0
  }
  $('play').textContent = on ? '❚❚' : '▶'
}

// ── helpers ────────────────────────────────────────────────────────────────
const colorOf = (id) => {
  const ids = Object.keys(sources)
  return PALETTE[Math.max(0, ids.indexOf(id)) % PALETTE.length]
}
const thumbOf = (id, s) => {
  const m = sources[id]
  if (!m?.thumbs) return ''
  const n = Math.min(m.thumbs, Math.max(1, Math.floor(s * (m.thumbFps ?? 2)) + 1))
  return `/footage/.frames/${id}/thumbs/${String(n).padStart(4, '0')}.jpg`
}
function toast (text) {
  const el = $('toast')
  el.textContent = text
  el.classList.add('on')
  clearTimeout(toast.k)
  toast.k = setTimeout(() => el.classList.remove('on'), 2400)
}
function setDirty (on) {
  dirty = on
  $('status').textContent = on ? 'Unsaved changes' : 'Saved'
  $('status').classList.toggle('dirty', on)
}
const editNow = () => ({ sources: Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, { file: s.file, name: s.name }])), cuts })

/** Every change goes through here: undo step, redraw, live preview */
function commit (next, { select = sel, undo = true, rebuild = true } = {}) {
  if (undo) { undoStack.push(JSON.stringify({ cuts, sel })); if (undoStack.length > 200) undoStack.shift(); redoStack.length = 0 }
  cuts = next
  sel = select
  setDirty(true)
  pushLive()
  draw()
  // a control being dragged must survive its own change: only refresh numbers then
  inspect(!rebuild)
  showSource()
}
function restore (from, to) {
  const snap = from.pop()
  if (!snap) return
  to.push(JSON.stringify({ cuts, sel }))
  const s = JSON.parse(snap)
  cuts = s.cuts
  sel = s.sel < cuts.length ? s.sel : -1
  setDirty(true)
  pushLive()
  draw()
  inspect()
  showSource()
  library()
}
function pushLive () {
  if (live) live.set(editNow())
  force = true
}
/** While a cut is being changed, the live picture shows that cut */
function intoSel () {
  const c = cuts[sel]
  if (!c || drag) return
  const t = now()
  if (t < c.start || t >= c.end) seek(c.start + Math.min(0.5, (c.end - c.start) / 2))
}

// ── load ───────────────────────────────────────────────────────────────────
async function load () {
  P = await (await fetch('/@ambar/api/edit', { cache: 'no-store' })).json()
  sources = P.sources
  cuts = normalizeEdit(P.edit).cuts
  hasSound = Boolean(P.sound)
  if (hasSound) sound.src = P.sound.url
  $('comp').src = `/${entry}?studio`
  document.title = `${P.title} · AMBAR Edit`
  library()
  inspect()
  showSource()
}

$('comp').addEventListener('load', () => {
  const win = $('comp').contentWindow
  const wait = () => {
    if (!win.AMBAR?.ready) return setTimeout(wait, 60)
    comp = win.AMBAR
    live = win.AMBAR_FOOTAGE ?? null
    compSize = { width: comp.width, height: comp.height }
    duration = comp.duration
    $('meta').textContent = `${P.name} · ${comp.width}×${comp.height} · ${comp.fps} fps · ${duration.toFixed(2)} s${live ? '' : ' · this composition does not call footage()'}`
    $('total').textContent = fmt(duration)
    $('loading').style.display = 'none'
    pushLive()
    layoutLive()
    fit()
  }
  wait()
})

function layoutLive () {
  const box = $('live').getBoundingClientRect()
  const k = Math.min((box.width - 28) / compSize.width, (box.height - 28) / compSize.height)
  const lb = $('livebox')
  lb.style.width = `${compSize.width * k}px`
  lb.style.height = `${compSize.height * k}px`
  const f = $('comp')
  f.style.width = `${compSize.width}px`
  f.style.height = `${compSize.height}px`
  f.style.transform = `scale(${k})`
}

// ── the frame loop: draws the composition at the playhead ─────────────────
let force = true
let lastT = -1
let busy = false
async function loop (ts) {
  if (!hasSound && clockPlaying) {
    clockT += (ts - clockLast) / 1000
    clockLast = ts
    if (clockT >= duration) { clockT = duration; setPlaying(false) }
  }
  if (hasSound && !sound.paused && sound.currentTime >= duration) setPlaying(false)
  const t = now()
  if (comp && !busy && (force || Math.abs(t - lastT) > 1 / 120)) {
    busy = true
    force = false
    lastT = t
    try {
      comp.render(t)
      const pending = $('comp').contentWindow.AMBAR_PENDING
      if (pending?.length) await Promise.all(pending.splice(0))
    } catch {}
    busy = false
  }
  playhead()
  if (sel >= 0 && !playing()) syncSourceVideo(t)
  requestAnimationFrame(loop)
}

// ── timeline ───────────────────────────────────────────────────────────────
const zoomPps = (v) => fitPps * Math.pow(16, v / 100)
function fit () {
  fitPps = ($('timeline').clientWidth - 2) / duration
  pps = fitPps
  $('zoom').value = 0
  draw()
}
function zoomTo (v, anchorT) {
  const tl = $('timeline')
  const t = anchorT ?? (tl.scrollLeft + tl.clientWidth / 2) / pps
  const px = anchorT !== undefined ? anchorT * pps - tl.scrollLeft : tl.clientWidth / 2
  $('zoom').value = Math.max(0, Math.min(100, v))
  pps = zoomPps(Number($('zoom').value))
  draw()
  tl.scrollLeft = t * pps - px
}

/**
 * Times a dragged joint or edge snaps to: cue starts and ends and the edges of
 * the other cuts, as they were when the drag began. Not the playhead (the drag
 * moves it) and not the cuts being dragged (they would snap to themselves).
 */
function snapTimes (base, except) {
  const list = [0, duration]
  for (const c of Object.values(P?.cues ?? {})) list.push(c.start, c.end)
  base.forEach((c, i) => { if (!except.includes(i)) list.push(c.start, c.end) })
  return list
}
function snap (t, e, base, except) {
  if (!$('snap').checked || e.altKey) return t
  let best = t
  let d = 10 / pps
  for (const s of snapTimes(base, except)) if (Math.abs(s - t) < d) { d = Math.abs(s - t); best = s }
  return best
}

let drag = null // { kind: 'joint' | 'edge' | 'move' | 'scrub' | 'grip', ... }

function draw () {
  if (!P) return
  const W = Math.max($('timeline').clientWidth - 2, Math.ceil(duration * pps))
  $('inner').style.width = `${W}px`

  // ruler
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((p) => p * pps > 70) ?? 60
  let html = ''
  for (let s = 0; s <= duration + 1e-6; s += step / 2) {
    const major = Math.abs(s / step - Math.round(s / step)) < 1e-6
    html += `<s style="left:${s * pps}px;height:${major ? 9 : 4}px"></s>`
    if (major) html += `<b style="left:${s * pps}px">${fmt(s).replace(/\.0$/, '')}</b>`
  }
  $('ruler').innerHTML = html

  // waveform
  const cv = $('wave')
  const dpr = devicePixelRatio || 1
  cv.width = W * dpr
  cv.height = 38 * dpr
  cv.style.width = `${W}px`
  const x = cv.getContext('2d')
  x.scale(dpr, dpr)
  if (P.sound) {
    const g = x.createLinearGradient(0, 0, 0, 38)
    g.addColorStop(0, 'rgba(255,210,122,.55)')
    g.addColorStop(1, 'rgba(242,163,36,.25)')
    x.fillStyle = g
    const n = P.sound.peaks.length
    const len = P.sound.duration
    for (let i = 0; i < n; i++) {
      const xx = (i / n) * len * pps
      if (xx > W) break
      const h = Math.max(1, P.sound.peaks[i] * 34)
      x.fillRect(xx, 19 - h / 2, Math.max(1, (len * pps) / n - 0.4), h)
    }
  } else {
    x.fillStyle = 'rgba(255,244,224,.3)'
    x.font = '500 10px "Plex Mono", monospace'
    x.fillText('No sound yet: run `ambar mix` or set "music" in ambar.json', 70, 23)
  }

  // narration cues
  const cueList = Object.entries(P.cues ?? {})
  if (!cueList.length) { $('cues').innerHTML = '<div class="cue none" style="left:80px;width:auto">No narration lines: cuts snap to the cues once `ambar voice` has run</div>' } else $('cues').innerHTML = cueList.map(([id, c]) =>
    `<div class="cue" data-t="${c.start}" style="left:${c.start * pps}px;width:${Math.max(4, (c.end - c.start) * pps - 2)}px" title="${id}: ${(c.text ?? '').replace(/"/g, '&quot;')}">${c.text ?? id}</div>`).join('')

  // cuts
  let cutsHtml = ''
  cuts.forEach((c, i) => {
    const left = c.start * pps
    const w = Math.max(3, (c.end - c.start) * pps - 2)
    const s = sources[c.source]
    cutsHtml += `<div class="cut${i === sel ? ' sel' : ''}" data-i="${i}" style="left:${left + 1}px;width:${w}px;border-bottom:3px solid ${colorOf(c.source)}" title="${s?.name ?? c.source} · ${fmt(c.start)} → ${fmt(c.end)}">` +
      `<img src="${thumbOf(c.source, c.from)}" alt="">${c.fade ? `<div class="fade" style="width:${Math.min(w, c.fade * pps)}px"></div>` : ''}<span>${s?.name ?? c.source}</span></div>`
  })
  // joints between touching cuts, free edges elsewhere
  cuts.forEach((c, i) => {
    const next = cuts[i + 1]
    const prev = cuts[i - 1]
    if (next && Math.abs(c.end - next.start) < 0.01) cutsHtml += `<div class="joint${drag?.kind === 'joint' && drag.i === i ? ' on' : ''}" data-joint="${i}" style="left:${c.end * pps}px" title="Drag: one cut grows, the other shrinks (Alt: no snapping)"></div>`
    else cutsHtml += `<div class="edge" data-edge="end" data-i="${i}" style="left:${c.end * pps}px" title="Drag to trim the end"></div>`
    if (!prev || Math.abs(prev.end - c.start) >= 0.01) cutsHtml += `<div class="edge" data-edge="start" data-i="${i}" style="left:${c.start * pps}px" title="Drag to trim the start"></div>`
  })
  if (drag?.kind === 'joint') {
    const a = cuts[drag.i]
    const b = cuts[drag.i + 1]
    cutsHtml += `<div class="tip" style="left:${a.end * pps}px">${(a.end - a.start).toFixed(2)} s · ${(b.end - b.start).toFixed(2)} s</div>`
  }
  if (drag?.kind === 'edge') {
    const c = cuts[drag.i]
    cutsHtml += `<div class="tip" style="left:${(drag.edge === 'start' ? c.start : c.end) * pps}px">${(c.end - c.start).toFixed(2)} s</div>`
  }
  $('cuts').innerHTML = cutsHtml
  playhead()
}

function playhead () {
  const t = now()
  $('playhead').style.left = `${t * pps}px`
  $('time').textContent = fmt(t)
  $('play').textContent = playing() ? '❚❚' : '▶'
  // keep the playhead in view while playing
  const tl = $('timeline')
  if (playing() && !drag) {
    const x = t * pps
    if (x > tl.scrollLeft + tl.clientWidth - 40 || x < tl.scrollLeft) tl.scrollLeft = x - 60
  }
}

const timeAt = (e) => (e.clientX - $('inner').getBoundingClientRect().left) / pps

$('inner').addEventListener('mousedown', (e) => {
  if (e.button !== 0) return
  const joint = e.target.closest('.joint')
  const edge = e.target.closest('.edge')
  const cut = e.target.closest('.cut')
  const cue = e.target.closest('.cue')
  if (joint) {
    e.preventDefault()
    setPlaying(false)
    drag = { kind: 'joint', i: Number(joint.dataset.joint), base: cuts, snapshot: JSON.stringify({ cuts, sel }) }
    return
  }
  if (edge) {
    e.preventDefault()
    setPlaying(false)
    drag = { kind: 'edge', i: Number(edge.dataset.i), edge: edge.dataset.edge, base: cuts, snapshot: JSON.stringify({ cuts, sel }) }
    return
  }
  if (cut) {
    e.preventDefault()
    drag = { kind: 'move', i: Number(cut.dataset.i), x: e.clientX, el: cut, on: false, dest: null }
    return
  }
  if (cue) { seek(Number(cue.dataset.t)); return }
  // anywhere else: scrub
  e.preventDefault()
  setPlaying(false)
  drag = { kind: 'scrub' }
  seek(timeAt(e))
})
$('knob').addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); setPlaying(false); drag = { kind: 'scrub' } })

addEventListener('mousemove', (e) => {
  if (!drag) return
  if (drag.kind === 'scrub') { seek(timeAt(e)); return }
  if (drag.kind === 'joint') {
    const t = snap(timeAt(e), e, drag.base, [drag.i, drag.i + 1])
    cuts = moveJoint(drag.base, drag.i, t)
    drag.changed = true
    seek(cuts[drag.i].end - 0.02)
    pushLive()
    draw()
    return
  }
  if (drag.kind === 'edge') {
    const t = snap(timeAt(e), e, drag.base, [drag.i])
    cuts = trimEdge(drag.base, drag.i, drag.edge, t)
    drag.changed = true
    seek(drag.edge === 'start' ? cuts[drag.i].start : cuts[drag.i].end - 0.02)
    pushLive()
    draw()
    return
  }
  if (drag.kind === 'move') {
    const dx = e.clientX - drag.x
    if (!drag.on && Math.abs(dx) < 5) return
    const [a, b] = runOf(cuts, drag.i)
    if (a === b) return
    drag.on = true
    const el = document.querySelector(`.cut[data-i="${drag.i}"]`)
    if (el) { el.classList.add('dragging'); el.style.transform = `translateX(${dx}px)` }
    const c = cuts[drag.i]
    const center = (c.start + c.end) / 2 + dx / pps
    // the slot: how many of the other cuts in the run sit left of the dragged centre
    let d = a
    for (let k = a; k <= b; k++) if (k !== drag.i && center > (cuts[k].start + cuts[k].end) / 2) d++
    if (d !== drag.dest) {
      drag.dest = d
      document.querySelectorAll('.cut.target').forEach((x) => x.classList.remove('target'))
      if (d !== drag.i) document.querySelector(`.cut[data-i="${d}"]`)?.classList.add('target')
    }
  }
  if (drag.kind === 'grip') {
    const h = Math.max(190, Math.min(innerHeight - 260, innerHeight - e.clientY))
    document.documentElement.style.setProperty('--dock', `${h}px`)
    layoutLive()
  }
})

addEventListener('mouseup', () => {
  if (!drag) return
  const d = drag
  drag = null
  if ((d.kind === 'joint' || d.kind === 'edge') && d.changed) {
    undoStack.push(d.snapshot)
    redoStack.length = 0
    setDirty(true)
    inspect()
    showSource()
  }
  if (d.kind === 'move') {
    if (!d.on) { select(d.i); return }
    if (d.dest !== null && d.dest !== d.i) {
      commit(reorder(cuts, d.i, d.dest), { select: d.dest })
      toast('Cuts reordered: each keeps its length')
      return
    }
  }
  if (d.kind === 'grip') fit()
  draw()
})

$('grip').addEventListener('mousedown', (e) => { e.preventDefault(); drag = { kind: 'grip' } })

// ctrl / ⌘ + wheel zooms around the pointer
$('timeline').addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return
  e.preventDefault()
  zoomTo(Number($('zoom').value) - e.deltaY * 0.15, timeAt(e))
}, { passive: false })
$('zoom').oninput = () => zoomTo(Number($('zoom').value))
$('zoomIn').onclick = () => zoomTo(Number($('zoom').value) + 12)
$('zoomOut').onclick = () => zoomTo(Number($('zoom').value) - 12)
$('fit').onclick = fit

// ── library: drag a clip onto the timeline ────────────────────────────────
let dragSource = null
function library () {
  const ids = Object.keys(sources)
  if (!ids.length) {
    $('library').innerHTML = '<p class="empty">No clips yet. Put video files in <code>footage/</code> next to the composition (mp4, mov, webm) and reload this page.</p>'
    return
  }
  const used = new Set(cuts.map((c) => c.source))
  $('library').innerHTML = ids.map((id) => {
    const s = sources[id]
    if (s.missing) return `<div class="card missing" title="${s.file} is missing: put the file back or move its cuts to another clip"><div class="label">${s.name ?? id}<small>missing · ${s.file}</small></div></div>`
    return `<div class="card${used.has(id) ? ' used' : ''}" draggable="true" data-source="${id}" title="Drag onto the timeline: over a cut it replaces it (middle) or splits it (edges); over empty time it adds a cut">` +
      `<img src="${thumbOf(id, (s.duration ?? 2) / 2)}" alt=""><i class="dot" style="background:${colorOf(id)}"></i>` +
      `<div class="label">${s.name ?? id}<small>${(s.duration ?? 0).toFixed(1)} s · ${s.width ?? '?'}×${s.height ?? '?'}</small></div></div>`
  }).join('')
}
$('library').addEventListener('dragstart', (e) => {
  const card = e.target.closest('.card')
  if (!card) return
  dragSource = card.dataset.source
  e.dataTransfer.setData('text/plain', dragSource)
  e.dataTransfer.effectAllowed = 'copy'
})
$('library').addEventListener('dragend', () => { dragSource = null; clearDrop() })

const zoneOf = (el, e) => {
  const r = el.getBoundingClientRect()
  const k = (e.clientX - r.left) / r.width
  return k < 0.25 ? 'before' : k > 0.75 ? 'after' : 'replace'
}
const clearDrop = () => {
  document.querySelectorAll('.cut').forEach((x) => x.classList.remove('dropBefore', 'dropAfter', 'dropReplace'))
  document.querySelector('.ghost')?.remove()
}
$('timeline').addEventListener('dragover', (e) => {
  if (!dragSource) return
  e.preventDefault()
  clearDrop()
  const cut = e.target.closest('.cut')
  if (cut) {
    cut.classList.add({ before: 'dropBefore', after: 'dropAfter', replace: 'dropReplace' }[zoneOf(cut, e)])
  } else {
    const t = timeAt(e)
    const next = Math.min(...cuts.filter((c) => c.start > t).map((c) => c.start), duration)
    const g = document.createElement('div')
    g.className = 'ghost'
    g.style.left = `${t * pps}px`
    g.style.width = `${Math.max(0, Math.min(3, next - t)) * pps}px`
    $('cuts').append(g)
  }
})
$('timeline').addEventListener('dragleave', (e) => { if (!$('timeline').contains(e.relatedTarget)) clearDrop() })
$('timeline').addEventListener('drop', (e) => {
  if (!dragSource) return
  e.preventDefault()
  const id = dragSource
  dragSource = null
  const cut = e.target.closest('.cut')
  clearDrop()
  let result
  if (cut) {
    const i = Number(cut.dataset.i)
    const c = cuts[i]
    result = place(cuts, id, (c.start + c.end) / 2, { where: zoneOf(cut, e) })
  } else {
    result = place(cuts, id, Math.max(0, timeAt(e)), { length: Math.min(3, sources[id]?.duration ?? 3), max: duration })
  }
  if (result.index < 0) { toast('No room there: drop over a cut or on empty time'); return }
  commit(result.cuts, { select: result.index })
  library()
  toast(`${sources[id]?.name ?? id} placed`)
})

// ── the source of the selected cut ────────────────────────────────────────
const srcVideo = $('srcVideo')
let srcFor = null
function select (i) {
  sel = i
  draw()
  inspect()
  showSource()
  const c = cuts[i]
  if (c && (now() < c.start || now() >= c.end)) seek(c.start + 0.001)
}
function showSource () {
  const c = cuts[sel]
  const on = Boolean(c)
  $('library').style.display = on ? 'none' : ''
  $('srcbox').classList.toggle('on', on)
  $('strip').classList.toggle('on', on)
  $('stripTimes').classList.toggle('on', on)
  $('frameDrag').classList.toggle('on', on)
  if (!on) {
    $('sourceHead').innerHTML = 'Library <b>· drag a clip onto the timeline</b><span class="grow"></span><span id="sourceInfo"></span>'
    srcFor = null
    return
  }
  const s = sources[c.source] ?? {}
  $('sourceHead').innerHTML = `Source <b>${s.name ?? c.source}</b><span class="grow"></span><span>${(s.duration ?? 0).toFixed(1)} s</span>`
  if (srcFor !== c.source) {
    srcFor = c.source
    srcVideo.src = `/@ambar/api/source/${encodeURIComponent(c.source)}`
    const n = s.thumbs ?? 0
    const show = Math.min(n, 40)
    $('thumbs').innerHTML = Array.from({ length: show }, (_, k) => `<img src="${thumbOf(c.source, ((k + 0.5) / show) * (s.duration ?? 1))}" alt="">`).join('')
    $('stripEnd').textContent = fmt(s.duration ?? 0)
  }
  drawWindow()
  drawSpan()
}
srcVideo.addEventListener('loadedmetadata', drawWindow)
addEventListener('resize', () => { layoutLive(); drawWindow(); fit() })

/** The box on the source that ends up in the frame */
function drawWindow () {
  const c = cuts[sel]
  if (!c || !srcVideo.videoWidth) return
  const s = { width: srcVideo.videoWidth, height: srcVideo.videoHeight }
  const f = framing(c, compSize, s)
  const w = srcVideo.clientWidth
  const h = srcVideo.clientHeight
  Object.assign($('window').style, { left: `${f.left * w}px`, top: `${f.top * h}px`, width: `${f.width * w}px`, height: `${f.height * h}px` })
}
function drawSpan () {
  const c = cuts[sel]
  const s = sources[c?.source]
  if (!c || !s) return
  const len = s.duration || 1
  const a = Math.min(c.from, len)
  const b = Math.min(c.from + sourceSpan(c), len)
  $('span').style.left = `${(a / len) * 100}%`
  $('span').style.width = `${Math.max(0.5, ((b - a) / len) * 100)}%`
  $('spanText').textContent = `${a.toFixed(2)} → ${(c.from + sourceSpan(c)).toFixed(2)} s${c.from + sourceSpan(c) > len + 0.05 ? ' · holds the last frame' : ''}`
}
function syncSourceVideo (t) {
  const c = cuts[sel]
  if (!c || !srcVideo.duration) return
  const inside = t >= c.start && t < c.end
  const s = inside ? sourceTime(c, t) : c.from
  if (Math.abs(srcVideo.currentTime - s) > 0.04) srcVideo.currentTime = Math.min(srcVideo.duration - 0.01, s)
}

// framing: drag the box on the source, or drag on the live picture; wheel zooms
let frameDrag = null
function startFrameDrag (e, invert) {
  const c = cuts[sel]
  if (!c) return
  e.preventDefault()
  setPlaying(false)
  frameDrag = { x: e.clientX, y: e.clientY, cx: c.x, cy: c.y, invert, snapshot: JSON.stringify({ cuts, sel }) }
}
$('window').addEventListener('mousedown', (e) => startFrameDrag(e, false))
$('frameDrag').addEventListener('mousedown', (e) => startFrameDrag(e, true))
addEventListener('mousemove', (e) => {
  if (!frameDrag) return
  const c = cuts[sel]
  const s = { width: srcVideo.videoWidth || compSize.width, height: srcVideo.videoHeight || compSize.height }
  const f = framing(c, compSize, s)
  let dx
  let dy
  if (frameDrag.invert) {
    // dragging the picture moves it under the frame: the window goes the other way
    const box = $('livebox').getBoundingClientRect()
    dx = -((e.clientX - frameDrag.x) / box.width) * f.width / Math.max(0.001, 1 - f.width)
    dy = -((e.clientY - frameDrag.y) / box.height) * f.height / Math.max(0.001, 1 - f.height)
  } else {
    dx = ((e.clientX - frameDrag.x) / srcVideo.clientWidth) / Math.max(0.001, 1 - f.width)
    dy = ((e.clientY - frameDrag.y) / srcVideo.clientHeight) / Math.max(0.001, 1 - f.height)
  }
  const next = cuts.slice()
  next[sel] = { ...c, x: Math.min(1, Math.max(0, frameDrag.cx + (1 - f.width > 0.001 ? dx : 0))), y: Math.min(1, Math.max(0, frameDrag.cy + (1 - f.height > 0.001 ? dy : 0))) }
  cuts = next
  frameDrag.changed = true
  intoSel()
  pushLive()
  drawWindow()
  inspect(true)
})
addEventListener('mouseup', () => {
  if (!frameDrag) return
  if (frameDrag.changed) { undoStack.push(frameDrag.snapshot); redoStack.length = 0; setDirty(true); inspect() }
  frameDrag = null
})
const wheelZoom = (e) => {
  const c = cuts[sel]
  if (!c) return
  e.preventDefault()
  const zoom = Math.min(4, Math.max(1, c.zoom * Math.exp(-e.deltaY * 0.0015)))
  setField('zoom', Math.round(zoom * 1000) / 1000, { merge: 'zoom' })
}
$('srcbox').addEventListener('wheel', wheelZoom, { passive: false })
$('frameDrag').addEventListener('wheel', wheelZoom, { passive: false })

// the strip: drag the window to choose which part of the clip plays
let spanDrag = null
$('strip').addEventListener('mousedown', (e) => {
  const c = cuts[sel]
  const s = sources[c?.source]
  if (!c || !s) return
  e.preventDefault()
  setPlaying(false)
  const r = $('strip').getBoundingClientRect()
  const at = ((e.clientX - r.left) / r.width) * s.duration
  const onSpan = e.target.closest('.span')
  const from = onSpan ? c.from : Math.max(0, at - sourceSpan(c) / 2)
  spanDrag = { x: e.clientX, from, len: s.duration, width: r.width, snapshot: JSON.stringify({ cuts, sel }) }
  if (!onSpan) applyFrom(from)
})
addEventListener('mousemove', (e) => {
  const c = cuts[sel]
  const s = sources[c?.source]
  if (c && s && $('strip').classList.contains('on')) {
    const r = $('strip').getBoundingClientRect()
    const hov = $('stripHover')
    const inside = e.clientY >= r.top && e.clientY <= r.bottom && e.clientX >= r.left && e.clientX <= r.right
    hov.style.display = inside && !spanDrag ? 'block' : 'none'
    if (inside) { hov.style.left = `${e.clientX - r.left}px`; hov.querySelector('b').textContent = `${(((e.clientX - r.left) / r.width) * s.duration).toFixed(2)} s` }
  }
  if (!spanDrag) return
  const from = spanDrag.from + ((e.clientX - spanDrag.x) / spanDrag.width) * spanDrag.len
  applyFrom(from)
})
addEventListener('mouseup', () => {
  if (!spanDrag) return
  if (spanDrag.changed) { undoStack.push(spanDrag.snapshot); redoStack.length = 0; setDirty(true); draw(); inspect() }
  spanDrag = null
})
function applyFrom (from) {
  const c = cuts[sel]
  const s = sources[c.source]
  const max = Math.max(0, s.duration - sourceSpan(c))
  const next = cuts.slice()
  next[sel] = { ...c, from: Math.round(Math.min(max, Math.max(0, from)) * 1000) / 1000 }
  cuts = next
  if (spanDrag) spanDrag.changed = true
  intoSel()
  pushLive()
  drawSpan()
  syncSourceVideo(now())
  inspect(true)
}

// ── inspector ─────────────────────────────────────────────────────────────
/** Sets one field of the selected cut; slider drags merge into one undo step */
let mergeKey = null
let mergeTimer = 0
function setField (key, value, { merge } = {}) {
  const c = cuts[sel]
  if (!c) return
  const next = cuts.slice()
  next[sel] = key.startsWith('light.') ? { ...c, light: { ...c.light, [key.slice(6)]: value } } : { ...c, [key]: value }
  const key2 = merge ? `${sel}:${merge}` : null
  const sameStep = key2 && key2 === mergeKey && performance.now() - mergeTimer < 900
  mergeKey = key2
  mergeTimer = performance.now()
  if (sameStep) { cuts = next; setDirty(true); intoSel(); pushLive(); drawWindow(); drawSpan(); inspect(true); return }
  commit(next, { rebuild: false })
  intoSel()
}

function inspect (valuesOnly = false) {
  const box = $('inspector')
  const c = cuts[sel]
  if (valuesOnly && c) {
    // keep the controls (and the slider being dragged); only refresh numbers
    box.querySelectorAll('[data-show]').forEach((el) => { el.textContent = show(el.dataset.show, c) })
    box.querySelectorAll('input[data-field]').forEach((el) => { if (document.activeElement !== el) el.value = valueOf(el.dataset.field, c) })
    return
  }
  if (!c) {
    box.innerHTML = `<p class="note">Select a cut on the timeline to choose its clip, the part that plays, its framing, speed and light. Drag a clip from the library to add one.</p>
      <div class="facts"><span>Cuts</span><b>${cuts.length}</b><span>Clips</span><b>${Object.keys(sources).length}</b><span>Footage</span><b>${fmt(cuts.reduce((a, x) => a + x.end - x.start, 0))}</b></div>
      <div class="keys"><kbd>space</kbd><span>Play / pause</span><kbd>← →</kbd><span>One frame (⇧ one second)</span><kbd>[ ]</kbd><span>Previous / next cut</span><kbd>S</kbd><span>Split at the playhead</span><kbd>⌫</kbd><span>Delete the cut (⇧ closes the gap)</span><kbd>⌘Z</kbd><span>Undo (⇧⌘Z redo)</span><kbd>⌘S</kbd><span>Save edit.json</span><kbd>Alt</kbd><span>Drag without snapping</span><kbd>⌘ wheel</kbd><span>Zoom the timeline</span></div>`
    return
  }
  const s = sources[c.source] ?? {}
  const options = Object.entries(sources).map(([id, x]) => `<option value="${id}"${id === c.source ? ' selected' : ''}>${x.name ?? id}</option>`).join('')
  const slider = (field, label, min, max, step) => `<div class="slider"><span>${label}</span><input type="range" data-field="${field}" min="${min}" max="${max}" step="${step}" value="${valueOf(field, c)}"><b data-show="${field}">${show(field, c)}</b></div>`
  box.innerHTML = `<h3><i style="background:${colorOf(c.source)}"></i>${s.name ?? c.source}</h3>
    <div class="facts"><span>On the timeline</span><b data-show="range">${show('range', c)}</b><span>Length</span><b data-show="length">${show('length', c)}</b><span>From the clip</span><b data-show="source">${show('source', c)}</b></div>
    <div class="field"><label>Clip</label><select data-select="source">${options}</select></div>
    <div class="field"><label>Starts at second</label><input type="number" data-field="from" min="0" step="0.05" value="${c.from}"></div>
    <div class="field"><label>Speed</label>${slider('speed', 'Speed', 0.25, 4, 0.05)}</div>
    <div class="field"><label>Framing · drag the box or the picture</label>${slider('zoom', 'Zoom', 1, 4, 0.01)}${slider('x', 'Left · right', 0, 1, 0.01)}${slider('y', 'Top · bottom', 0, 1, 0.01)}<div class="row"><button data-act="center">Center</button></div></div>
    <div class="field"><label>Light and color</label>${LIGHT_KEYS.map((k) => slider(`light.${k}`, LIGHT_LABELS[k], -1, 1, 0.01)).join('')}
      <div class="row"><button data-act="lightAll" title="Same light and color on every cut of this clip">To every cut of this clip</button><button data-act="lightReset">Reset</button></div></div>
    <div class="field"><label>Fade in from the cut before</label>${slider('fade', 'Fade', 0, 1.5, 0.05)}</div>
    <div class="field"><label>Note</label><input type="text" data-field="note" value="${(c.note ?? '').replace(/"/g, '&quot;')}" placeholder="What this cut is for"></div>
    <div class="row"><button data-act="play">▶ Play cut</button><button data-act="split">Split here</button></div>
    <div class="row"><button class="danger" data-act="delete">Delete</button><button class="danger" data-act="ripple" title="Delete and pull the later cuts back">Delete and close gap</button></div>
    <div class="row"><button data-act="close">Close</button></div>`
}
const valueOf = (field, c) => (field.startsWith('light.') ? c.light[field.slice(6)] : c[field] ?? '')
function show (field, c) {
  if (field === 'range') return `${fmt(c.start)} → ${fmt(c.end)}`
  if (field === 'length') return `${(c.end - c.start).toFixed(2)} s`
  if (field === 'source') return `${c.from.toFixed(2)} → ${(c.from + sourceSpan(c)).toFixed(2)} s`
  const v = Number(valueOf(field, c))
  if (field === 'speed') return `${v.toFixed(2)}×`
  if (field === 'zoom') return `${v.toFixed(2)}×`
  if (field === 'fade') return `${v.toFixed(2)} s`
  if (field === 'x' || field === 'y') return `${Math.round(v * 100)}%`
  return `${v > 0 ? '+' : ''}${Math.round(v * 100)}`
}
$('inspector').addEventListener('input', (e) => {
  const el = e.target
  if (el.dataset.field === 'note') return setField('note', el.value, { merge: 'note' })
  if (el.dataset.field) setField(el.dataset.field, Number(el.value), { merge: el.dataset.field })
})
$('inspector').addEventListener('change', (e) => {
  const el = e.target
  if (el.dataset.select === 'source') {
    commit(cuts.map((c, i) => (i === sel ? { ...c, source: el.value, from: 0 } : c)))
    library()
  }
})
$('inspector').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act
  const c = cuts[sel]
  if (!act || !c) return
  if (act === 'center') commit(cuts.map((x, i) => (i === sel ? { ...x, x: 0.5, y: 0.5, zoom: 1 } : x)))
  if (act === 'lightReset') commit(cuts.map((x, i) => (i === sel ? { ...x, light: normalizeCut({}).light } : x)))
  if (act === 'lightAll') {
    const n = cuts.filter((x) => x.source === c.source).length
    commit(cuts.map((x) => (x.source === c.source ? { ...x, light: { ...c.light } } : x)))
    toast(`Light and color on ${n} cut${n === 1 ? '' : 's'} of this clip`)
  }
  if (act === 'play') { seek(c.start); setPlaying(true) }
  if (act === 'split') splitHere()
  if (act === 'delete' || act === 'ripple') { commit(remove(cuts, sel, { ripple: act === 'ripple' }), { select: -1 }); library() }
  if (act === 'close') select(-1)
})

function splitHere () {
  const r = splitAt(cuts, now())
  if (r.index < 0) { toast('Put the playhead inside a cut, away from its edges'); return }
  commit(r.cuts, { select: r.index })
  toast('Cut split at the playhead')
}

// ── save and render ───────────────────────────────────────────────────────
async function save () {
  const r = await fetch('/@ambar/api/edit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edit: editNow() }) })
  const body = await r.json()
  if (!body.ok) { toast(`Could not save: ${body.error}`); return false }
  setDirty(false)
  toast('Saved edit.json · the previous one is in out/edit-history/')
  return true
}
async function render () {
  if (dirty && !(await save())) return
  const r = await (await fetch('/@ambar/api/render', { method: 'POST' })).json()
  if (!r.ok) { toast(r.error ?? 'Could not start the render'); return }
  $('render').disabled = true
  $('prog').classList.add('on')
  const poll = async () => {
    const j = await (await fetch('/@ambar/api/render', { cache: 'no-store' })).json()
    $('prog').querySelector('i').style.width = `${Math.round(j.progress * 100)}%`
    $('msg').textContent = j.message
    if (j.state === 'running') return setTimeout(poll, 600)
    $('render').disabled = false
    $('prog').classList.remove('on')
    if (j.state === 'done') $('msg').innerHTML = `Rendered · <a href="${j.output}" target="_blank">${j.output.replace(/^\//, '')}</a>`
    else $('msg').textContent = `Render failed: ${j.message}`
  }
  poll()
}
$('save').onclick = save
$('render').onclick = render
$('undo').onclick = () => restore(undoStack, redoStack)
$('redo').onclick = () => restore(redoStack, undoStack)
addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = '' } })

// ── transport and keys ────────────────────────────────────────────────────
$('play').onclick = () => setPlaying(!playing())
$('split').onclick = splitHere
$('libraryBtn').onclick = () => select(-1)
const jumpCut = (dir) => {
  const t = now()
  const edges = [...new Set(cuts.flatMap((c) => [c.start]))].sort((a, b) => a - b)
  const target = dir > 0 ? edges.find((x) => x > t + 0.01) : [...edges].reverse().find((x) => x < t - 0.01)
  if (target === undefined) return
  seek(target + 0.001)
  const i = cutIndexAt(cuts, target + 0.001)
  if (i >= 0) select(i)
}
$('prevCut').onclick = () => jumpCut(-1)
$('nextCut').onclick = () => jumpCut(1)
addEventListener('keydown', (e) => {
  if (e.target.matches('input[type=text], input[type=number], select')) return
  const mod = e.metaKey || e.ctrlKey
  const fps = comp?.fps ?? 30
  if (mod && e.code === 'KeyS') { e.preventDefault(); save(); return }
  if (mod && e.code === 'KeyZ' && (drag || frameDrag || spanDrag)) { e.preventDefault(); return }
  if (mod && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? restore(redoStack, undoStack) : restore(undoStack, redoStack); return }
  if (mod) return
  if (e.code === 'Space') { e.preventDefault(); setPlaying(!playing()) }
  if (e.code === 'ArrowLeft') { e.preventDefault(); setPlaying(false); seek(now() - (e.shiftKey ? 1 : 1 / fps)) }
  if (e.code === 'ArrowRight') { e.preventDefault(); setPlaying(false); seek(now() + (e.shiftKey ? 1 : 1 / fps)) }
  if (e.code === 'BracketLeft') jumpCut(-1)
  if (e.code === 'BracketRight') jumpCut(1)
  if (e.code === 'KeyS') splitHere()
  if (e.code === 'Home') seek(0)
  if (e.code === 'Escape') select(-1)
  if ((e.code === 'Backspace' || e.code === 'Delete') && sel >= 0) { e.preventDefault(); commit(remove(cuts, sel, { ripple: e.shiftKey }), { select: -1 }); library() }
})

// ── ÁMBAR in the corner: thinks while there are unsaved changes ───────────
;(function alive (ts) {
  const t = ts / 1000
  if (window.mascotaAmbar) {
    try { $('logo').innerHTML = window.mascotaAmbar({ x: 15, y: 16, R: 10, t, expression: dirty ? 'pensativa' : 'feliz', blink: (t % 4.2) < 0.13 ? 1 : 0, halo: false }) } catch {}
  }
  requestAnimationFrame(alive)
})(0)

load().then(() => requestAnimationFrame(loop)).catch((e) => { $('meta').textContent = `Could not load the project: ${e.message}` })
