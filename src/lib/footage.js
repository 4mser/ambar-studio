// Footage on disk: reads a project's edit.json, extracts every source's frames
// (footage/.frames/<id>/00001.jpg, 30 fps unless ambar.json sets footage.fps) and a strip
// of small thumbnails for the editor, and keeps an index so nothing is
// extracted twice. Also finds the video files a project can use and draws the
// waveform of its sound for the editor's timeline.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { execFileSync } from 'node:child_process'
import { run } from './ffmpeg.js'
import { done, step, warn } from './log.js'

export const VIDEO_EXT = ['.mp4', '.mov', '.m4v', '.webm', '.mkv']
const THUMB_FPS = 2
const THUMB_WIDTH = 192

export const editPath = (project) => join(project.dir, 'edit.json')
export const framesDir = (project) => join(project.dir, 'footage', '.frames')

export function readEdit (project) {
  const file = editPath(project)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

/** Duration, size and frame rate of a video file */
export function probe (file) {
  const out = execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,r_frame_rate:format=duration', '-of', 'json', file
  ]).toString()
  const info = JSON.parse(out)
  const s = info.streams?.[0] ?? {}
  const [n, d] = String(s.r_frame_rate ?? '30/1').split('/').map(Number)
  return { width: s.width, height: s.height, fps: d ? n / d : 30, duration: Number(info.format?.duration ?? 0) }
}

/** Every video file under footage/ (and any file a source names), as { id, file, name } */
export function listVideos (project) {
  const root = join(project.dir, 'footage')
  const found = []
  const walk = (dir) => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      if (name.startsWith('.')) continue
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (VIDEO_EXT.includes(extname(name).toLowerCase())) found.push(relative(project.dir, full))
    }
  }
  walk(root)
  return found.sort()
}

/** A stable source id for a file name: "Clip 03 (final).mp4" → "clip-03-final" */
export function idFor (file, taken = {}) {
  const base = basename(file, extname(file)).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'clip'
  let id = base
  for (let k = 2; taken[id] && taken[id].file !== file; k++) id = `${base}-${k}`
  return id
}

/** Sources of the edit plus every video in footage/ that is not one yet */
export function allSources (project, edit = readEdit(project) ?? {}) {
  const sources = { ...(edit.sources ?? {}) }
  const known = new Set(Object.values(sources).map((s) => s.file))
  for (const file of listVideos(project)) {
    if (known.has(file)) continue
    const id = idFor(file, sources)
    sources[id] = { file, name: basename(file, extname(file)) }
  }
  return sources
}

/**
 * Extracts frames and thumbnails for every source whose file changed since
 * the last run, at the source's own size up to `maxHeight` (1440 px keeps a
 * 1080p frame sharp at 1.3× zoom). Returns the index.
 */
export async function extractFootage (project, { sources, fps = project.config?.footage?.fps ?? 30, maxHeight = project.config?.footage?.maxHeight ?? 1440, quiet = false, lenient = false } = {}) {
  sources = sources ?? allSources(project)
  const dir = framesDir(project)
  mkdirSync(dir, { recursive: true })
  const indexFile = join(dir, 'index.json')
  const index = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, 'utf8')) : {}
  let changed = false
  for (const [id, source] of Object.entries(sources)) {
    const file = resolve(project.dir, source.file)
    if (!file.startsWith(project.dir + sep) && lenient) { if (!quiet) warn(`Source "${id}" is outside the project: skipped`); continue }
    if (!file.startsWith(project.dir + sep)) throw new Error(`Source "${id}" points outside the project (${source.file}): copy the clip into footage/`)
    if (!existsSync(file)) {
      // the editor still opens so the cut can be fixed; a render must not go on without it
      if (lenient) { if (!quiet) warn(`Source "${id}" points to ${source.file}, which does not exist`); continue }
      throw new Error(`Source "${id}" points to ${source.file}, which does not exist`)
    }
    const mtime = statSync(file).mtimeMs
    const have = index[id]
    if (have && have.mtime === mtime && have.file === source.file && have.fps === fps && have.target === maxHeight) continue
    const meta = probe(file)
    const out = join(dir, id)
    rmSync(out, { recursive: true, force: true })
    mkdirSync(join(out, 'thumbs'), { recursive: true })
    const height = Math.min(meta.height, maxHeight) & ~1
    if (!quiet) step('Footage', `${id} · ${meta.duration.toFixed(1)} s → ${fps} fps · ${height}p`)
    await run(['-i', file, '-vf', `fps=${fps},scale=-2:${height}:flags=lanczos`, '-q:v', '3', join(out, '%05d.jpg')])
    await run(['-i', file, '-vf', `fps=${THUMB_FPS},scale=${THUMB_WIDTH}:-2`, '-q:v', '6', join(out, 'thumbs', '%04d.jpg')])
    const frames = readdirSync(out).filter((n) => n.endsWith('.jpg')).length
    const thumbs = readdirSync(join(out, 'thumbs')).length
    index[id] = { file: source.file, mtime, fps, frames, thumbs, thumbFps: THUMB_FPS, width: meta.width, height: meta.height, duration: frames / fps, target: maxHeight }
    changed = true
  }
  // frames of a source whose file is gone are dropped; other ids stay (the editor's library)
  for (const [id, meta] of Object.entries(index)) {
    if (!existsSync(resolve(project.dir, meta.file))) { rmSync(join(dir, id), { recursive: true, force: true }); delete index[id]; changed = true }
  }
  if (changed) {
    writeFileSync(indexFile, JSON.stringify(index, null, 1))
    if (!quiet) done('Footage', `${Object.keys(index).length} sources in ${relative(process.cwd(), dir)}`)
  }
  return index
}

/** Peaks of an audio file, `perSecond` values in [0, 1] per second (up to 600 s), for drawing a waveform */
export function peaks (file, perSecond = 40) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-t', '600', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], { maxBuffer: 1 << 30 })
  const samples = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2))
  const width = Math.max(1, Math.floor(8000 / perSecond))
  const n = Math.ceil(samples.length / width)
  const out = []
  for (let i = 0; i < n; i++) {
    let m = 0
    for (let k = i * width; k < Math.min(samples.length, (i + 1) * width); k++) m = Math.max(m, Math.abs(samples[k]))
    out.push(Math.round((m / 32768) * 1000) / 1000)
  }
  return { peaks: out, duration: samples.length / 8000 }
}

/** Extracts footage if the project has an edit list; a no-op otherwise */
export async function prepareFootage (project, options = {}) {
  const edit = readEdit(project)
  if (!edit) return null
  return extractFootage(project, { sources: edit.sources ?? {}, ...options })
}

/** edit.json as people read it in a diff: one line per source and per cut */
export function formatEdit ({ sources = {}, cuts = [] }) {
  const line = (v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${line(x)}`).join(', ')} }`
    : JSON.stringify(v))
  const src = Object.entries(sources).map(([id, s]) => `    ${JSON.stringify(id)}: ${line(s)}`).join(',\n')
  const list = cuts.map((c) => `    ${line(c)}`).join(',\n')
  return `{\n  "sources": {\n${src}\n  },\n  "cuts": [\n${list}\n  ]\n}\n`
}
