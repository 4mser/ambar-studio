# Real footage and the editor

Use footage when a piece needs real video: phone clips, screen recordings that are already videos, b-roll. Graphics and titles still go in the composition, above the footage.

## Setup

1. Put the clips in `<project>/footage/` (mp4, mov, m4v, webm, mkv). Subfolders are fine.
2. In the scene, mount the layer in `setup` and draw it first in `render`:

```js
import { footage } from '/@ambar/runtime/footage.js'

video({
  async setup ({ stage }) { S.footage = await footage(stage) },
  render (t) {
    S.footage.render(t)
    const cut = S.footage.cutAt(t) // { source, start, end, … } or null
    // titles above, timed to the cut on screen or to narration cues
  }
})
```

3. `edit.json` next to `index.html` lists the cuts. The user edits it in `ambar edit <project>`; you can write it by hand.

```json
{
  "sources": { "pizarra": { "file": "footage/pizarra.mp4", "name": "La pizarra" } },
  "cuts": [
    { "source": "pizarra", "start": 2.4, "end": 5.1, "from": 3, "speed": 1, "zoom": 1.2, "x": 0.5, "y": 0.4, "light": { "brightness": 0.1, "warmth": 0.2 }, "fade": 0.3, "note": "the board" }
  ]
}
```

| Field | Meaning |
|---|---|
| `start`, `end` | Seconds on the composition's timeline |
| `from` | Second of the clip shown at `start` |
| `speed` | 0.1–8; the cut uses `(end − start) × speed` seconds of clip; past the clip's end the last frame holds |
| `zoom`, `x`, `y` | The clip covers the frame, then zooms (1–4) around `x`, `y` (0–1) |
| `light` | `brightness`, `contrast`, `saturation`, `warmth`, each −1…1 |
| `fade` | Seconds of dissolve from the cut before (only when the two touch) |

## Frames

`ambar footage <project>` extracts every clip to `footage/.frames/<id>/00001.jpg` at 30 fps (`"footage": { "fps": 24, "maxHeight": 1080 }` in `ambar.json` changes it) plus thumbnails for the editor. `render`, `check`, `studio` and `edit` run it, only for clips whose file changed. `footage/.frames/` is ignored by git.

## The editor

`ambar edit <project>` keeps running and opens a browser, like `ambar studio`: start it when the user wants to cut by hand. It shows the composition live, the clip of the selected cut with its framing box, an inspector (clip, start second, speed, zoom and position, light, fade, note) and a timeline with the sound (`out/mix.wav`, else the `music` of `ambar.json`), the narration cues and the cuts. Joints between touching cuts move both, edges trim, cuts reorder by dragging, clips drop from the library. Save writes `edit.json` (one line per cut) and keeps the previous one in `out/edit-history/`; Render runs `ambar render`.

## House rules

- Cut on the narration: a new clip starts with the line it illustrates (snap the joint to the cue), or on a beat of the music.
- Hold each clip at least 1.2 s unless it is a deliberate montage; 2–4 s reads best.
- One framing move per cut at most; prefer a slight zoom (1.05–1.2) to hide shaky edges over a big crop that softens the picture.
- Match light between cuts of the same clip with "To every cut of this clip"; a dark phone clip next to a bright one is the most common jarring cut.
- Titles over footage need contrast: a shade under the text (a gradient from the side the text sits on), never text straight on a busy picture.
- Ask before using clips that show people who did not agree to appear in a published piece.
