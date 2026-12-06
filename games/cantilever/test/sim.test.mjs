import assert from "node:assert/strict";
import { test } from "node:test";
import { loadScripts } from "./load.mjs";

const core = loadScripts(["src/chapters.js", "src/sim.js"]);

function run(sim, seconds = 30) {
  sim.releaseMarble();
  for (let t = 0; t < seconds && sim.isRunning(); t += 1 / 60) sim.step(1 / 60);
  return sim.marble;
}

for (const chapter of core.CHAPTERS) {
  test(`${chapter.numeral} · ${chapter.title} is won with every mechanism at its solved stop`, () => {
    const sim = new core.Simulation(chapter);
    sim.solveAll(true);
    const marble = run(sim);
    assert.equal(marble.status, "won", marble.failReason ?? "");
  });

  test(`${chapter.numeral} · ${chapter.title} is not won as it starts`, () => {
    const sim = new core.Simulation(chapter);
    assert.notEqual(run(sim).status, "won");
  });
}

test("chapters with an impossible crossing take it when solved", () => {
  const crossings = core.CHAPTERS.map((chapter) => {
    const sim = new core.Simulation(chapter);
    sim.solveAll(true);
    return run(sim).opticalCrossings;
  });
  assert.ok(
    crossings.some((n) => n > 0),
    `crossings: ${crossings}`,
  );
});
