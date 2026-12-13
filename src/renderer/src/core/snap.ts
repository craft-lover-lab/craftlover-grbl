import type { Bounds, Polyline, Pt } from './types';

/** What the cursor snapped to */
export type SnapKind = 'vertex' | 'mid' | 'center' | 'cross';
export interface SnapPoint {
  p: Pt;
  kind: SnapKind;
  /** The object it belongs to */
  id: string;
}
interface Seg {
  a: Pt;
  b: Pt;
  id: string;
  /** Path index inside the object (segments of the same path never "cross" at their joints) */
  pi: number;
}

export interface SnapIndex {
  cell: number;
  pts: Map<string, SnapPoint[]>;
  segs: Map<string, Seg[]>;
}

/** Above this many vertices only object corners and centres are offered (keeps big imports fast) */
export const SNAP_MAX_VERTICES = 60000;
/** Segments shorter than this get no midpoint (curves are made of many tiny segments) */
const MID_MIN = 1;

const key = (x: number, y: number) => `${x},${y}`;

/**
 * Snap targets of the objects on the canvas: vertices, midpoints of straight segments, object
 * centres, and (looked up near the cursor) crossings of two segments. Kept in a grid of `cell` mm.
 */
export function buildSnapIndex(objs: { id: string; paths: Polyline[]; b: Bounds }[], cell = 10): SnapIndex {
  const ix: SnapIndex = { cell, pts: new Map(), segs: new Map() };
  const addPt = (s: SnapPoint) => {
    const k = key(Math.floor(s.p.x / cell), Math.floor(s.p.y / cell));
    const l = ix.pts.get(k);
    if (l) l.push(s);
    else ix.pts.set(k, [s]);
  };
  const total = objs.reduce((n, o) => n + o.paths.reduce((m, pl) => m + pl.length, 0), 0);
  const detail = total <= SNAP_MAX_VERTICES;
  for (const o of objs) {
    const { b } = o;
    if (!Number.isFinite(b.minX)) continue;
    addPt({ p: { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }, kind: 'center', id: o.id });
    if (!detail) {
      for (const p of [
        { x: b.minX, y: b.minY },
        { x: b.maxX, y: b.minY },
        { x: b.maxX, y: b.maxY },
        { x: b.minX, y: b.maxY },
      ])
        addPt({ p, kind: 'vertex', id: o.id });
      continue;
    }
    o.paths.forEach((pl, pi) => {
      pl.forEach((p, i) => {
        // The closing point of a closed path repeats the first one
        if (i === pl.length - 1 && i > 0 && Math.hypot(p.x - pl[0].x, p.y - pl[0].y) < 1e-9) return;
        addPt({ p, kind: 'vertex', id: o.id });
      });
      for (let i = 0; i + 1 < pl.length; i++) {
        const a = pl[i];
        const c = pl[i + 1];
        if (Math.hypot(c.x - a.x, c.y - a.y) >= MID_MIN) addPt({ p: { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }, kind: 'mid', id: o.id });
        const s: Seg = { a, b: c, id: o.id, pi };
        const x0 = Math.floor(Math.min(a.x, c.x) / cell);
        const x1 = Math.floor(Math.max(a.x, c.x) / cell);
        const y0 = Math.floor(Math.min(a.y, c.y) / cell);
        const y1 = Math.floor(Math.max(a.y, c.y) / cell);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > 2500) continue; // absurdly long segment: no crossings
        for (let x = x0; x <= x1; x++)
          for (let y = y0; y <= y1; y++) {
            const k = key(x, y);
            const l = ix.segs.get(k);
            if (l) l.push(s);
            else ix.segs.set(k, [s]);
          }
      }
    });
  }
  return ix;
}

const WEIGHT: Record<SnapKind, number> = { vertex: 1, cross: 1, center: 1.15, mid: 1.25 };

/** The snap target nearest to `m` within `tol` mm (objects in `skip` are ignored), or null. */
export function findSnap(ix: SnapIndex, m: Pt, tol: number, skip?: Set<string>): SnapPoint | null {
  const c = ix.cell;
  const x0 = Math.floor((m.x - tol) / c);
  const x1 = Math.floor((m.x + tol) / c);
  const y0 = Math.floor((m.y - tol) / c);
  const y1 = Math.floor((m.y + tol) / c);
  let best: SnapPoint | null = null;
  let bestScore = Infinity;
  const consider = (s: SnapPoint) => {
    if (skip?.has(s.id)) return;
    const d = Math.hypot(s.p.x - m.x, s.p.y - m.y);
    if (d > tol) return;
    const score = d * WEIGHT[s.kind];
    if (score < bestScore) (bestScore = score), (best = s);
  };
  const near: Seg[] = [];
  const seen = new Set<Seg>();
  for (let x = x0; x <= x1; x++)
    for (let y = y0; y <= y1; y++) {
      for (const s of ix.pts.get(key(x, y)) ?? []) consider(s);
      for (const s of ix.segs.get(key(x, y)) ?? []) {
        if (seen.has(s) || skip?.has(s.id)) continue;
        seen.add(s);
        if (segDist(m, s.a, s.b) <= tol) near.push(s);
      }
    }
  // Crossings of the segments near the cursor (a handful at most)
  const list = near.slice(0, 200);
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const s = list[i];
      const u = list[j];
      if (s.id === u.id && s.pi === u.pi) continue;
      const p = crossPoint(s.a, s.b, u.a, u.b);
      if (p) consider({ p, kind: 'cross', id: s.id });
    }
  return best;
}

function segDist(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + dx * k), p.y - (a.y + dy * k));
}

/** Crossing point of two segments (not at a shared end), or null */
export function crossPoint(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return { x: a.x + rx * t, y: a.y + ry * t };
}

/** A straight edge of the objects being dragged (world mm, at the drag start) */
export interface MovingEdge {
  a: Pt;
  b: Pt;
}

/** Straight edges of the dragged objects worth snapping (≥ 1 mm), longest first, at most `max`. */
export function movingEdges(paths: Polyline[], max = 1500): MovingEdge[] {
  const out: (MovingEdge & { l: number })[] = [];
  for (const pl of paths)
    for (let i = 0; i + 1 < pl.length; i++) {
      const l = Math.hypot(pl[i + 1].x - pl[i].x, pl[i + 1].y - pl[i].y);
      if (l >= MID_MIN) out.push({ a: pl[i], b: pl[i + 1], l });
    }
  out.sort((u, v) => v.l - u.l);
  return out.slice(0, max).map(({ a, b }) => ({ a, b }));
}

/** Edges at most this far from parallel (radians) can lie on each other */
const PARALLEL = 0.01;

/**
 * Edge snapping while dragging: when a straight edge of the dragged objects (moved by `d`) runs
 * parallel to an edge of another object, within `tol` mm and side by side, adjust `d` so the two
 * lie exactly on one line. A second, crossing pair of edges (e.g. the vertical sides after the
 * horizontal ones) is lined up too, by sliding along the first. Returns the new delta and the
 * edges it snapped to (for display), or null when nothing is near.
 */
export function findEdgeSnap(ix: SnapIndex, moving: MovingEdge[], d: Pt, tol: number, skip?: Set<string>): { d: Pt; edges: [Pt, Pt][] } | null {
  if (!moving.length) return null;
  type Hit = { n: Pt; u: Pt; dist: number; seg: Seg };
  const pairs: Hit[] = [];
  const c = ix.cell;
  for (const e of moving) {
    const a = { x: e.a.x + d.x, y: e.a.y + d.y };
    const b = { x: e.b.x + d.x, y: e.b.y + d.y };
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    const n = { x: -u.y, y: u.x };
    const x0 = Math.floor((Math.min(a.x, b.x) - tol) / c);
    const x1 = Math.floor((Math.max(a.x, b.x) + tol) / c);
    const y0 = Math.floor((Math.min(a.y, b.y) - tol) / c);
    const y1 = Math.floor((Math.max(a.y, b.y) + tol) / c);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) continue;
    const seen = new Set<Seg>();
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (const s of ix.segs.get(key(x, y)) ?? []) {
          if (seen.has(s) || skip?.has(s.id)) continue;
          seen.add(s);
          const sl = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
          if (sl < MID_MIN) continue;
          // Parallel (either direction)?
          const cross = ((s.b.x - s.a.x) * u.y - (s.b.y - s.a.y) * u.x) / sl;
          if (Math.abs(cross) > PARALLEL) continue;
          // Signed distance from the moving edge's line to the other edge (its middle)
          const mx = (s.a.x + s.b.x) / 2;
          const my = (s.a.y + s.b.y) / 2;
          const dist = (mx - a.x) * n.x + (my - a.y) * n.y;
          if (Math.abs(dist) > tol) continue;
          // Side by side: their extents along the edge overlap
          const t0 = (s.a.x - a.x) * u.x + (s.a.y - a.y) * u.y;
          const t1 = (s.b.x - a.x) * u.x + (s.b.y - a.y) * u.y;
          if (Math.min(L, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1)) <= 1e-6) continue;
          pairs.push({ n, u, dist, seg: s });
        }
  }
  if (!pairs.length) return null;
  pairs.sort((p, q) => Math.abs(p.dist) - Math.abs(q.dist));
  const first = pairs[0];
  let out = { x: d.x + first.n.x * first.dist, y: d.y + first.n.y * first.dist };
  const edges: [Pt, Pt][] = [[first.seg.a, first.seg.b]];
  // A crossing pair: slide along the first edge so it lines up as well
  for (const p of pairs.slice(1)) {
    const along = first.u.x * p.n.x + first.u.y * p.n.y;
    if (Math.abs(along) < 0.5) continue;
    // Distance left after the first correction
    const left = p.dist - (first.n.x * p.n.x + first.n.y * p.n.y) * first.dist;
    if (Math.abs(left) > tol) continue;
    const t = left / along;
    out = { x: out.x + first.u.x * t, y: out.y + first.u.y * t };
    edges.push([p.seg.a, p.seg.b]);
    break;
  }
  return { d: out, edges };
}
