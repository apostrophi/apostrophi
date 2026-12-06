# Cantilever

An isometric marble puzzle in five monuments, built as a prototype for
[Tango](https://github.com/heyadam/tango). Turn the brass cranks and slide the dotted
stone blocks until the marble's path lines up. Sometimes it lines up only from where
you are looking. Then release the marble and watch it run to the crown.

| Chapter | Monument           | What it asks                                              |
| ------- | ------------------ | --------------------------------------------------------- |
| I       | The Aqueduct       | Turn the viaduct and slide the lower gate into line       |
| II      | The Penrose Sluice | Raise a monolith until perspective joins two towers       |
| III     | Clockwork Spire    | Ring a chime plate to raise a span, then align the altar  |
| IV      | The Echo Cascade   | Pass through a doorway to wake the lower bridge           |
| V       | Impossible Crown   | Two impossible crossings, a portal and a chime span       |

## What is here

- `Cantilever.tango/`: the Tango document. One iPhone screen (402 × 874) holds the
  Monument view, the chapter pill, the hint, sound and reset buttons, the release
  button and the victory card. It also carries a copy of the extension.
- `Cantilever.tangoextension/`: the extension the document uses.
  - **Cantilever Engine** (patch): runs the game every frame. Touches come in from an
    Interaction on the Monument and the buttons' taps come in as pulses. The scene,
    the chrome's words and colors, and sounds and haptics go out.
  - **Monument** (view): draws the engine's scene: blocks, mechanisms, the marble,
    water and light.
- `src/`: the source both are made from. `chapters.js` (levels and palettes), `sim.js`
  (the marble and mechanisms), `camera.js` (the isometric projection), `engine.js`
  (the patch) and `view.js` (the drawing).
- `scripts/build.mjs`: writes the extension and the document from `src/`.
- `test/`: runs the generated scripts the way Tango runs them. A vendored copy of
  Tango's canvas recorder is in `test/fixtures/tango-canvas.js` (MIT).
- `preview/`: a browser page that hosts the same scripts, for looking without a Mac.

## Play it in Tango

1. Open `Cantilever.tango` in Tango.
2. The bar above the graph offers to install the extension the document carries.
   Accept it. You can also open `Cantilever.tangoextension` from the Finder.
3. Play in the Viewer. Tap or drag a dotted crank or block to turn or slide it, then
   press **Release Marble**.

To work on the extension and see changes as you save, use **Link Folder for
Development…** in the Extensions window (Option-Command-E) and pick
`Cantilever.tangoextension`.

### On an iPhone

Tango's iPhone player does not run extensions yet. A document's extensions are kept
for their ports, and they compute and draw nothing. **Play on iPhone** therefore
shows the chrome over an empty Monument until Tango's player supports extensions.
Until then, play in the Mac's Viewer.

## Build and test

Node 22 or later. Nothing to install.

```sh
node scripts/build.mjs          # write the extension and the document from src/
node scripts/build.mjs --check  # fail if they are out of date
node --test test/*.test.mjs
```

The tests check these things:

- Each chapter is unsolved at the start and is won once solved.
- The game can be played to the end with taps alone.
- Sliders follow a drag along their rails.
- A drawing stays within Tango's limit of 20,000 steps.
- The manifest only uses what Tango accepts.

## Preview in a browser

Serve this folder and open `preview/index.html`. The engine and the Monument view are
the generated scripts. The buttons and labels are redrawn in HTML.

```sh
python3 -m http.server --directory . 8000   # then open http://localhost:8000/preview/
```

`node scripts/preview-shots.mjs <folder>` takes pictures of every chapter with
Playwright. Playwright is not a dependency of this repository.
