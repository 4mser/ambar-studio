// Footage: the edit math the render and the editor share, and edit.json on disk.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeEdit, normalizeCut, cutIndexAt, sourceTime, frameOf, lightFilter, framing,
  splitAt, moveJoint, trimEdge, reorder, runOf, place, remove
} from '../runtime/footage.js'
import { formatEdit, idFor } from '../src/lib/footage.js'

const cut = (source, start, end, more = {}) => normalizeCut({ source, start, end, ...more })
const three = () => [cut('a', 0, 2), cut('b', 2, 5, { from: 1 }), cut('c', 5, 6)]

test('normalizeEdit fills defaults, sorts and drops empty cuts', () => {
  const e = normalizeEdit({ cuts: [{ source: 'b', start: 2, end: 3 }, { source: 'a', start: 0, end: 1, zoom: 9 }, { source: 'c', start: 4, end: 4 }] })
  assert.deepEqual(e.cuts.map((c) => c.source), ['a', 'b'])
  assert.equal(e.cuts[0].zoom, 4)
  assert.deepEqual(e.cuts[1].light, { brightness: 0, contrast: 0, saturation: 0, warmth: 0 })
})

test('the cut at t and the source frame it shows', () => {
  const cuts = three()
  assert.equal(cutIndexAt(cuts, 0), 0)
  assert.equal(cutIndexAt(cuts, 2), 1)
  assert.equal(cutIndexAt(cuts, 6), -1)
  assert.equal(sourceTime(cuts[1], 3), 2)
  assert.equal(frameOf(0, 30, 240), 1)
  assert.equal(frameOf(1, 30, 240), 31)
  assert.equal(frameOf(99, 30, 240), 240) // holds the last frame
})

test('lightFilter is none at rest and grows with each value', () => {
  assert.equal(lightFilter({}), 'none')
  assert.match(lightFilter({ brightness: 0.5 }), /brightness\(1\.300\)/)
  assert.match(lightFilter({ warmth: 1 }), /sepia/)
})

test('framing: covers the frame and zooms around (x, y)', () => {
  const f = framing(cut('a', 0, 1), { width: 1920, height: 1080 }, { width: 1920, height: 1080 })
  assert.deepEqual(f, { left: 0, top: 0, width: 1, height: 1 })
  const z = framing(cut('a', 0, 1, { zoom: 2, x: 1, y: 0 }), { width: 1920, height: 1080 }, { width: 1920, height: 1080 })
  assert.equal(z.width, 0.5)
  assert.equal(z.left, 0.5)
  assert.equal(z.top, 0)
  // a vertical frame from landscape footage shows a narrow column
  const v = framing(cut('a', 0, 1), { width: 1080, height: 1920 }, { width: 1920, height: 1080 })
  assert.ok(v.width < 0.33 && v.height === 1)
})

test('splitAt continues the source in the second half', () => {
  const { cuts, index } = splitAt(three(), 3)
  assert.equal(index, 2)
  assert.equal(cuts.length, 4)
  assert.equal(cuts[1].end, 3)
  assert.equal(cuts[2].start, 3)
  assert.equal(cuts[2].from, 2)
  assert.equal(splitAt(three(), 1.95).index, -1) // too close to an edge
})

test('moveJoint keeps the total and the moment the next cut shows', () => {
  const cuts = moveJoint(three(), 0, 3)
  assert.equal(cuts[0].end, 3)
  assert.equal(cuts[1].start, 3)
  assert.equal(cuts[1].end, 5)
  assert.equal(cuts[1].from, 2)
  assert.equal(moveJoint(three(), 0, 99)[0].end, 4.8) // stops short of the next end
})

test('trimEdge never crosses a neighbour or the start of the source', () => {
  const cuts = [cut('a', 1, 2), cut('b', 4, 5, { from: 1 })]
  assert.equal(trimEdge(cuts, 0, 'end', 9)[0].end, 4)
  assert.equal(trimEdge(cuts, 1, 'start', 0)[1].start, 3) // only 1 s of source before
  assert.equal(trimEdge(cuts, 1, 'start', 0)[1].from, 0)
})

test('reorder swaps cuts inside a run; each keeps its length', () => {
  const cuts = reorder(three(), 0, 2)
  assert.deepEqual(cuts.map((c) => c.source), ['b', 'c', 'a'])
  assert.deepEqual(cuts.map((c) => [c.start, c.end]), [[0, 3], [3, 4], [4, 6]])
  assert.deepEqual(runOf([cut('a', 0, 1), cut('b', 2, 3)], 0), [0, 0])
})

test('place replaces, splits, or adds a cut on empty time', () => {
  const replaced = place(three(), 'z', 1)
  assert.equal(replaced.cuts[0].source, 'z')
  const after = place(three(), 'z', 3.5, { where: 'after' })
  assert.deepEqual(after.cuts.map((c) => c.source), ['a', 'b', 'z', 'c'])
  assert.equal(after.cuts[2].start, 3.5)
  const added = place([cut('a', 0, 1), cut('b', 2, 3)], 'z', 1, { length: 3 })
  assert.equal(added.index, 1)
  assert.equal(added.cuts[1].end, 2) // stops at the next cut
})

test('remove leaves a gap or closes it', () => {
  assert.deepEqual(remove(three(), 1).map((c) => c.start), [0, 5])
  assert.deepEqual(remove(three(), 1, { ripple: true }).map((c) => [c.start, c.end]), [[0, 2], [2, 3]])
})

test('formatEdit writes one line per cut and reads back the same', () => {
  const edit = { sources: { a: { file: 'footage/a.mp4', name: 'A } "quoted"' } }, cuts: [cut('a', 0, 1, { note: 'x' })] }
  const text = formatEdit(edit)
  assert.deepEqual(JSON.parse(text), edit)
  assert.equal(text.split('\n').filter((l) => l.includes('"source"')).length, 1)
})

test('idFor makes stable ids from file names', () => {
  assert.equal(idFor('footage/Clip 03 (final).mp4'), 'clip-03-final')
  assert.equal(idFor('footage/Río.mov'), 'rio')
  assert.equal(idFor('footage/b/clip.mp4', { clip: { file: 'footage/a/clip.mp4' } }), 'clip-2')
})

test('moveJoint never starts a cut before its clip, so dragging back restores it', () => {
  const base = [cut('a', 0, 2), cut('b', 2, 4)]
  const left = moveJoint(base, 0, 1)
  assert.equal(left[0].end, 2) // b has no clip before second 0
  const right = moveJoint(base, 0, 3)
  assert.deepEqual(moveJoint(right, 0, 2)[1], base[1])
})

test('overlapping cuts: trimming an end and closing a gap behave', () => {
  const over = [cut('a', 0, 3), cut('b', 1, 4)]
  assert.equal(trimEdge(over, 0, 'end', 2.5)[0].end, 2.5) // used to jump back to 1
  assert.equal(trimEdge(over, 0, 'end', 3.5)[0].end, 3)
  const r = remove([cut('a', 0, 2), cut('b', 1, 3), cut('c', 3, 5)], 0, { ripple: true })
  assert.deepEqual(r.map((c) => [c.start, c.end]), [[1, 3], [3, 5]]) // nothing was empty
})

test('place does not carry the old note, keeps the fade, and stops at max', () => {
  const cuts = [cut('a', 0, 4, { note: 'old', fade: 0.5 })]
  const before = place(cuts, 'z', 2, { where: 'before' }).cuts
  assert.equal(before[0].note, undefined)
  assert.equal(before[0].fade, 0.5)
  assert.equal(place(cuts, 'z', 2, { where: 'after' }).cuts[1].note, undefined)
  assert.equal(place(cuts, 'z', 9, { max: 10 }).cuts[1].end, 10)
})

test('normalizeCut ignores values that are not numbers', () => {
  const c = normalizeCut({ source: 'a', start: 0, end: 1, speed: 'fast', zoom: null, from: 'x' })
  assert.equal(c.speed, 1)
  assert.equal(c.zoom, 1)
  assert.equal(c.from, 0)
})
