import type { Bounds, Item, Layer, Polyline, Pt } from './types';
import { copyOffsets, itemBounds, placedPaths } from './geometry';
import { itemWithPaths, worldPaths } from './nodes';
import { transformItem } from './transform';
import { twoPointFit } from './laserTools';

/**
 * Print & Cut: the laser finds 2 or 3 printed marks, and the whole design is bent onto the print.
 *
 * Two marks can only turn and move the design. Three also correct a print (or a machine) whose
 * axes are not exactly square or whose X and Y lengths are slightly off, so use three on big sheets.
 */

/** x' = a·x + b·y + e ; y' = c·x + d·y + f */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}
export const applyAffine = (m: Affine, p: Pt): Pt => ({ x: m.a * p.x + m.b * p.y + m.e, y: m.c * p.x + m.d * p.y + m.f });

export type Corner = 'bl' | 'tl' | 'tr' | 'br';
export interface Mark {
  /** Centre in the design (mm) */
  at: Pt;
  /** Which corner of the sheet it is at; undefined when the marks are not at corners */
  corner?: Corner;
}

/** Layer colour our cut files use for the registration crosses */
export const MARK_COLOR = '#ff00ff';

const len = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

/** Small crosses among the paths: two straight lines of the same length, square to each other, with one middle. */
export function findCrosses(paths: Polyline[]): Pt[] {
  const segs = paths
    .filter((p) => p.length === 2)
    .map(([p, q]) => ({ l: len(p, q), dx: q.x - p.x, dy: q.y - p.y, mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, used: false }))
    .filter((s) => s.l >= 2 && s.l <= 20);
  const out: Pt[] = [];
  segs.forEach((s, i) => {
    if (s.used) return;
    for (let j = i + 1; j < segs.length; j++) {
      const o = segs[j];
      if (o.used || Math.abs(o.mid.x - s.mid.x) > 0.1 || Math.abs(o.mid.y - s.mid.y) > 0.1) continue;
      if (Math.abs(o.l - s.l) > 0.1 * s.l || Math.abs(s.dx * o.dx + s.dy * o.dy) > 0.05 * s.l * o.l) continue;
      s.used = o.used = true;
      out.push(s.mid);
      break;
    }
  });
  return out;
}

/** Name the marks by corner and put them in the order the laser visits them (around the sheet). */
export function orderMarks(pts: Pt[]): Mark[] {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const marks: Mark[] = pts.map((at) => ({ at, corner: `${at.y > cy ? 't' : 'b'}${at.x > cx ? 'r' : 'l'}` as Corner }));
  const order: Corner[] = ['bl', 'tl', 'tr', 'br'];
  // Two marks at one corner (e.g. a pair side by side in the middle): names would mislead
  if (new Set(marks.map((m) => m.corner)).size < marks.length) return pts.map((at) => ({ at }));
  return marks.sort((p, q) => order.indexOf(p.corner!) - order.indexOf(q.corner!));
}

/**
 * The registration crosses of the design: those in the mark colour, otherwise the layer that holds
 * exactly 3 or 4 crosses (the most spread-out one). `tooMany`: more than one sheet is open.
 */
export function findMarks(items: Item[], layers: Layer[]): { marks: Mark[]; layerId?: string; tooMany?: boolean } {
  const found = layers
    .map((l) => ({ l, pts: findCrosses(items.filter((i) => i.layerId === l.id && i.kind === 'vector').flatMap(worldPaths)) }))
    .filter((f) => f.pts.length >= 2);
  const spread = (pts: Pt[]) => Math.max(...pts.map((p) => len(pts[0], p)));
  const own = found.find((f) => f.l.color.toLowerCase() === MARK_COLOR);
  const hit = own ?? found.filter((f) => f.pts.length === 3 || f.pts.length === 4).sort((p, q) => spread(q.pts) - spread(p.pts))[0];
  if (!hit) return { marks: [] };
  if (hit.pts.length > 4) return { marks: [], tooMany: true };
  // Three marks give the full correction
  return { marks: orderMarks(hit.pts).slice(0, 3), layerId: hit.l.id };
}

/** Nothing but crosses on this layer: it can be switched off after aligning (the marks are not cut). */
export function onlyCrosses(items: Item[], layerId: string): boolean {
  const own = items.filter((i) => i.layerId === layerId);
  if (own.some((i) => i.kind !== 'vector')) return false;
  const paths = own.flatMap(worldPaths);
  return paths.length > 0 && findCrosses(paths).length * 2 === paths.length;
}

/** Design → machine from 2 marks (turn + move) or 3 marks (also stretch and skew). Null: marks on one spot or line. */
export function fitMarks(design: Pt[], laser: Pt[]): Affine | null {
  if (design.length < 3) {
    const r = twoPointFit(design[0], design[1], laser[0], laser[1]);
    if (!r) return null;
    const t = (r.angle * Math.PI) / 180;
    const [a, c] = [Math.cos(t), Math.sin(t)];
    const p = design[0];
    return { a, b: -c, c, d: a, e: laser[0].x - a * p.x + c * p.y, f: laser[0].y - c * p.x - a * p.y };
  }
  const [p, q, r] = design;
  const [P, Q, R] = laser;
  const u = { x: q.x - p.x, y: q.y - p.y };
  const v = { x: r.x - p.x, y: r.y - p.y };
  const det = u.x * v.y - v.x * u.y;
  // Nearly on one line: nothing to hold the design across that line
  if (Math.abs(det) < 0.1 * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y) || Math.abs(det) < 1) return null;
  const U = { x: Q.x - P.x, y: Q.y - P.y };
  const V = { x: R.x - P.x, y: R.y - P.y };
  const a = (U.x * v.y - V.x * u.y) / det;
  const b = (V.x * u.x - U.x * v.x) / det;
  const c = (U.y * v.y - V.y * u.y) / det;
  const d = (V.y * u.x - U.y * v.x) / det;
  return { a, b, c, d, e: P.x - a * p.x - b * p.y, f: P.y - c * p.x - d * p.y };
}

export interface FitInfo {
  /** Degrees the design is turned (its X direction) */
  angle: number;
  /** Real length compared with the design (1 = exact) */
  scaleX: number;
  scaleY: number;
  /** How far X and Y are from square (degrees) */
  skew: number;
  /** Too far from the design to be a real print: a wrong mark was recorded */
  bad: boolean;
}

/** More than this (as a fraction, and in degrees) cannot come from printing or the machine */
const MAX_SCALE = 0.02;
const MAX_SKEW = 1.5;

export function fitInfo(m: Affine, design: Pt[], laser: Pt[]): FitInfo {
  const deg = (r: number) => (r * 180) / Math.PI;
  const wrap = (x: number) => ((x + 540) % 360) - 180;
  const angle = deg(Math.atan2(m.c, m.a));
  const skew = wrap(deg(Math.atan2(-m.b, m.d)) - angle);
  // Two marks never stretch the design: report how far apart they really are
  const two = design.length < 3 ? len(laser[0], laser[1]) / len(design[0], design[1]) : 0;
  const scaleX = two || Math.hypot(m.a, m.c);
  const scaleY = two || Math.hypot(m.b, m.d);
  const bad = Math.abs(scaleX - 1) > MAX_SCALE || Math.abs(scaleY - 1) > MAX_SCALE || Math.abs(skew) > MAX_SKEW || m.a * m.d - m.b * m.c <= 0;
  return { angle, scaleX, scaleY, skew, bad };
}

/** What was measured on the last sheet, to start the search for the next one */
export interface LastMarks {
  design: Pt[];
  laser: Pt[];
}

/**
 * Where mark `i` probably is: at the same place as on the last sheet when that sheet had the same
 * marks, else where it is in the design; corrected by the marks already recorded on this sheet.
 * Before anything is recorded the guesses are moved together into the machine's reach: an imported
 * design starts 10 mm from the corner, which alone can put its top marks out of reach.
 */
export function guessMark(i: number, design: Pt[], rec: (Pt | null)[], last?: LastMarks | null, reach?: { w: number; h: number }): Pt {
  const same =
    !!last &&
    last.design?.length === design.length &&
    last.laser?.length === design.length &&
    design.every((p, k) => Math.abs(p.x - design[0].x - (last.design[k].x - last.design[0].x)) < 0.5 && Math.abs(p.y - design[0].y - (last.design[k].y - last.design[0].y)) < 0.5);
  const est = same ? last!.laser : design;
  const known = rec.map((r, k) => (r && k !== i ? k : -1)).filter((k) => k >= 0);
  if (!known.length) {
    const s = reach && shiftToFit(ptsBounds(est), reach.w, reach.h);
    return s ? { x: est[i].x + s.x, y: est[i].y + s.y } : est[i];
  }
  if (known.length >= 2) {
    const m = fitMarks([est[known[0]], est[known[1]]], [rec[known[0]]!, rec[known[1]]!]);
    if (m) return applyAffine(m, est[i]);
  }
  const k = known[0];
  return { x: est[i].x + rec[k]!.x - est[k].x, y: est[i].y + rec[k]!.y - est[k].y };
}

const ptsBounds = (pts: Pt[]): Bounds => ({
  minX: Math.min(...pts.map((p) => p.x)),
  minY: Math.min(...pts.map((p) => p.y)),
  maxX: Math.max(...pts.map((p) => p.x)),
  maxY: Math.max(...pts.map((p) => p.y)),
});

/** A guess is this good (mm) once one mark is recorded: a print can be slightly stretched or turned */
export const GUESS_TOL = 2;

/**
 * With a mark recorded, the board's place is known: marks still to come that the laser cannot
 * reach, and how far the board must move so all of them can be (null: they never fit).
 */
export function marksOutOfReach(design: Pt[], rec: (Pt | null)[], last: LastMarks | null | undefined, w: number, h: number): { out: number[]; shift: Pt | null } {
  if (!rec.some(Boolean)) return { out: [], shift: null };
  const at = design.map((_, i) => rec[i] ?? guessMark(i, design, rec, last));
  const past = (p: Pt) => Math.max(-p.x, -p.y, p.x - w, p.y - h);
  return { out: at.flatMap((p, i) => (!rec[i] && past(p) > GUESS_TOL ? [i] : [])), shift: shiftToFit(ptsBounds(at), w, h) };
}

const COPIES_1 = { cols: 1, rows: 1, gapX: 5, gapY: 5 };

/** Bend the whole design (grid copies become plain paths). Pictures are turned and stretched, not skewed. */
export function transformDesign(items: Item[], m: Affine): Item[] {
  return items.flatMap((it) => {
    const spots = copyOffsets(it);
    if (it.kind === 'vector') {
      if (!it.paths) return [it];
      const paths = spots.flatMap((o) => placedPaths(it, o)).map((pl) => pl.map((p) => applyAffine(m, p)));
      return [{ ...itemWithPaths(it, paths), copies: COPIES_1 }];
    }
    const angle = (Math.atan2(m.c, m.a) * 180) / Math.PI;
    const kx = Math.hypot(m.a, m.c);
    const ky = Math.hypot(m.b, m.d);
    return spots.map((o, k) => {
      const r = Math.abs(angle) < 1e-6 ? it : transformItem({ ...it, w: it.w * kx, h: it.h * ky }, angle);
      const [w, h] = r === it ? [it.w * kx, it.h * ky] : [r.w, r.h];
      const c = applyAffine(m, { x: o.x + it.w / 2, y: o.y + it.h / 2 });
      return { ...r, id: k ? `${it.id}-${k}` : it.id, w, h, x: c.x - w / 2, y: c.y - h / 2, copies: COPIES_1 };
    });
  });
}

/** Centres of 2 or 3 selected objects, for designs whose marks are not crosses */
export function marksFromObjects(items: Item[]): Mark[] {
  if (items.length < 2 || items.length > 3) return [];
  return orderMarks(
    items.map((i) => {
      const b = itemBounds(i);
      return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    }),
  );
}

/**
 * How far the board must move (mm, rounded up to 0.1) so the job fits the machine: {0, 0} when it
 * already fits, null when the job is bigger than the machine can reach.
 */
export function shiftToFit(b: Bounds, w: number, h: number): Pt | null {
  const axis = (lo: number, hi: number, max: number) => {
    if (lo >= -0.01 && hi <= max + 0.01) return 0;
    const d = lo < 0 ? Math.ceil(-lo * 10 - 1e-6) / 10 : -Math.ceil((hi - max) * 10 - 1e-6) / 10;
    return lo + d >= -0.01 && hi + d <= max + 0.01 ? d : null;
  };
  const x = axis(b.minX, b.maxX, w);
  const y = axis(b.minY, b.maxY, h);
  return x === null || y === null ? null : { x, y };
}
