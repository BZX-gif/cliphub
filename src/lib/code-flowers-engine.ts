/**
 * Code-flower field — the generative engine behind the BlazeZoneX home stage.
 *
 * Purely decorative. A field of flowers is sampled from petal ellipses; every
 * sample point holds one code glyph (`{`, `}`, `/`, `0`, `1`, `#`, …). Glyphs
 * drift as loose code, converge into the flower (staggered, eased), hold while
 * breathing, then scatter and the flower is reborn somewhere else.
 *
 * Kept separate from React and from the real 2D context so it can be tested
 * headlessly: `FlowerField` only needs the handful of context methods it draws
 * with, which makes a stub context enough to prove the field never produces
 * blank frames, NaNs, or exceptions.
 */

export const GLYPHS = '{}[]<>/\\;:=+*01#%&@~^|$'.split('');
const TINTS = ['255,255,255', '226,228,240', '203,209,255'];

const BLOOM_SECONDS = 1.9;
const HOLD_MIN = 4.2;
const HOLD_SPAN = 3.3;
const DISSOLVE_SECONDS = 1.5;

/** The subset of CanvasRenderingContext2D the field needs. */
export interface Ctx2DLike {
  globalAlpha: number;
  fillStyle: unknown;
  font: string;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number):
    | { addColorStop(offset: number, color: string): void }
    | CanvasGradient;
}

export type Pointer = { x: number; y: number; active: boolean };

type Particle = {
  glyph: string;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  g: number;
  rate: number;
  size: number;
  seed: number;
  tint: string;
  alpha: number;
};

type Flower = {
  particles: Particle[];
  cx: number;
  cy: number;
  radius: number;
  petals: number;
  spin: number;
  gather: number;
  target: number;
  elapsed: number;
  phaseFor: number;
  phase: 0 | 1 | 2;
};

export type FlowerSnapshot = {
  cx: number;
  cy: number;
  radius: number;
  gather: number;
  particles: Array<{ x: number; y: number; size: number }>;
};

function randomGlyph() {
  return GLYPHS[(Math.random() * GLYPHS.length) | 0];
}

function easeInOut(t: number) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/** Sample points of one bloomed flower, relative to its centre. */
export function samplePetalTargets(radius: number, petals: number, spin: number) {
  const points: Array<[number, number]> = [];
  const petalLength = radius * 0.46;
  const petalWidth = radius * 0.21;
  const perPetal = Math.max(8, Math.round((Math.PI * (petalLength + petalWidth)) / 11.5));

  for (let p = 0; p < petals; p += 1) {
    const angle = spin + (p / petals) * Math.PI * 2 + (Math.random() - 0.5) * 0.16;
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const vx = -uy;
    const vy = ux;
    const centreX = ux * radius * 0.58;
    const centreY = uy * radius * 0.58;

    for (let i = 0; i < perPetal; i += 1) {
      const theta = (i / perPetal) * Math.PI * 2;
      const jitter = 0.9 + Math.random() * 0.2;
      const lx = Math.cos(theta) * petalLength * jitter;
      const ly = Math.sin(theta) * petalWidth * jitter;
      points.push([centreX + ux * lx + vx * ly, centreY + uy * lx + vy * ly]);
    }
  }

  const stamens = Math.max(10, Math.round(radius / 5));
  for (let i = 0; i < stamens; i += 1) {
    const theta = (i / stamens) * Math.PI * 2 * 1.6;
    const r = radius * (0.06 + (i / stamens) * 0.14);
    points.push([Math.cos(theta) * r, Math.sin(theta) * r]);
  }

  return points;
}

function makeParticles(points: Array<[number, number]>): Particle[] {
  return points.map(([x, y]) => ({
    glyph: randomGlyph(),
    sx: Math.random(),
    sy: Math.random(),
    tx: x,
    ty: y,
    g: 0,
    rate: 0.55 + Math.random() * 0.9,
    size: 8.5 + Math.random() * 4.5,
    seed: Math.random() * Math.PI * 2,
    tint: TINTS[(Math.random() * TINTS.length) | 0],
    alpha: 0.5 + Math.random() * 0.5,
  }));
}

export class FlowerField {
  width: number;
  height: number;
  flowers: Flower[] = [];
  reduced: boolean;

  constructor(width: number, height: number, reduced = false) {
    this.width = Math.max(320, width);
    this.height = Math.max(320, height);
    this.reduced = reduced;
    this.rebuild();
  }

  /** How many flowers this viewport gets. */
  private budget() {
    return this.width < 620 ? 4 : this.width < 1024 ? 6 : 7;
  }

  rebuild() {
    const total = this.budget();
    this.flowers = Array.from({ length: total }, (_, index) => this.spawn(index, total));
  }

  /** Total glyphs the field is allowed to paint, sized for smooth 60 fps. */
  get glyphBudget() {
    return this.width < 620 ? 520 : this.width < 1024 ? 780 : 1100;
  }

  /** Glyphs a bloom of this size would use — mirrors `samplePetalTargets`. */
  static estimateGlyphs(radius: number, petals: number) {
    const perPetal = Math.max(8, Math.round((Math.PI * (radius * 0.46 + radius * 0.21)) / 11.5));
    return petals * perPetal + Math.max(10, Math.round(radius / 5));
  }

  private spawn(index: number, total: number): Flower {
    const { width: w, height: h } = this;
    const petals = 5 + ((Math.random() * 3) | 0);
    const perFlower = this.glyphBudget / total;
    let radius = Math.min(w, h) * (0.11 + Math.random() * 0.1);
    // shrink oversized blooms instead of dropping glyphs, so drawing cost is bounded
    let guard = 0;
    while (FlowerField.estimateGlyphs(radius, petals) > perFlower && guard < 24) {
      radius *= 0.9;
      guard += 1;
    }
    const spin = Math.random() * Math.PI * 2;
    const columns = Math.min(3, total);
    const column = index % columns;
    const row = Math.floor(index / columns);
    const rows = Math.max(1, Math.ceil(total / columns));
    const cx = ((column + 0.5) / columns + (Math.random() - 0.5) * 0.22) * w;
    const cy = ((row + 1) / (rows + 1) + (Math.random() - 0.5) * 0.26) * h;

    return {
      particles: makeParticles(samplePetalTargets(radius, petals, spin)),
      cx: Math.max(radius * 0.4, Math.min(w - radius * 0.4, cx)),
      cy: Math.max(radius * 0.4, Math.min(h - radius * 0.4, cy)),
      radius,
      petals,
      spin,
      gather: this.reduced ? 1 : 0,
      target: 1,
      elapsed: 0,
      phaseFor: BLOOM_SECONDS,
      phase: 0,
    };
  }

  resize(width: number, height: number) {
    const nextWidth = Math.max(320, width);
    const nextHeight = Math.max(320, height);
    if (nextWidth === this.width && nextHeight === this.height) return;
    this.width = nextWidth;
    this.height = nextHeight;
    this.rebuild();
  }

  get particleCount() {
    return this.flowers.reduce((sum, flower) => sum + flower.particles.length, 0);
  }

  /** Average gather across the field (0 = loose code, 1 = fully bloomed). */
  get gatherRatio() {
    if (!this.flowers.length) return 0;
    return this.flowers.reduce((sum, flower) => sum + flower.gather, 0) / this.flowers.length;
  }

  /** Force a fully bloomed, still field (reduced-motion rendering). */
  bloomNow() {
    for (const flower of this.flowers) {
      flower.gather = 1;
      flower.target = 1;
      flower.phase = 1;
      flower.phaseFor = Number.POSITIVE_INFINITY;
      flower.elapsed = 0;
      for (const particle of flower.particles) particle.g = 1;
    }
  }

  /** Advance the simulation by `dt` seconds. */
  advance(dt: number, time: number) {
    if (this.reduced) return;
    for (const flower of this.flowers) {
      flower.elapsed += dt;
      if (flower.elapsed >= flower.phaseFor) {
        flower.elapsed = 0;
        if (flower.phase === 0) {
          flower.phase = 1;
          flower.phaseFor = HOLD_MIN + Math.random() * HOLD_SPAN;
        } else if (flower.phase === 1) {
          flower.phase = 2;
          flower.phaseFor = DISSOLVE_SECONDS;
          flower.target = 0;
        } else {
          const reborn = this.spawn((Math.random() * this.flowers.length) | 0, this.flowers.length);
          flower.cx = reborn.cx;
          flower.cy = reborn.cy;
          flower.radius = reborn.radius;
          flower.petals = reborn.petals;
          flower.spin = reborn.spin;
          flower.particles = reborn.particles;
          flower.phase = 0;
          flower.phaseFor = BLOOM_SECONDS;
          flower.target = 1;
        }
      }
      flower.gather += (flower.target - flower.gather) * Math.min(1, dt * 1.35);

      // each glyph converges on its own schedule, so the bloom ripples outward
      for (const particle of flower.particles) {
        particle.g += (flower.gather - particle.g) * Math.min(1, dt * particle.rate);
      }
    }
    void time;
  }

  /** Current on-screen position of every glyph (used for drawing and tests). */
  snapshot(time: number, pointer: Pointer = { x: 0.5, y: 0.5, active: false }): FlowerSnapshot[] {
    const px = pointer.active ? pointer.x - 0.5 : 0;
    const py = pointer.active ? pointer.y - 0.5 : 0;

    return this.flowers.map((flower) => ({
      cx: flower.cx,
      cy: flower.cy,
      radius: flower.radius,
      gather: flower.gather,
      particles: flower.particles.map((particle) => {
        const eased = easeInOut(Math.max(0, Math.min(1, particle.g)));
        const driftX = particle.sx * this.width + Math.sin(time * 0.32 + particle.seed) * 26;
        const driftY = particle.sy * this.height + Math.cos(time * 0.27 + particle.seed * 1.3) * 20;
        const breathe = 1 + Math.sin(time * 0.9 + flower.spin) * 0.02 * flower.gather;
        const bloomX = flower.cx + particle.tx * breathe + Math.sin(time * 1.6 + particle.seed) * 1.6 + px * 18;
        const bloomY = flower.cy + particle.ty * breathe + Math.cos(time * 1.4 + particle.seed) * 1.6 + py * 18;
        return {
          x: driftX + (bloomX - driftX) * eased,
          y: driftY + (bloomY - driftY) * eased,
          size: particle.size,
        };
      }),
    }));
  }

  /** Draw one frame. Returns the number of glyphs painted. */
  render(ctx: Ctx2DLike, time: number, pointer: Pointer = { x: 0.5, y: 0.5, active: false }) {
    const px = pointer.active ? pointer.x - 0.5 : 0;
    const py = pointer.active ? pointer.y - 0.5 : 0;
    ctx.clearRect(0, 0, this.width, this.height);

    let painted = 0;
    let currentFont = '';

    for (const flower of this.flowers) {
      const glowAlpha = 0.05 + flower.gather * 0.1;
      const gradient = ctx.createRadialGradient(
        flower.cx + px * 6,
        flower.cy + py * 6,
        0,
        flower.cx + px * 6,
        flower.cy + py * 6,
        Math.max(1, flower.radius * 1.9),
      );
      gradient.addColorStop(0, `rgba(255,255,255,${glowAlpha})`);
      gradient.addColorStop(0.55, `rgba(190,198,255,${glowAlpha * 0.4})`);
      gradient.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(flower.cx - flower.radius * 2, flower.cy - flower.radius * 2, flower.radius * 4, flower.radius * 4);
    }

    const frames = this.snapshot(time, pointer);
    for (const [index, flower] of this.flowers.entries()) {
      const snap = frames[index];
      for (const [i, particle] of flower.particles.entries()) {
        const point = snap.particles[i];
        let pushX = 0;
        let pushY = 0;
        if (pointer.active) {
          const dx = point.x - pointer.x * this.width;
          const dy = point.y - pointer.y * this.height;
          const distance = Math.hypot(dx, dy);
          if (distance < 110 && distance > 0.01) {
            const force = (1 - distance / 110) * 22;
            pushX = (dx / distance) * force;
            pushY = (dy / distance) * force;
          }
        }

        const eased = easeInOut(Math.max(0, Math.min(1, particle.g)));
        const alpha = (0.1 + eased * 0.34) * particle.alpha * (0.4 + flower.gather * 0.6);
        ctx.globalAlpha = Math.min(0.62, Math.max(0, alpha));

        const font = `${Math.round(particle.size * 2) / 2}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        if (font !== currentFont) {
          currentFont = font;
          ctx.font = font;
        }
        ctx.fillStyle = `rgb(${particle.tint})`;
        ctx.fillText(particle.glyph, point.x + pushX, point.y + pushY);
        painted += 1;
      }
    }

    ctx.globalAlpha = 1;
    return painted;
  }
}
