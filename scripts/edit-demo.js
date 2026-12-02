// Records the footage editor at work for the README: select a cut, move the
// joint between two cuts, choose the part of the clip that plays, warm up the
// light, drop a clip from the library and play. A drawn cursor shows every
// gesture. Writes docs/assets/edit.gif (and a still if asked).
//   node scripts/edit-demo.js   (also runs as part of npm run readme-assets)
import { join } from 'node:path'
import puppeteer from 'puppeteer'
import { loadProject } from '../src/lib/project.js'
import { edit } from '../src/commands/edit.js'
import { ROOT } from '../src/lib/server.js'
import { imageEncoder } from '../src/lib/ffmpeg.js'
import { done, step } from '../src/lib/log.js'

const ASSETS = join(ROOT, 'docs', 'assets')
const FPS = 12
const W = 1600
const H = 1000

export async function editDemo ({ gif = join(ASSETS, 'edit.gif'), still = null } = {}) {
  step('Edit demo', 'the footage editor on examples/footage')
  const project = loadProject(join(ROOT, 'examples', 'footage'))
  const editor = await edit(project, { open: false, keep: false, quiet: true, port: 0 })
  const browser = await puppeteer.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--hide-scrollbars'] })
  const page = await browser.newPage()
  await page.setViewport({ width: W, height: H })
  await page.goto(editor.url, { waitUntil: 'networkidle0', timeout: 60000 })
  await page.waitForFunction(() => document.getElementById('meta').textContent.includes('fps'), { timeout: 60000 })
  await page.evaluate(() => {
    // a visible cursor, and a card that follows it while a clip is dragged
    const c = document.createElement('div')
    c.id = 'demoCursor'
    c.innerHTML = '<svg width="26" height="30" viewBox="0 0 26 30"><path d="M2 2 L2 24 L8 18.5 L12.5 28 L16.5 26 L12 16.8 L20 16.8 Z" fill="#fff4e0" stroke="#0b0704" stroke-width="2" stroke-linejoin="round"/></svg>'
    Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: 99, pointerEvents: 'none', filter: 'drop-shadow(0 2px 6px rgba(0,0,0,.6))' })
    document.body.append(c)
    window.demoCursor = (x, y, press) => { c.style.transform = `translate(${x - 2}px, ${y - 2}px) scale(${press ? 0.88 : 1})` }
  })
  await new Promise((r) => setTimeout(r, 800))

  const encoder = imageEncoder([
    '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
    '-vf', 'scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle',
    '-loop', '0', gif
  ])
  let pos = { x: 800, y: 500 }
  let pressed = false
  const shoot = async (n = 1) => {
    for (let i = 0; i < n; i++) {
      await page.evaluate((p, d) => window.demoCursor(p.x, p.y, d), pos, pressed)
      await new Promise((r) => setTimeout(r, 30))
      await encoder.write(await page.screenshot({ type: 'png' }))
    }
  }
  const box = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })
  const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2)
  /** moves the cursor (and the real mouse) to x, y over n frames */
  const glide = async (x, y, n = 10) => {
    const from = { ...pos }
    for (let i = 1; i <= n; i++) {
      const k = ease(i / n)
      pos = { x: from.x + (x - from.x) * k, y: from.y + (y - from.y) * k }
      await page.mouse.move(pos.x, pos.y)
      await shoot()
    }
  }
  const press = async () => { pressed = true; await page.mouse.down(); await shoot(2) }
  const release = async () => { pressed = false; await page.mouse.up(); await shoot(2) }

  await shoot(8)
  // 1 · select the fractal cut
  let c = await box('.cut[data-i="1"]')
  await glide(c.x + c.w * 0.5, c.y + c.h * 0.55, 12)
  await press(); await release()
  await shoot(8)
  // 2 · move the joint between the first two cuts, there and back
  const j = await box('.joint[data-joint="0"]')
  await glide(j.x + j.w / 2, j.y + j.h / 2, 10)
  await press()
  await glide(j.x + j.w / 2 + 150, j.y + j.h / 2, 14)
  await shoot(4)
  await glide(j.x + j.w / 2 - 60, j.y + j.h / 2, 12)
  await release()
  await shoot(6)
  // 3 · choose the part of the clip that plays
  const s = await box('#span')
  await glide(s.x + s.w / 2, s.y + s.h / 2, 12)
  await press()
  await glide(s.x + s.w / 2 + 160, s.y + s.h / 2, 16)
  await release()
  await shoot(6)
  // 4 · warm the light up
  const warm = await box('input[data-field="light.warmth"]')
  const mid = warm.x + warm.w / 2
  await glide(mid, warm.y + warm.h / 2, 12)
  await press()
  await glide(warm.x + warm.w * 0.9, warm.y + warm.h / 2, 14)
  await release()
  await shoot(8)
  // 5 · back to the library and drop a clip on the last cut
  await page.keyboard.press('Escape')
  await shoot(6)
  const card = await box('.card[data-source="life"]')
  const target = await box('.cut[data-i="4"]')
  await glide(card.x + card.w / 2, card.y + card.h / 2, 12)
  pressed = true
  await shoot(2)
  await page.evaluate(() => {
    const el = document.querySelector('.card[data-source="life"]')
    window.demoDT = new DataTransfer()
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.demoDT }))
    const ghost = el.cloneNode(true)
    ghost.id = 'demoGhost'
    Object.assign(ghost.style, { position: 'fixed', width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px`, opacity: '.8', zIndex: 98, pointerEvents: 'none', left: '0', top: '0' })
    document.body.append(ghost)
  })
  const to = { x: target.x + target.w * 0.85, y: target.y + target.h / 2 }
  const from = { ...pos }
  for (let i = 1; i <= 18; i++) {
    const k = ease(i / 18)
    pos = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }
    await page.evaluate((p) => {
      const g = document.getElementById('demoGhost')
      g.style.transform = `translate(${p.x - g.offsetWidth / 2}px, ${p.y - g.offsetHeight / 2}px)`
      const over = document.elementsFromPoint(p.x, p.y).find((e) => e.closest?.('#timeline'))
      if (over) over.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.demoDT, clientX: p.x, clientY: p.y }))
    }, pos)
    await shoot()
  }
  await page.evaluate((p) => {
    document.getElementById('demoGhost').remove()
    const over = document.elementsFromPoint(p.x, p.y).find((e) => e.closest?.('.cut'))
    over.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.demoDT, clientX: p.x, clientY: p.y }))
    document.querySelector('.card[data-source="life"]').dispatchEvent(new DragEvent('dragend', { bubbles: true }))
  }, pos)
  pressed = false
  await shoot(10)
  // 6 · play from the start of the second cut
  await page.evaluate(() => { document.querySelector('[data-act="close"]')?.click() })
  c = await box('#play')
  await glide(c.x + c.w / 2, c.y + c.h / 2, 12)
  await page.evaluate(() => { const s = document.getElementById('sound'); s.muted = true; s.currentTime = 2.2 })
  await press(); await release()
  await shoot(30)
  await page.keyboard.press('Space')
  await shoot(4)
  if (still) await page.screenshot({ path: still })
  await encoder.end()
  await browser.close()
  await editor.close()
  done('Edit demo', 'docs/assets/edit.gif')
}

if (import.meta.url === `file://${process.argv[1]}`) await editDemo()
