import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createRasterizer } from '../scripts/lib/raster.mjs';
import { SHAPES } from '../src/assistants.mjs';
import { MOTION, motionSvg, STATES } from '../src/motion.mjs';

const kit = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, kit), 'utf8');
const animated = STATES.filter((state) => MOTION[state].keyframes.length > 0);
const stringPath = (svg) => /class="string"[^>]*\sd="([^"]+)"/.exec(svg)?.[1];
let raster;

before(async () => {
  raster = await createRasterizer();
});
after(async () => {
  await raster?.close();
});

test('states', () => {
  assert.deepEqual(STATES, ['ready', 'working', 'needs-you', 'done', 'couldnt-finish', 'paused']);
});

test('amplitude limits', () => {
  for (const state of STATES) {
    for (const frame of [...MOTION[state].keyframes, MOTION[state].pose]) {
      assert.ok(Math.abs(frame.dx) <= 16 && Math.abs(frame.dy) <= 16, `${state} moves too far`);
      assert.ok(Math.abs(frame.rotate) <= 9, `${state} turns too far`);
    }
  }
});

test('easing and iterations', () => {
  for (const state of STATES) assert.equal(MOTION[state].easing, 'ease-in-out');
  assert.equal(MOTION.ready.iterations, 1);
  assert.equal(MOTION.done.iterations, 1);
  assert.equal(MOTION.working.iterations, 'infinite');
  assert.equal(MOTION['needs-you'].iterations, 'infinite');
  assert.equal(MOTION['couldnt-finish'].keyframes.length, 0);
  assert.equal(MOTION.paused.keyframes.length, 0);
});

test('svg markup', () => {
  assert.deepEqual(animated, ['ready', 'working', 'needs-you', 'done']);
  for (const state of animated) {
    const svg = read(`motion/${state}.svg`);
    assert.ok(svg.includes('@keyframes'), `${state} has no keyframes`);
    assert.ok(svg.includes('@media (prefers-reduced-motion: reduce)'), `${state} ignores reduced motion`);
    assert.ok(svg.includes('animation: none'), `${state} never stops its animation`);
  }
  for (const state of STATES) {
    assert.ok(!read(`motion/${state}-still.svg`).includes('@keyframes'), `${state}-still moves`);
  }
  const taut = stringPath(read('motion/needs-you.svg'));
  assert.match(taut, /L/);
  assert.doesNotMatch(taut, /[QC]/);
  assert.match(stringPath(read('motion/couldnt-finish.svg')), /[QC]/);
});

test('working outline', async () => {
  const svg = read('motion/working-outline.svg');
  assert.ok(svg.includes('#F5A524'), 'the outline is not saffron');
  assert.ok(svg.includes('@media (prefers-reduced-motion: reduce)'), 'the outline ignores reduced motion');
  assert.ok(!read('motion/working-outline-still.svg').includes('@keyframes'), 'the still outline moves');
  for (const reducedMotion of ['reduce', 'no-preference']) {
    const page = await raster.page(`<!doctype html><body>${svg}</body>`, { reducedMotion });
    const running = await page.evaluate(() => document.getAnimations().length);
    await page.close();
    assert.equal(running > 0, reducedMotion === 'no-preference', `outline animation with ${reducedMotion}`);
  }
});

test('no animation runs under reduced motion', async () => {
  for (const state of animated) {
    const page = await raster.page(`<!doctype html><body>${read(`motion/${state}.svg`)}</body>`, {
      reducedMotion: 'reduce',
    });
    const running = await page.evaluate(() => document.getAnimations().length);
    await page.close();
    assert.equal(running, 0, `${state} animates under reduced motion`);
  }
  const page = await raster.page(`<!doctype html><body>${read('motion/working.svg')}</body>`);
  const running = await page.evaluate(() => document.getAnimations().length);
  await page.close();
  assert.ok(running >= 1, 'working does not animate');
});

// Renders one SVG alone at 1 px per unit, on a transparent page.
async function render(svg, { reducedMotion, seekMs, finish } = {}) {
  const page = await raster.page(`<!doctype html><body style="margin:0">${svg}</body>`, {
    width: 256,
    height: 256,
    reducedMotion,
  });
  await page.evaluate(
    ([ms, end]) => {
      for (const animation of document.getAnimations()) {
        if (end) animation.finish();
        else if (ms !== null) {
          animation.pause();
          animation.currentTime = ms;
        }
      }
    },
    [seekMs ?? null, Boolean(finish)],
  );
  const png = await page.screenshot({ clip: { x: 0, y: 0, width: 256, height: 256 }, omitBackground: true });
  await page.close();
  return png;
}

// Decodes PNGs in the browser and hands each to fn as RGBA bytes.
async function inspect(pngs, fn, arg) {
  const page = await raster.page('<!doctype html><title>pixels</title>');
  const result = await page.evaluate(
    async ([sources, body, extra]) => {
      const images = await Promise.all(
        sources.map(async (src) => {
          const img = new Image();
          img.src = `data:image/png;base64,${src}`;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const context = canvas.getContext('2d');
          context.drawImage(img, 0, 0);
          return context.getImageData(0, 0, img.width, img.height);
        }),
      );
      return new Function('images', 'extra', body)(images, extra);
    },
    [pngs.map((png) => png.toString('base64')), `return (${fn})(images, extra);`, arg],
  );
  await page.close();
  return result;
}

// Compares premultiplied colour, so that a pixel almost fully transparent counts as almost nothing.
const differingPixels = (a, b) =>
  inspect([a, b], ([x, y]) => {
    let count = 0;
    for (let i = 0; i < x.data.length; i += 4) {
      const [ax, ay] = [x.data[i + 3] / 255, y.data[i + 3] / 255];
      const delta = Math.max(
        ...[0, 1, 2].map((c) => Math.abs(x.data[i + c] * ax - y.data[i + c] * ay)),
        Math.abs(x.data[i + 3] - y.data[i + 3]),
      );
      if (delta > 16) count++;
    }
    return count;
  });

test('reduced motion shows the still', async () => {
  for (const state of animated) {
    const moving = await render(read(`motion/${state}.svg`), { reducedMotion: 'reduce' });
    const still = await render(read(`motion/${state}-still.svg`));
    assert.equal(await differingPixels(moving, still), 0, `${state} under reduced motion differs from its still`);
  }
});

// Where the kite and its string end up: their computed transforms, and their rendered boxes, which also catch any
// transform-origin. Frames are compared this way because Chromium anti-aliases a rotated edge a little differently when
// the transform comes from an animation.
async function posesOf(svgs, { seekMs, finish } = {}) {
  const page = await raster.page(`<!doctype html><body style="margin:0">${svgs.join('')}</body>`, {
    width: 256,
    height: 256,
  });
  const poses = await page.evaluate(
    ([ms, end]) => {
      for (const animation of document.getAnimations()) {
        if (end) animation.finish();
        else if (ms !== null) {
          animation.pause();
          animation.currentTime = ms;
        }
      }
      return Array.from(document.querySelectorAll('body > svg'), (svg) => {
        const origin = svg.getBoundingClientRect();
        return ['.kite-motion', '.string-motion'].flatMap((selector) => {
          const element = svg.querySelector(selector);
          const matrix = new DOMMatrix(getComputedStyle(element).transform);
          const box = element.getBoundingClientRect();
          return [
            matrix.a,
            matrix.b,
            matrix.c,
            matrix.d,
            matrix.e,
            matrix.f,
            box.x - origin.x,
            box.y - origin.y,
            box.width,
            box.height,
          ];
        });
      });
    },
    [seekMs ?? null, Boolean(finish)],
  );
  await page.close();
  return poses;
}

const poseOf = async (svg, options) => (await posesOf([svg], options))[0];

const samePose = (a, b, message) => {
  for (const [i, value] of a.entries()) assert.ok(Math.abs(value - b[i]) < 0.01, `${message}: ${a} against ${b}`);
};

test('animations rest on the still pose', async () => {
  for (const state of ['ready', 'done']) {
    const still = await poseOf(read(`motion/${state}-still.svg`));
    samePose(await poseOf(read(`motion/${state}.svg`), { finish: true }), still, `${state} ends away from its still`);
  }
  // Needs you holds its tilt between the tugs, and starts each loop from it.
  const still = await poseOf(read('motion/needs-you-still.svg'));
  for (const ms of [0, 2000]) {
    samePose(await poseOf(read('motion/needs-you.svg'), { seekMs: ms }), still, `needs you at ${ms} ms`);
  }
});

test('loops join up', () => {
  for (const state of STATES.filter((s) => MOTION[s].iterations === 'infinite')) {
    const frames = MOTION[state].keyframes;
    const { at: _first, ...start } = frames[0];
    const { at: _last, ...end } = frames.at(-1);
    assert.deepEqual(start, end, `${state} jumps when its loop starts again`);
  }
});

test('done glides without overshoot', () => {
  const frames = MOTION.done.keyframes;
  for (const channel of ['dx', 'dy', 'rotate']) {
    const steps = frames.slice(1).map((frame, i) => Math.sign(frame[channel] - frames[i][channel]));
    assert.ok(!(steps.includes(1) && steps.includes(-1)), `done turns back on ${channel}`);
  }
});

test('nothing is drawn outside the tile', async () => {
  const renders = [];
  for (const state of STATES) {
    renders.push([`${state} still`, await render(read(`motion/${state}-still.svg`))]);
    const { durationMs, keyframes } = MOTION[state];
    for (const { at } of keyframes) {
      const ms = Math.min(at * durationMs, durationMs - 1);
      renders.push([`${state} at ${ms} ms`, await render(read(`motion/${state}.svg`), { seekMs: ms })]);
    }
  }
  for (const [name, png] of renders) {
    const outside = await inspect([png], ([image]) => {
      // Signed distance from the tile, a 256 square with corners of radius 56.
      let count = 0;
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
          const qx = Math.abs(x + 0.5 - 128) - 72;
          const qy = Math.abs(y + 0.5 - 128) - 72;
          const distance = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 56;
          if (distance > 1.5 && image.data[(y * image.width + x) * 4 + 3] > 0) count++;
        }
      }
      return count;
    });
    assert.equal(outside, 0, `${name} draws ${outside} pixels outside the tile`);
  }
});

// The sail is drawn as large as its motion allows, so each shape is checked in every frame, not only the sample kite.
test('every sail keeps its distance from the edge in every frame', async () => {
  for (const state of STATES) {
    const { durationMs, keyframes } = MOTION[state];
    const svgs = SHAPES.map((shape) => motionSvg({ shape, colour: 'cloud', state }));
    const page = await raster.page(`<!doctype html><body>${svgs.join('')}</body>`);
    for (const ms of keyframes.length ? keyframes.map(({ at }) => Math.min(at * durationMs, durationMs - 1)) : [0]) {
      const rooms = await page.evaluate((time) => {
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = time;
        }
        return Array.from(document.querySelectorAll('body > svg'), (svg) => {
          const sail = svg.querySelector('.sail');
          const box = svg.getBoundingClientRect();
          const toScreen = sail.getScreenCTM();
          let room = Number.POSITIVE_INFINITY;
          for (let i = 0; i <= 80; i++) {
            const { x, y } = sail.getPointAtLength((i / 80) * sail.getTotalLength()).matrixTransform(toScreen);
            const [qx, qy] = [Math.abs(x - box.x - 128) - 72, Math.abs(y - box.y - 128) - 72];
            room = Math.min(room, 56 - Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - Math.min(Math.max(qx, qy), 0));
          }
          return room;
        });
      }, ms);
      for (const [i, room] of rooms.entries()) {
        assert.ok(room >= 15.9, `${SHAPES[i]}, ${state} at ${ms} ms, leaves ${room.toFixed(1)} units`);
      }
    }
    await page.close();
  }
});

test('a still never takes an animation', () => {
  for (const state of STATES) {
    const scope = /<g class="(motion-[^"]+)"/.exec(read(`motion/${state}.svg`))[1];
    const still = read(`motion/${state}-still.svg`);
    assert.ok(!still.includes(`class="${scope}"`), `${state}-still shares the scope ${scope}`);
    assert.ok(!still.includes('<style'), `${state}-still has a style`);
  }
});

test('kites of different shapes keep their own motion on one page', async () => {
  // Each file's keyframes hold its kite's anchor, so two shapes in the same state must not share keyframe names.
  for (const state of animated) {
    const svgs = [
      motionSvg({ shape: 'delta', colour: 'sky', state }),
      motionSvg({ shape: 'rokkaku', colour: 'saffron', state }),
    ];
    const together = await posesOf(svgs, { seekMs: 300 });
    for (const [i, svg] of svgs.entries()) {
      samePose(together[i], await poseOf(svg, { seekMs: 300 }), `${state}, kite ${i + 1} beside another shape`);
    }
  }
});

test('needs you tugs twice, alike', () => {
  const frames = MOTION['needs-you'].keyframes;
  const reach = (frame) => Math.hypot(frame.dx, frame.dy);
  const furthest = Math.max(...frames.map(reach));
  const peaks = frames.flatMap((frame, i) => (reach(frame) === furthest ? [i] : []));
  assert.equal(peaks.length, 2, `needs you has ${peaks.length} tugs`);
  const [first, second] = peaks.map((i) => {
    const { at: _peakAt, ...peak } = frames[i];
    const { at: _fromAt, ...from } = frames[i - 1];
    return { from, peak };
  });
  assert.deepEqual(first, second, 'the two tugs differ');
});
