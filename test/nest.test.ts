import { describe, expect, it } from 'vitest';
import { nest, Nester, placePoint, type NestInput } from '../src/renderer/src/core/nest';
import type { Pt } from '../src/renderer/src/core/types';
import { removeOverlaps } from '../src/renderer/src/core/optimize';

const rect = (x: number, y: number, w: number, h: number): Pt[] => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y },
];
/** An L shape 20×20 with a 10×10 notch (top-right) */
const ell = (x: number, y: number): Pt[] => [
  { x, y }, { x: x + 20, y }, { x: x + 20, y: y + 10 }, { x: x + 10, y: y + 10 }, { x: x + 10, y: y + 20 }, { x, y: y + 20 }, { x, y },
];
const base = (o: Partial<NestInput>): NestInput => ({
  shapes: [], container: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, obstacles: [], spacing: 0, margin: 0, rotations: [0], fill: false, ...o,
});
const placedPolys = (inp: NestInput, r = new Nester(inp).run(new Nester(inp).defaultOrder())) =>
  r.placements.map((p) => inp.shapes[p.shape].polys[0].map((q) => placePoint(q, p)));
/** Overlap area of two convex-ish boxes is not enough for L shapes: sample points instead */
function overlaps(a: Pt[], b: Pt[]) {
  const inside = (p: Pt, poly: Pt[]) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const u = poly[i], v = poly[j];
      if (u.y > p.y !== v.y > p.y && p.x < ((v.x - u.x) * (p.y - u.y)) / (v.y - u.y) + u.x) c = !c;
    }
    return c;
  };
  const xs = a.map((p) => p.x), ys = a.map((p) => p.y);
  for (let x = Math.min(...xs) + 0.25; x < Math.max(...xs); x += 0.5)
    for (let y = Math.min(...ys) + 0.25; y < Math.max(...ys); y += 0.5) if (inside({ x, y }, a) && inside({ x, y }, b)) return true;
  return false;
}

describe('contour nesting', () => {
  it('packs parts without overlap inside the container, bottom-left first', () => {
    const inp = base({ shapes: [0, 1, 2, 3].map((k) => ({ polys: [rect(200 + k * 30, 200, 20, 10)], rotatable: true })) });
    const polys = placedPolys(inp);
    expect(polys.length).toBe(4);
    for (let i = 0; i < polys.length; i++) for (let j = i + 1; j < polys.length; j++) expect(overlaps(polys[i], polys[j])).toBe(false);
    for (const p of polys.flat()) {
      expect(p.x).toBeGreaterThanOrEqual(-0.2);
      expect(p.y).toBeGreaterThanOrEqual(-0.2);
      expect(p.x).toBeLessThanOrEqual(100.2);
    }
    expect(Math.min(...polys.flat().map((p) => p.y))).toBeLessThan(0.5);
  });

  it('interlocks two L shapes by their contours (tighter than their boxes)', () => {
    const inp = base({ shapes: [{ polys: [ell(300, 300)], rotatable: true }, { polys: [ell(350, 300)], rotatable: true }], rotations: [0, 180] });
    const r = new Nester(inp).run([0, 1]);
    const polys = placedPolys(inp, r);
    expect(overlaps(polys[0], polys[1])).toBe(false);
    // Two 20×20 L's nest into 20×30 (or 30×20) when one is turned 180°; boxes alone would need 20×40
    const b = r.bounds!;
    expect((b.maxX - b.minX) * (b.maxY - b.minY)).toBeLessThan(20 * 31 + 5);
  });

  it('keeps the gap between parts and the margin from the edge', () => {
    const inp = base({ shapes: [{ polys: [rect(0, 0, 10, 10)], rotatable: false }, { polys: [rect(0, 0, 10, 10)], rotatable: false }], spacing: 3, margin: 5 });
    const polys = placedPolys(inp);
    const xs = polys.map((p) => Math.min(...p.map((q) => q.x))).sort((a, b) => a - b);
    const ys = polys.map((p) => Math.min(...p.map((q) => q.y)));
    expect(Math.min(...xs, ...ys)).toBeGreaterThanOrEqual(4.8);
    // Side by side (or stacked): at least 3 mm apart
    const sep = Math.max(xs[1] - xs[0], Math.abs(ys[1] - ys[0])) - 10;
    expect(sep).toBeGreaterThanOrEqual(2.8);
  });

  it('reports parts that do not fit and avoids obstacles', () => {
    const big = base({ shapes: [{ polys: [rect(0, 0, 150, 10)], rotatable: false }] });
    expect(new Nester(big).run([0]).unplaced).toEqual([0]);
    const inp = base({ shapes: [{ polys: [rect(0, 0, 10, 10)], rotatable: false }], obstacles: [rect(0, 0, 50, 100)] });
    const polys = placedPolys(inp);
    expect(Math.min(...polys[0].map((p) => p.x))).toBeGreaterThanOrEqual(49.8);
  });

  it('fill mode adds copies until the container is full', () => {
    const inp = base({ shapes: [{ polys: [rect(0, 0, 20, 20)], rotatable: false }], fill: true });
    const r = nest(inp, 0);
    expect(r.placements.length).toBe(25);
  });
});

import { applyNestResult, buildNestPlan, DEFAULT_NEST } from '../src/renderer/src/core/nestPlan';
import type { Item } from '../src/renderer/src/core/types';
import { worldPaths } from '../src/renderer/src/core/nodes';

const vec = (id: string, layerId: string, paths: Pt[][]): Item => {
  const xs = paths.flat().map((p) => p.x), ys = paths.flat().map((p) => p.y);
  const minX = Math.min(...xs), minY = Math.min(...ys), w = Math.max(...xs) - minX, h = Math.max(...ys) - minY;
  return { id, name: id, kind: 'vector', paths: paths.map((pl) => pl.map((p) => ({ x: p.x - minX, y: p.y - minY }))), srcW: w, srcH: h, w, h, x: minX, y: minY, layerId, copies: { cols: 1, rows: 1, gapX: 0, gapY: 0 } };
};

describe('nesting plan (bookmarks)', () => {
  // 3 "bookmarks" (20×60 outlines with a hanging hole) in ONE cut object, all engraving in ONE object
  const outlines = [0, 1, 2].flatMap((k) => [rect(100 + k * 30, 100, 20, 60), rect(108 + k * 30, 152, 4, 4)]);
  const engr = [0, 1, 2].flatMap((k) => [rect(104 + k * 30, 110, 12, 30), rect(105 + k * 30, 142, 3, 3)]);
  const items = [vec('cut', 'cut', outlines), vec('eng', 'fill', engr)];
  const ids = new Set(['cut', 'eng']);

  it('splits into one part per bookmark, with its engraving attached', () => {
    const plan = buildNestPlan(items, ids, { ...DEFAULT_NEST, rotateStep: 90 }, { w: 400, h: 400 });
    if ('error' in plan) throw new Error(plan.error);
    expect(plan.clusters.length).toBe(3);
    for (const c of plan.clusters) expect(c.items.length).toBe(3); // outline (with hole) + 2 engraving pieces
  });

  it('after nesting, each bookmark is one cut + one engraving object, engraving still inside', () => {
    const plan = buildNestPlan(items, ids, { ...DEFAULT_NEST, rotateStep: 90 }, { w: 400, h: 400 });
    if ('error' in plan) throw new Error(plan.error);
    const r = nest(plan.input, 0);
    expect(r.placements.length).toBe(3);
    const res = applyNestResult(items, plan, r);
    const cuts = res.items.filter((i) => i.layerId === 'cut');
    const engs = res.items.filter((i) => i.layerId === 'fill');
    expect(cuts.length).toBe(3);
    expect(engs.length).toBe(3);
    // Every engraving box lies inside one cut box
    for (const e of engs) {
      const ok = cuts.some((c) => e.x >= c.x - 0.01 && e.y >= c.y - 0.01 && e.x + e.w <= c.x + c.w + 0.01 && e.y + e.h <= c.y + c.h + 0.01);
      expect(ok).toBe(true);
    }
    // Shapes keep their size (rotation by 90° swaps width and height)
    for (const c of cuts) expect([c.w, c.h].sort((a, b) => a - b).map((v) => Math.round(v))).toEqual([20, 60]);
    // Nothing overlaps: the three outlines are disjoint
    const outs = cuts.map((c) => worldPaths(c).reduce((a, b) => (a.length > b.length ? a : b)));
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(overlaps(outs[i], outs[j])).toBe(false);
    // Packed into the bottom-left corner, 2 mm from the edge
    expect(Math.min(...cuts.map((c) => c.x))).toBeCloseTo(2, 0);
    expect(Math.min(...cuts.map((c) => c.y))).toBeCloseTo(2, 0);
  });

  it('fill mode makes copies with new ids', () => {
    const plan = buildNestPlan(items, ids, { ...DEFAULT_NEST, rotateStep: 0, fill: true }, { w: 100, h: 70 });
    if ('error' in plan) throw new Error(plan.error);
    const r = nest(plan.input, 0);
    const res = applyNestResult(items, plan, r);
    expect(r.placements.length).toBe(4); // 4 × (20 + 2) fit across 100 mm
    expect(new Set(res.items.map((i) => i.id)).size).toBe(res.items.length);
  });
});

describe('shared cut lines', () => {
  /** A panel with a straight bottom and a wavy top: its nesting outline is simplified and grown */
  const wavy = (w: number, h: number): Pt[] => {
    const pts: Pt[] = [{ x: 0, y: 0 }, { x: w, y: 0 }];
    for (let i = 0; i <= 200; i++) {
      const x = w - (i / 200) * w;
      pts.push({ x, y: h + 1.5 * Math.sin(x / 3) });
    }
    pts.push({ x: 0, y: 0 });
    return pts;
  };
  const len = (ps: Pt[][]) => ps.reduce((n, pl) => n + pl.slice(1).reduce((m, p, i) => m + Math.hypot(p.x - pl[i].x, p.y - pl[i].y), 0), 0);
  const run = (sharedEdges: boolean) => {
    const inp = base({ shapes: [wavy(100, 40), wavy(100, 40), wavy(100, 30), wavy(80, 30)].map((p) => ({ polys: [p], rotatable: true })), container: { minX: 0, minY: 0, maxX: 300, maxY: 300 }, rotations: [0, 90, 180, 270], sharedEdges });
    const r = new Nester(inp).run(new Nester(inp).defaultOrder());
    const paths = r.placements.map((p) => inp.shapes[p.shape].polys[0].map((q) => placePoint(q, p)));
    return { r, paths, cut: len(paths), once: len(removeOverlaps(paths).flat()) };
  };
  it('slides parts into real contact so straight edges are cut once', () => {
    const plain = run(false);
    const shared = run(true);
    // Without it the simplified outlines leave a thin gap: nothing to share
    expect(plain.once).toBeCloseTo(plain.cut, 3);
    expect(shared.r.placements.length).toBe(4);
    expect(shared.once).toBeLessThan(shared.cut - 90);
    for (let i = 0; i < shared.paths.length; i++) for (let j = i + 1; j < shared.paths.length; j++) expect(overlaps(shared.paths[i], shared.paths[j])).toBe(false);
    // Slid against the edge, never past it (the job would not fit the bed)
    for (const pl of shared.paths) for (const q of pl) expect(Math.min(q.x, q.y)).toBeGreaterThanOrEqual(-1e-9);
  });
});
