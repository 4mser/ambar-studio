// ambar edit: the footage editor. Serves the project with a small API and
// opens studio/edit.html: the composition live on the left, the source video
// in the middle, an inspector on the right and a timeline with the sound, the
// narration cues and every cut. Saving writes edit.json (the previous one is
// kept in out/edit-history/); Render runs `ambar render` and shows progress.
import { spawn } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { serve, ROOT } from '../lib/server.js'
import { allSources, editPath, extractFootage, formatEdit, peaks, readEdit } from '../lib/footage.js'
import { amber, dim } from '../lib/log.js'

const json = (res, body, code = 200) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const readBody = (req) => new Promise((ok, fail) => {
  let text = ''
  req.on('data', (chunk) => { text += chunk; if (text.length > 8e6) req.destroy() })
  req.on('end', () => { try { ok(JSON.parse(text || '{}')) } catch (e) { fail(e) } })
  req.on('error', fail)
})

const AUDIO = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg' }

/** Streams a file with Range support (audio and video elements seek with it) */
function send (req, res, file, type) {
  const size = statSync(file).size
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/)
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (start >= size || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${size}` })
      return res.end()
    }
    res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1, 'accept-ranges': 'bytes', 'cache-control': 'no-store' })
    return createReadStream(file, { start, end }).pipe(res)
  }
  res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes', 'cache-control': 'no-store' })
  createReadStream(file).pipe(res)
}

/** The sound the timeline shows: the rendered mix, or else the music track */
function soundFile (project) {
  const mix = join(project.outDir, 'mix.wav')
  if (existsSync(mix)) return mix
  const music = project.config.music?.file
  if (!music) return null
  const file = music.startsWith('@ambar/') ? join(ROOT, music.slice('@ambar/'.length)) : resolve(project.dir, music)
  return existsSync(file) ? file : null
}

/** Starts the editor; with keep: false it returns { url, close } instead of serving until interrupted */
export async function edit (project, { port = 4748, open = true, keep = true, quiet = false } = {}) {
  // every video in footage/ is in the library from the start
  let index = await extractFootage(project, { sources: allSources(project), quiet, lenient: true })
  let wave = null
  const job = { state: 'idle', progress: 0, message: '', output: null }

  let bound = 0
  const api = async (req, res, url) => {
    const path = url.pathname
    if (!path.startsWith('/@ambar/api/')) return false
    // only this editor's own page: any other site open in the browser (or a
    // DNS-rebound name) must not read the project, rewrite edit.json or render
    const hosts = [`127.0.0.1:${bound}`, `localhost:${bound}`]
    const origin = req.headers.origin
    if (!hosts.includes(req.headers.host) || (origin && !hosts.some((h) => origin === `http://${h}`))) return json(res, { error: 'forbidden' }, 403), true
    if (req.method === 'POST' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, { error: 'expected application/json' }, 415), true

    if (path === '/@ambar/api/edit' && req.method === 'GET') {
      const saved = readEdit(project) ?? { sources: {}, cuts: [] }
      const sources = allSources(project, saved)
      index = await extractFootage(project, { sources, quiet: true, lenient: true })
      const sound = soundFile(project)
      if (sound && (!wave || wave.file !== sound || wave.mtime !== statSync(sound).mtimeMs)) {
        wave = { file: sound, mtime: statSync(sound).mtimeMs, ...peaks(sound) }
      }
      let cues = {}
      const timings = join(project.voiceDir, 'timings.json')
      if (existsSync(timings)) cues = JSON.parse(readFileSync(timings, 'utf8')).cues ?? {}
      const lines = Object.fromEntries((project.config.lines ?? []).map((l) => [l.id, l.text]))
      json(res, {
        name: project.name,
        title: project.config.title || project.name,
        entry: project.entry,
        edit: saved,
        sources: Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, { ...s, ...(index[id] ?? {}), missing: !existsSync(resolve(project.dir, s.file)) }])),
        sound: sound ? { url: '/@ambar/api/sound', peaks: wave.peaks, duration: wave.duration, mix: sound.endsWith('mix.wav') } : null,
        cues: Object.fromEntries(Object.entries(cues).map(([id, c]) => [id, { ...c, text: lines[id] ?? id }]))
      })
      return true
    }

    if (path === '/@ambar/api/edit' && req.method === 'POST') {
      const body = await readBody(req)
      if (!body.edit || !Array.isArray(body.edit.cuts)) return json(res, { error: 'expected { edit: { sources, cuts } }' }, 400), true
      const used = new Set(body.edit.cuts.map((c) => c.source))
      // a source is a file inside the project; anything else is dropped
      const inside = (file) => typeof file === 'string' && resolve(project.dir, file).startsWith(project.dir + sep)
      const given = Object.fromEntries(Object.entries(body.edit.sources ?? {}).filter(([, s]) => inside(s?.file)))
      const all = allSources(project, { ...body.edit, sources: given })
      const sources = Object.fromEntries(Object.entries(all).filter(([id]) => used.has(id)).map(([id, s]) => [id, { file: s.file, name: s.name }]))
      const file = editPath(project)
      if (existsSync(file)) {
        const history = join(project.outDir, 'edit-history')
        mkdirSync(history, { recursive: true })
        copyFileSync(file, join(history, `edit-${new Date().toISOString().replace(/[:.]/g, '-')}.json`))
      }
      writeFileSync(file, formatEdit({ sources, cuts: body.edit.cuts }))
      json(res, { ok: true })
      return true
    }

    if (path === '/@ambar/api/sound') {
      const sound = soundFile(project)
      if (!sound) { res.writeHead(404); res.end(); return true }
      send(req, res, sound, AUDIO[extname(sound).toLowerCase()] ?? 'application/octet-stream')
      return true
    }

    if (path.startsWith('/@ambar/api/source/')) {
      const id = decodeURIComponent(path.split('/').pop())
      const source = allSources(project)[id] ?? readEdit(project)?.sources?.[id]
      const file = source && resolve(project.dir, source.file)
      if (!file || !file.startsWith(project.dir + sep) || !existsSync(file)) { res.writeHead(404); res.end(); return true }
      send(req, res, file, 'video/mp4')
      return true
    }

    if (path === '/@ambar/api/render' && req.method === 'POST') {
      if (job.state === 'running') return json(res, { ok: false, error: 'already rendering' }), true
      Object.assign(job, { state: 'running', progress: 0, message: 'Starting…', output: null })
      const child = spawn(process.execPath, [join(ROOT, 'bin/ambar.js'), 'render', join(project.dir, project.entry)], { env: { ...process.env, AMBAR_PROGRESS: '1', NO_COLOR: '1' } })
      let tail = ''
      const read = (chunk) => {
        const text = String(chunk)
        tail = (tail + text).slice(-600)
        for (const line of text.split('\n')) {
          const m = line.match(/^@progress (\w+) (\d+)\/(\d+)/)
          if (m) { job.progress = Number(m[2]) / Number(m[3]); job.message = `Rendering ${m[1]}` } else if (line.trim() && !line.startsWith('@')) job.message = line.replace(/^[◆✓!✗]\s*/, '').trim()
        }
      }
      child.stdout.on('data', read)
      child.stderr.on('data', read)
      child.on('close', (code) => {
        if (code === 0) Object.assign(job, { state: 'done', progress: 1, message: 'Rendered', output: project.output.replace(project.dir, '') })
        else Object.assign(job, { state: 'error', message: tail.trim().split('\n').pop() || `render exited with ${code}` })
      })
      json(res, { ok: true })
      return true
    }
    if (path === '/@ambar/api/render') return json(res, job), true

    json(res, { error: 'unknown route' }, 404)
    return true
  }

  let server
  try {
    server = await serve(project.dir, { port, api })
  } catch {
    server = await serve(project.dir, { api })
  }
  bound = server.port
  const url = `${server.url}/@ambar/studio/edit.html?entry=${encodeURIComponent(project.entry)}`
  if (!keep) return { url, close: server.close }
  if (!quiet) console.log(`\n  ${amber('◆ AMBAR Edit')}  ${url}`)
  console.log(`  ${dim('space play · ←/→ frame · S split · ⌫ delete · ⌘Z undo · ⌘S save · ctrl+c to stop')}\n`)
  if (open && process.platform === 'darwin') spawn('open', [url], { stdio: 'ignore', detached: true }).unref()
  if (open && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref()
  if (open && process.platform === 'linux') spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref()
  await new Promise(() => {})
}
