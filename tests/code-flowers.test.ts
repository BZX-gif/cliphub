import assert from 'node:assert/strict';
import test from 'node:test';
import { FlowerField, GLYPHS, samplePetalTargets, type Ctx2DLike } from '../src/lib/code-flowers-engine';

/** Minimal recording context: enough for the field, no browser required. */
function stubContext() {
  const glyphs: Array<{ text: string; x: number; y: number; alpha: number }> = [];
  const gradients: string[] = [];
  const ctx: Ctx2DLike & { glyphs: typeof glyphs; gradients: typeof gradients } = {
    globalAlpha: 1,
    fillStyle: '',
    font: '',
    clearRect() {},
    fillRect() {},
    fillText(text: string, x: number, y: number) {
      glyphs.push({ text, x, y, alpha: this.globalAlpha });
    },
    createRadialGradient() {
      const stops: string[] = [];
      gradients.push('');
      return {
        addColorStop: (_offset: number, color: string) => {
          stops.push(color);
        },
      };
    },
    glyphs,
    gradients,
  };
  return ctx;
}

test('petal sampling stays inside the flower and never yields NaN', () => {
  for (const radius of [40, 90, 160]) {
    for (const petals of [5, 6, 7]) {
      const points = samplePetalTargets(radius, petals, Math.random() * Math.PI * 2);
      assert.ok(points.length >= petals * 8, 'each petal contributes glyphs');
      for (const [x, y] of points) {
        assert.ok(Number.isFinite(x) && Number.isFinite(y), 'finite sample point');
        // furthest petal tip is ~0.58R + 0.46R from the centre
        assert.ok(Math.hypot(x, y) < radius * 1.15, 'sample point inside the bloom radius');
      }
    }
  }
});

test('field sizes itself to the viewport and budgets glyphs', () => {
  const small = new FlowerField(390, 520);
  const large = new FlowerField(1440, 900);
  assert.equal(small.flowers.length, 4);
  assert.equal(large.flowers.length, 7);
  assert.ok(small.particleCount <= 520, 'phone field respects the smaller budget');
  assert.ok(small.particleCount > 60, 'phone-sized field still has a full flower');
  assert.ok(large.particleCount <= 1100, 'desktop field stays inside the particle budget');

  // resize always clamps to a usable minimum and rebuilds
  small.resize(10, 10);
  assert.equal(small.width, 320);
  assert.equal(small.height, 320);
});

test('glyphs start as scattered code and converge into the bloom', () => {
  const field = new FlowerField(1200, 800);
  const ctx = stubContext();

  const painted = field.render(ctx, 0);
  assert.equal(painted, field.particleCount, 'every glyph is painted');
  assert.ok(ctx.glyphs.every((g) => GLYPHS.includes(g.text)), 'only code characters, never text');
  assert.ok(ctx.glyphs.every((g) => Number.isFinite(g.x) && Number.isFinite(g.y)), 'finite positions');
  assert.ok(ctx.glyphs.every((g) => g.alpha >= 0 && g.alpha <= 1), 'alpha stays in range');

  const start = field.snapshot(0);
  const startDistance =
    start.reduce((sum, flower) => {
      const mean =
        flower.particles.reduce((acc, p) => acc + Math.hypot(p.x - flower.cx, p.y - flower.cy), 0) /
        flower.particles.length;
      return sum + mean;
    }, 0) / start.length;

  // two and a half seconds of animation is enough to bloom
  for (let i = 0; i < 150; i += 1) field.advance(1 / 60, i / 60);
  const bloomed = field.snapshot(2.5);
  const bloomDistance =
    bloomed.reduce((sum, flower) => {
      const mean =
        flower.particles.reduce((acc, p) => acc + Math.hypot(p.x - flower.cx, p.y - flower.cy), 0) /
        flower.particles.length;
      return sum + mean;
    }, 0) / bloomed.length;

  assert.ok(bloomDistance < startDistance, 'glyphs gather towards the flower centre');
  assert.ok(bloomDistance < 140, 'bloomed glyphs sit on the petals');
  assert.ok(field.gatherRatio > 0.8, 'field reports itself bloomed');
});

test('flowers dissolve and are reborn elsewhere, without losing glyphs', () => {
  const field = new FlowerField(1100, 760);
  const count = field.particleCount;
  const before = field.snapshot(0).map((flower) => `${Math.round(flower.cx)},${Math.round(flower.cy)}`);

  for (let i = 0; i < 60 * 14; i += 1) field.advance(1 / 60, i / 60);

  // a reborn flower may pick a different petal count, so the field total drifts
  // slightly; it must stay in the same order of magnitude and never collapse
  assert.ok(field.particleCount > count * 0.6 && field.particleCount < count * 1.6, 'glyph volume stays stable');
  const after = field.snapshot(14).map((flower) => `${Math.round(flower.cx)},${Math.round(flower.cy)}`);
  assert.notDeepEqual(after, before, 'at least one flower moved to a new spot');
  assert.ok(field.gatherRatio >= 0 && field.gatherRatio <= 1, 'gather stays normalised');
});

test('reduced motion renders a single still bloom', () => {
  const field = new FlowerField(900, 700, true);
  field.bloomNow();
  const ctx = stubContext();
  const painted = field.render(ctx, 0);

  assert.equal(painted, field.particleCount);
  assert.equal(field.gatherRatio, 1, 'fully bloomed without animation');
  assert.ok(ctx.glyphs.every((g) => Number.isFinite(g.x) && Number.isFinite(g.y)));
});

test('pointer input nudges glyphs without breaking the frame', () => {
  const field = new FlowerField(1000, 800);
  field.bloomNow();
  const still = stubContext();
  field.render(still, 1, { x: 0.5, y: 0.5, active: false });
  const nudged = stubContext();
  field.render(nudged, 1, { x: 0.5, y: 0.5, active: true });

  assert.equal(nudged.glyphs.length, still.glyphs.length);
  const shifted = nudged.glyphs.some(
    (glyph, index) => Math.abs(glyph.x - still.glyphs[index].x) > 0.01 || Math.abs(glyph.y - still.glyphs[index].y) > 0.01,
  );
  assert.ok(shifted, 'some glyphs respond to the pointer');
});
