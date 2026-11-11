# Launch spots: one continuous object, a camera that follows, many small sounds

The grammar of the best AI product launch films (studied frame by frame from five of them, 37–156 s each). Use it for
any launch clip, product teaser or "introducing X" piece. It is a way of working, not a look: keep the client's own
palette, type and imagery, and apply the moves below.

## What makes them feel expensive

1. **There are no cuts.** In five films a scene detector found zero hard cuts. Every new idea is a transformation of the
   thing already on screen. If you are about to crossfade two scenes, find the object they share and morph it instead.
2. **One object at a time, small, with air around it.** Cards, tiles, a prompt box, a list. They sit in a lot of empty
   space with soft shadows. Nothing fills the frame except the occasional full-bleed colour field.
3. **The colour lives in fields and tiles, not in the chrome.** A living gradient field (or brand photography) opens and
   closes the piece and sits behind the hero moments; the interface on top stays neutral (white or near-black cards).
4. **Text is short and is *typed* or *revealed*, never just faded.** Two cursor bars spread apart to reveal a word, a
   prompt box types itself with a caret, a checklist line gets a shimmer while "working" and a check when done.
5. **Motion is slow, steady and never bounces.** Cubic in-out for travels, cubic/expo out for arrivals, 0.6–1.2 s per
   move. No overshoot, no scale pulse, no beat-synced throbbing of the whole frame.
6. **The camera is always moving a little.** Drifting parallax between depths, gentle push-ins on the moment that
   matters, a lateral travel that follows where the data goes. Small numbers: 20–60 px, 1–3° of tilt, 2–8 % zoom.
7. **Sound is dense and quiet.** About 3–5 audible events per second, mostly short, crisp, high-mid (2–6 kHz) ticks and
   micro-textures tied to each appearance, each typed character group and each check, sitting *under* the music. Very few
   whooshes, no cartoon risers, no "boom" on every title.

## The moves (recipes)

### Shared-element morph (the core move)
The main card of the scene that leaves travels to where the main card of the next scene will settle, changing size and
corner radius on the way; the next card makes the same trip from the old card's box. Both move as one object while
their contents cross-dissolve inside it. Rules:
- Measure the target from the layout box (`offsetLeft/Top/Width/Height`, mapped through the scene transform), not from
  its animated box, so the morph lands where the card will *settle*.
- Apply the morph as an **outer** transform after the scene has drawn (prefix it to the element's own transform), and
  compute the translation so the *visual* centre lands on the path even when the element already has a transform.
- Measure with the camera transform removed, then apply the camera: `getBoundingClientRect` includes ancestors.
- Contents: old fades out in the second half (p 0.45→0.85), new fades in from p 0.3→0.8. Never draw an empty stand-in
  shape: an empty card travelling reads as a glitch.
- The next card must already be on screen when its scene starts (start its entrance at t≈0), or there is nothing to
  morph into.

### Point → object, object → point
A sentence collapses into a dot (words slide to the centre, shrink and blur), the dot grows into the first tile
(size 12 → full, radius 50 % → card radius, black → the tile's gradient). Use it to enter a list or a new section.

### Born out of the previous one
In a row or a list, each new item starts at the previous item's position and slides out to its own slot while it comes
into focus (blur 14 → 0). The row re-centres smoothly as it grows.

### Gather into one
Several tiles travel to the centre (outer ones first) and dissolve into a card that opens from a tile-sized square:
size and radius interpolate, a gradient fill turns into the card's neutral fill.

### Make room / pour back
The hero card slides aside and shrinks a little to make room for a list that flows in beside it; later the list items
fly back into the card (move to its centre, shrink, blur, fade) and the card takes the centre again.

### Organic blob wipe
A soft white (or dark) blob with a wobbling edge grows from a point until it covers the frame, revealing the next plane.
Use for the big chapter changes (into and out of the gradient field). Build it as a canvas path of 8–12 noisy radii or as
an SVG `feTurbulence`-displaced circle; grow its radius with cubic in-out over ~0.8 s.

### Cursor-bar reveal
Two thin vertical bars appear together at the centre, then spread apart; the word appears between them, left to right,
as they move. Reverse it to close: bars come together and the word disappears between them.

### Prompt box
A white rounded box on a colour field types its sentence with a caret; mentions become chips with a thumbnail. The send
button is pressed (one soft click) and the box becomes the next object.

### Working checklist
"Reading your …", "Matching …", "Applying …": the active line has a light shimmer moving through the text (a gradient
mask sweeping left to right), and gets a small check when done; a grid of tiles beside it reshuffles and changes content
as each step completes.

### Scatter / assemble
Items fly from (or to) scattered positions at different depths; deeper ones are smaller and slower (parallax), and the
camera drifts through them. Assembling a layout = each item travels to its slot on its own beat.

### Parallax drift around a word
A short word in the centre, images floating around it at 3–4 depths, all drifting slowly in the same direction at speeds
proportional to depth. The camera's small push makes it feel spatial.

## Camera

The camera must **frame what the narration is talking about**, not float. A camera that drifts between authored poses
("a little pan here, a little tilt there") reads as aimless, however smooth it is. Instead:
- Give every beat a list of **focus points**: `[time, what to frame, how much of the frame it fills]`. «What» is an
  element, a group of elements framed together, or a function that returns the element of the moment (the newest card,
  the row being confirmed, the step being approved). `null` frames the whole plate (statements, titles over a field).
- **Measure the focus live every frame** (with the camera transform removed) so the camera tracks objects while they
  move: it follows a card through a morph, a value across a list, the data from one node to the other.
- Fill is a fraction of the frame (0.35–0.85): a single row ≈ 0.4, a card ≈ 0.5, a card with its context ≈ 0.8. Clamp
  zoom (1.0–1.45) and clamp the pan so the plate always covers the frame.
- Start each move ~0.2 s before the word, travel with cubic in-out over ~0.9 s, and **chain moves**: each one starts
  from wherever the camera is when it begins. Interpolating from the previous *target* makes the camera jump whenever
  two focus points are closer than the travel time.
- If a focus disappears (its scene is gone), keep its last framing instead of snapping to the full plate.
- A slight lean into lateral travel (rotateY from the camera's own horizontal speed, ±2°) adds weight; constant tilts
  that do not come from movement do not.
- **Few moves.** One or two per beat at most, about one every 5–6 s over a spot, and only where framing adds meaning
  (the click, the document being read, the data flowing, the final number). Everything else stays wide. A camera that
  re-frames every element feels busy and cheap.
- **Fixed targets.** A focus must not switch to another element in the middle of a move (no «the newest card» or «the
  row being confirmed» targets): the target jumps and so does the camera.
- **Smooth the output.** Ease the rendered pose toward the target with a short lag (exponential, τ ≈ 0.2 s, frames in
  order) so nothing that jumps inside a scene can make the camera jump.
- Verify with a scene detector: camera moves must not show up as spikes in frame-to-frame change.

## Sound

- Budget about one light sound per appearance, per typed word group and per check. Space light sounds at least
  0.2–0.45 s apart; drop the ones that collide.
- Vary every repeat: pitch (±10–20 %), length (a short slice of the same sample for small touches), stereo position.
  The same sample at the same pitch 40 times reads as cheap.
- Keep them small and quiet under the music; reserve one or two slightly fuller sounds for the real milestones.
- Prefer a curated set of real, licensed interface sounds (or generated ones the user approved) over synthesized beeps;
  pure sine blips with a pitch glide read as birds.
- Let the user pick sounds in context: render the piece with effects only (no voice, no music), and isolate one sound type
  at a time when they cannot tell which one they dislike.

## Checklist before showing it

- Scene detector: no hard cuts unless intended; frame-to-frame change stays small everywhere.
- Every passage has two objects on screen or one object transforming; no empty frame, no empty stand-in shape.
- Nothing pulses, bounces or breathes with the beat.
- Waiting words are fully hidden (masks with enough travel: 135–150 %, glyph overhangs included).
- Extreme camera poses keep every element inside the frame.
- Effects-only render sounds varied and not crowded.
