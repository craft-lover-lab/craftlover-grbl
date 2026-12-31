import { describe, expect, it } from 'vitest';
import { applyAffine, findMarks, fitInfo, fitMarks, guessMark, marksOutOfReach, onlyCrosses, shiftToFit, transformDesign } from '../src/renderer/src/core/printAlign';
import { itemWithPaths, worldPaths } from '../src/renderer/src/core/nodes';
import type { Item, Layer, Polyline, Pt } from '../src/renderer/src/core/types';

const layer = (id: string, color: string) => ({ id, color, name: id, mode: 'line', enabled: true }) as Layer;
const obj = (layerId: string, paths: Polyline[]): Item =>
  itemWithPaths({ id: Math.random().toString(36), name: 'i', kind: 'vector', srcW: 1, srcH: 1, w: 1, h: 1, x: 0, y: 0, layerId, copies: { cols: 1, rows: 1, gapX: 0, gapY: 0 } }, paths);
const cross = (x: number, y: number): Polyline[] => [
  [{ x: x - 2.5, y }, { x: x + 2.5, y }],
  [{ x, y: y - 2.5 }, { x, y: y + 2.5 }],
];
const near = (p: Pt, q: Pt) => {
  expect(p.x).toBeCloseTo(q.x, 6);
  expect(p.y).toBeCloseTo(q.y, 6);
};

// A real sheet: crosses 372 mm apart, measured on the machine on 2026-12-31
const LASER = { bl: { x: 2.7, y: 0.7 }, tl: { x: 1.2, y: 373.7 }, tr: { x: 373.5, y: 373.9 } };
const layers = [layer('cut', '#e5243b'), layer('reg', '#ff00ff'), layer('score', '#2f7cf6')];
const part: Polyline = [{ x: 50, y: 50 }, { x: 90, y: 50 }, { x: 90, y: 80 }, { x: 50, y: 80 }, { x: 50, y: 50 }];
const sheet = [obj('cut', [part]), obj('reg', [...cross(14, 386), ...cross(386, 386), ...cross(14, 14)])];

describe('print alignment', () => {
  it('finds the three crosses, in the order bottom left, top left, top right', () => {
    const f = findMarks(sheet, layers);
    expect(f.layerId).toBe('reg');
    expect(f.marks.map((m) => m.corner)).toEqual(['bl', 'tl', 'tr']);
    near(f.marks[0].at, { x: 14, y: 14 });
    near(f.marks[2].at, { x: 386, y: 386 });
    expect(onlyCrosses(sheet, 'reg')).toBe(true);
    expect(onlyCrosses(sheet, 'cut')).toBe(false);
  });
  it('crosses on another layer, two sheets, and no marks', () => {
    const other = [obj('cut', [part]), obj('score', [...cross(4, 4), ...cross(376, 4), ...cross(4, 376), ...cross(376, 376), part])];
    expect(findMarks(other, layers).marks.length).toBe(3);
    expect(onlyCrosses(other, 'score')).toBe(false);
    expect(findMarks([...sheet, obj('reg', [...cross(500, 0), ...cross(500, 90)])], layers).tooMany).toBe(true);
    expect(findMarks([obj('cut', [part])], layers).marks).toEqual([]);
  });
  it('the measured sheet: marks land where the laser found them, with stretch and skew', () => {
    const design = findMarks(sheet, layers).marks.map((m) => m.at);
    const laser = [LASER.bl, LASER.tl, LASER.tr];
    const m = fitMarks(design, laser)!;
    design.forEach((p, i) => near(applyAffine(m, p), laser[i]));
    const info = fitInfo(m, design, laser);
    expect(info.scaleY).toBeCloseTo(1.0027, 4);
    expect(info.scaleX).toBeCloseTo(1.0008, 4);
    expect(Math.abs(info.skew)).toBeCloseTo(0.2, 1);
    expect(info.bad).toBe(false);
    const out = transformDesign(sheet, m);
    findMarks(out, layers).marks.forEach((q, i) => near(q.at, laser[i]));
    near(worldPaths(out[0])[0][0], applyAffine(m, part[0]));
    // Two marks cannot stretch the design: the second one stays 1 mm off
    const two = fitMarks(design.slice(0, 2), laser.slice(0, 2))!;
    const off = applyAffine(two, design[1]);
    expect(Math.hypot(off.x - LASER.tl.x, off.y - LASER.tl.y)).toBeGreaterThan(1);
  });
  it('two marks turn and move without stretching', () => {
    const design = [{ x: 10, y: 10 }, { x: 110, y: 10 }];
    const laser = [{ x: 15, y: 13 }, { x: 15, y: 114 }];
    const m = fitMarks(design, laser)!;
    near(applyAffine(m, design[0]), laser[0]);
    near(applyAffine(m, design[1]), { x: 15, y: 113 });
    const info = fitInfo(m, design, laser);
    expect(info.angle).toBeCloseTo(90);
    expect(info.scaleX).toBeCloseTo(1.01);
    expect(info.skew).toBeCloseTo(0);
  });
  it('refuses a wrong mark and marks on one line', () => {
    const design = findMarks(sheet, layers).marks.map((m) => m.at);
    const swapped = [LASER.bl, LASER.tr, LASER.tl];
    expect(fitInfo(fitMarks(design, swapped)!, design, swapped).bad).toBe(true);
    const far = [LASER.bl, { x: 1.2, y: 360 }, LASER.tr];
    expect(fitInfo(fitMarks(design, far)!, design, far).bad).toBe(true);
    expect(fitMarks([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }], design)).toBeNull();
  });
  it('guesses the next mark from the recorded ones and from the last sheet', () => {
    const design = findMarks(sheet, layers).marks.map((m) => m.at);
    const laser = [LASER.bl, LASER.tl, LASER.tr];
    near(guessMark(0, design, [null, null, null]), design[0]);
    // First mark known: the others follow within 2 mm; two known: within 1.5 mm
    const g1 = guessMark(1, design, [laser[0], null, null]);
    expect(Math.hypot(g1.x - laser[1].x, g1.y - laser[1].y)).toBeLessThan(2);
    const g2 = guessMark(2, design, [laser[0], laser[1], null]);
    expect(Math.hypot(g2.x - laser[2].x, g2.y - laser[2].y)).toBeLessThan(1.8);
    // Next sheet with the same marks, drawn elsewhere on the bed, lying 0.5 mm further right
    const last = { design, laser };
    const moved = design.map((p) => ({ x: p.x - 4, y: p.y + 6 }));
    near(guessMark(0, moved, [null, null, null], last), laser[0]);
    near(guessMark(1, moved, [{ x: 3.2, y: 0.7 }, null, null], last), { x: 1.7, y: 373.7 });
    // Other marks: the last sheet says nothing
    near(guessMark(0, [design[0], design[1], { x: 200, y: 200 }], [null, null, null], last), design[0]);
  });
  it('top marks past the reach: first guesses fit, and the board shift is told', () => {
    // Imported 10 mm from the corner: the top crosses are drawn at Y 384.5, the machine reaches 379
    const design = [{ x: 12.5, y: 12.5 }, { x: 12.5, y: 384.5 }, { x: 384.5, y: 384.5 }];
    const reach = { w: 410, h: 379 };
    near(guessMark(0, design, [null, null, null], null, reach), { x: 12.5, y: 7 });
    near(guessMark(1, design, [null, null, null], null, reach), { x: 12.5, y: 379 });
    // Board where sheet 1 lay: all reachable
    expect(marksOutOfReach(design, [LASER.bl, null, null], null, 410, 379).out).toEqual([]);
    // Board 11 mm higher: the top marks are out, move it down
    const r = marksOutOfReach(design, [{ x: 2.7, y: 11.7 }, null, null], null, 410, 379);
    expect(r.out).toEqual([1, 2]);
    expect(r.shift!.y).toBeCloseTo(-4.7);
    expect(marksOutOfReach(design, [{ x: 2.7, y: 5 }, null, null], null, 410, 360).shift).toBeNull();
    expect(marksOutOfReach(design, [null, null, null], null, 410, 379).out).toEqual([]);
  });
  it('says how far to move the board', () => {
    const b = (minX: number, maxX: number, minY: number, maxY: number) => ({ minX, maxX, minY, maxY });
    expect(shiftToFit(b(1, 377, 0, 376), 410, 379)).toEqual({ x: 0, y: 0 });
    expect(shiftToFit(b(-0.8, 377, -1.3, 376), 410, 379)).toEqual({ x: 0.8, y: 1.3 });
    expect(shiftToFit(b(5, 377, 6, 383.02), 410, 379)).toEqual({ x: 0, y: -4.1 });
    expect(shiftToFit(b(5, 377, -1, 383), 410, 379)).toBeNull();
  });
  it('grid copies become plain paths, bent with the rest', () => {
    const it0 = { ...obj('cut', [part]), copies: { cols: 2, rows: 1, gapX: 5, gapY: 0 } };
    const [o] = transformDesign([it0], { a: 1, b: 0, c: 0, d: 1, e: 3, f: 0 });
    expect(o.copies.cols).toBe(1);
    expect(worldPaths(o).map((p) => p[0].x)).toEqual([53, 98]);
  });
});
