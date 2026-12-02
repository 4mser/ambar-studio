// AMBAR footage example: real video cut on a timeline. edit.json lists the
// cuts (written by `ambar edit`); footage() shows the right frame of the right
// source for any t, with its framing and light. Titles and graphics go above
// it, timed to the same cuts, so moving a cut in the editor moves its title.
import { video, $, css, span, rise, fadeUp } from '/@ambar/runtime/ambar.js'
import { footage } from '/@ambar/runtime/footage.js'
import { grain } from '/@ambar/runtime/fx.js'

const LINES = [
  ['REAL FOOTAGE', 'Cut real video<br>on a timeline.', 'Every frame of every clip, exact at any t.'],
  ['FRAMING', 'Zoom and position<br>per cut.', 'Drag the frame in the editor; the render follows.'],
  ['LIGHT', 'Brightness, contrast,<br>saturation, warmth.', 'Set per cut, or for every cut of a clip.'],
  ['SPEED', 'Slow it down,<br>speed it up.', 'A cut can use more or less of its source.'],
  ['AMBAR EDIT', 'Edit it. Render it.', 'ambar edit examples/footage']
]
const S = {}

video({
  width: 1920,
  height: 1080,
  duration: 16,

  async setup ({ stage }) {
    S.footage = await footage(stage, { width: 1920, height: 1080 })
  },

  render (t) {
    S.footage.render(t)
    // the text follows the cut on screen: one card per cut
    const cuts = S.footage.edit.cuts
    let i = cuts.findIndex((c) => t >= c.start && t < c.end)
    if (i < 0) i = t >= (cuts.at(-1)?.end ?? 0) ? cuts.length - 1 : 0
    const cut = cuts[i] ?? { start: 0, end: 16 }
    const line = LINES[Math.min(i, LINES.length - 1)]
    if (S.shown !== i) {
      S.shown = i
      $('#kicker').textContent = line[0]
      // one block per line, one span per word, so rise() staggers word by word
      $('#title').innerHTML = line[1].split('<br>').map((l) => `<div>${l.split(' ').map((w) => `<span class="w">${w}</span>`).join(' ')}</div>`).join('')
      S.words = [...$('#title').querySelectorAll('.w')]
      $('#sub').textContent = line[2]
    }
    const a = cut.start + 0.25
    const b = cut.end - 0.15
    rise(S.words, t, a, b, 0.06, 34)
    fadeUp($('#kicker'), t, a - 0.1, b)
    fadeUp($('#sub'), t, a + 0.45, b)
    css($('#shade'), { opacity: 0.35 + 0.65 * span(t, 0, 16, 0.6, 0.8) })
    $('#tag').textContent = `CUT ${i + 1}/${cuts.length} · ${cut.source ?? ''}`
    css($('#tag'), { opacity: span(t, 0.4, 15.6) })
    grain($('#grain'), t)
  }
})
