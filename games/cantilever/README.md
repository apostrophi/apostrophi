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

- `Cantilever.tango/`: the Tango document, a single `document.json`. It uses only
  what Tango has built in, with no extension:
  - **Five scene views**, one a chapter, inside a full-screen **Stage** view. Each is
    Tango's 3D view (drawn by Metal), made of boxes, cylinders, cones, tori and a
    sphere for the marble. Only the current chapter's scene is visible.
  - **Cantilever Engine**, a JavaScript patch stored in the document. It runs the game
    every frame. Touches come in from an Interaction on the Stage and the buttons' taps
    come in as pulses. Out go which scene is visible, where the moving stones, the
    marble and the crown stand, the chrome's words and colors, and sounds and haptics.
  - The chrome: the chapter pill, the hint, sound and reset buttons, the subtitle, the
    release button, the progress dots and the victory card.
- `src/`: the source. `chapters.js` (levels and palettes), `sim.js` (the marble and
  mechanisms), `camera.js` (the isometric projection used for touch), `scene.js` (the
  objects of each monument and where to put them for Tango's camera) and `engine.js`
  (the patch).
- `scripts/build.mjs`: writes the document. `scripts/document.mjs` makes it, and
  `scripts/tango.mjs` is a port of Tango's scene math and shading that the build uses to
  choose colors and the tests use to check the picture.
- `test/`: runs the engine as Tango runs a JavaScript patch (`test/harness.mjs`) and
  checks what the scene views show.
- `preview/`: a browser preview that runs the document's engine patch and draws its
  scene views with WebGL (see below). `scripts/preview-shots.mjs` takes pictures of it.

## How it is drawn

The original is an orthographic view down the (1, 1, 1) diagonal. Tango's scene camera
has perspective only, with a field of view of at least 5 degrees, so the camera stands
far away (about 81 units) at that diagonal. What remains of the perspective is undone
object by object (`correct` in `src/scene.js`): each object is moved toward the line of
sight, scaled and turned a little so the camera shows it where the orthographic view
would. No object is longer than 1.25 units, so the correction holds within each one.
Because each object is corrected on its own, neighbours that meet in the monument end up
a hair apart in 3D. So every box is extended by 0.03 units on its sides that face away
from the eye (cylinders and cones on their flat ends): the extension tucks inside the
neighbour and the faces the eye sees do not move. Thin pieces laid on a face (doorways,
sills, pips, rails, the chime plate) are not extended, and they are corrected about
their host block's center so they keep standing proud of it.
Objects that never move are stored in the document already placed. The engine places
the moving ones every frame through numbered outputs (`slot12_x` and so on) cabled into
every chapter's scene. Ports that would hardly change are left uncabled.

Each palette's scene has its own light, chosen so a stone block's top, right and left
faces come out near the palette's three tones once Tango lights and tones them.

## Play it

Open `Cantilever.tango` in Tango and play in the Viewer. There is nothing to install.
Tap or drag a dotted crank or block to turn or slide it, then press **Release Marble**.

Since it uses only built-in scene views and a document JavaScript patch, Tango's iPhone
player should run it too.

### Not yet checked in Tango

This version has not been run in Tango yet. It was checked against Tango's source and by
the tests below, which port Tango's math to JavaScript. The colors are a prediction from
a port of Tango's shading, without its shadows. Blocks are extended slightly on their
hidden sides so that neighbours overlap; how Tango's ray-traced shading treats those
overlaps can only be judged in Tango. The correction also leaves neighbouring blocks
up to a few hundredths of a unit apart in depth, so in places the top of a lower block
shows as a hairline (under half a point) in front of the block above it; the browser
preview shows this too.

## Build and test

Node 22 or later. Nothing to install.

```sh
node scripts/build.mjs          # write the document from src/
node scripts/build.mjs --check  # fail if it is out of date
node --test test/*.test.mjs
```

The tests check these things:

- Each chapter is unsolved at the start and is won once solved.
- The game can be played to the end with taps alone, and sliders follow a drag.
- The engine declares its ports as Tango reads them, and every cable starts and ends at
  a port that exists.
- The correction alone places every corner of every object within 0.75 points of where
  the orthographic view puts it, at 402 × 874 and 390 × 844, for every mechanism at
  every stop and between stops.
- With the engine's outputs cabled in and the blocks extended, the corner on the eye's
  side of every object is within 0.75 points, the other corners within 0.75 points plus
  what the extension can move them, and the extended box holds the true one; also on the
  first frame of a new chapter.
- Boxes that touch in the monument still meet once extended and corrected: no gap is
  left between them to see through.
- No object is longer than 1.25 units, and none has `scale` cabled while storing a size
  along its axes.
- A frame of the engine takes under 2 ms on average.
- The lit colors of each palette's blocks (printed as a table).

## Preview in a browser

From `games/cantilever`, serve the folder and open the preview:

```sh
python3 -m http.server
# then open http://localhost:8000/preview/
```

It needs a browser with WebGL 2. The page loads `Cantilever.tango/document.json` and
runs its engine patch every frame the way Tango runs a JavaScript patch, feeding it the
pointer on the stage, the stage's size and the buttons. The patch's outputs go through
the document's cables to the scene views, and the visible one is drawn with WebGL using
Tango's camera and placement (`scripts/tango.mjs`), Tango's shapes, and a port of its
shading: the one light, the surroundings preset, glowing objects, emission, exposure and
the ACES and sRGB curves, with four samples a pixel. The petals of the victory are
placed as Tango places particles. The chrome around the scene is HTML, driven by the
same outputs.

It is an approximation for checking layout and play, not Tango's picture. Shadows come
from a shadow map softened by the light's size, standing in for Tango's ray-traced
soft shadows. It leaves out contact shading (the darkening where things are close),
mirrored and seen-through objects, bloom, clouds and textures. Fonts in the chrome are
the browser's.

`node scripts/preview-shots.mjs <folder>` serves the folder, opens the preview in
Chromium through Playwright (not a dependency of the repository) and saves pictures at
twice the stage's size: each chapter at rest and mid-run, chapter I with a mechanism
dragged halfway, and a victory. It also drags a crank and a slider with the pointer and
clicks Release, and fails on any error in the page.
