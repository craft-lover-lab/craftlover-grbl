import ClipperLib from 'clipper-lib';
import type { Bounds, Pt } from './types';

/**
 * Contour nesting ("true nest"): parts are placed by their real outlines, not their boxes.
 *
 * For every part to place, the positions where it would touch an already placed part are
 * the no-fit polygon (NFP) = placed ⊕ (−part) (Minkowski sum). The allowed positions are
 * the container's inner-fit rectangle minus all NFPs; the part goes to the vertex of that
 * region that keeps the whole layout most compact (smallest bounding box, then bottom-left).
 * Parts are tried at every allowed rotation. A time budget lets an optimiser try other
 * part orders and keep the best layout.
 */

/** Clipper works on integers: 1 unit = 1 µm. */
const SCALE = 1000;
type Path = ClipperLib.Path;
type Paths = ClipperLib.Paths;

export interface NestShape {
  /** Outer outlines of the part in bed coordinates (mm); holes are ignored */
  polys: Pt[][];
  /** False = only moved, never rotated (e.g. contains a picture) */
  rotatable: boolean;
}

export interface NestInput {
  shapes: NestShape[];
  /** Area to nest into (mm) */
  container: Bounds;
  /** Fixed outlines to keep clear of (other objects on the bed) */
  obstacles: Pt[][];
  /** Minimum gap between parts (mm) */
  spacing: number;
  /** Minimum gap from the container edge (mm) */
  margin: number;
  /** Rotations allowed (degrees), e.g. [0, 90, 180, 270] */
  rotations: number[];
  /** Keep adding copies of the parts until nothing more fits */
  fill: boolean;
  /** Upper limit on the number of parts placed in fill mode */
  maxParts?: number;
  /**
   * Prefer positions where straight edges lie on edges already placed, so the shared line can be
   * cut once (with no gap between parts). Trades a little compactness for shared length.
   */
  sharedEdges?: boolean;
}

/** Part `shape` rotated by `angle` (degrees, about the bed origin) then moved by (x, y) mm. */
export interface Placement {
  shape: number;
  angle: number;
  x: number;
  y: number;
}

export interface NestResult {
  placements: Placement[];
  /** Parts that did not fit (not in fill mode) */
  unplaced: number[];
  /** Box around the placed parts (mm) */
  bounds: Bounds | null;
  /** Length of edges shared between parts (mm), with sharedEdges */
  shared?: number;
  /** What the shared edges are worth in the layout score (mm²) */
  bonus?: number;
}

// ---------- geometry helpers ----------

const toPath = (pl: Pt[]): Path => {
  const ring = pl.length > 1 && pl[0].x === pl[pl.length - 1].x && pl[0].y === pl[pl.length - 1].y ? pl.slice(0, -1) : pl;
  return ring.map((p) => ({ X: Math.round(p.x * SCALE), Y: Math.round(p.y * SCALE) }));
};

function clip(type: ClipperLib.ClipType, subject: Paths, clipPaths: Paths, fill = ClipperLib.PolyFillType.pftNonZero): Paths {
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  if (clipPaths.length) c.AddPaths(clipPaths, ClipperLib.PolyType.ptClip, true);
  const out: Paths = [];
  c.Execute(type, out, fill, fill);
  return out;
}

function offset(paths: Paths, delta: number): Paths {
  const co = new ClipperLib.ClipperOffset(2, 0.05 * SCALE);
  co.AddPaths(paths, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const out: Paths = [];
  co.Execute(out, delta);
  return out;
}

/** Ramer–Douglas–Peucker on a closed ring (integer coordinates). */
function simplifyRing(ring: Path, tol: number): Path {
  if (ring.length <= 8) return ring;
  const dist = (p: ClipperLib.IntPoint, a: ClipperLib.IntPoint, b: ClipperLib.IntPoint) => {
    const dx = b.X - a.X;
    const dy = b.Y - a.Y;
    const l = Math.hypot(dx, dy);
    return l ? Math.abs(dy * p.X - dx * p.Y + b.X * a.Y - b.Y * a.X) / l : Math.hypot(p.X - a.X, p.Y - a.Y);
  };
  const rdp = (pts: Path): Path => {
    let best = 0;
    let idx = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = dist(pts[i], pts[0], pts[pts.length - 1]);
      if (d > best) (best = d), (idx = i);
    }
    if (best <= tol) return [pts[0], pts[pts.length - 1]];
    return [...rdp(pts.slice(0, idx + 1)).slice(0, -1), ...rdp(pts.slice(idx))];
  };
  // Split the ring at its farthest point from the first vertex so both halves are open chains
  let far = 0;
  let fd = -1;
  ring.forEach((p, i) => {
    const d = Math.hypot(p.X - ring[0].X, p.Y - ring[0].Y);
    if (d > fd) (fd = d), (far = i);
  });
  const a = rdp(ring.slice(0, far + 1));
  const b = rdp([...ring.slice(far), ring[0]]);
  const out = [...a.slice(0, -1), ...b.slice(0, -1)];
  return out.length >= 3 ? out : ring;
}

/**
 * The part as it is nested: outer outlines grown by half the gap (so two parts keep the full
 * gap between them) and simplified. The simplification tolerance is added to the growth so
 * the simplified outline still covers the real one.
 */
export function nestOutline(polys: Pt[][], grow: number): Paths {
  const rings = polys.map(toPath).filter((r) => r.length >= 3);
  // Same orientation for all, so NonZero merges everything into outer outlines
  for (const r of rings) if (!ClipperLib.Clipper.Orientation(r)) r.reverse();
  let merged = clip(ClipperLib.ClipType.ctUnion, rings, []);
  if (grow > 0) merged = offset(merged, grow * SCALE);
  // Holes are dropped (parts are not nested inside other parts' holes)
  merged = merged.filter((r) => ClipperLib.Clipper.Orientation(r));
  const out: Paths = [];
  for (const r0 of merged) {
    const r = ClipperLib.Clipper.CleanPolygon(r0, 0.02 * SCALE);
    if (r.length < 3) continue;
    // 0.15 mm, coarser (up to 0.5 mm) for very detailed outlines: the no-fit polygons grow with
    // the product of the point counts
    let tol = 0.15 * SCALE;
    let s = simplifyRing(r, tol);
    while (s.length > MAX_POINTS && tol < 0.5 * SCALE) {
      tol = Math.min(0.5 * SCALE, tol * 1.5);
      s = simplifyRing(r, tol);
    }
    // Simplifying may cut inwards by up to `tol`: grow that ring back so it still covers the part
    if (s.length < r.length) {
      for (const q of offset([s], tol)) if (ClipperLib.Clipper.Orientation(q)) out.push(q);
    } else {
      out.push(r);
    }
  }
  return out;
}

/** Points per nested outline above which the simplification gets coarser */
const MAX_POINTS = 120;

function rotate(paths: Paths, deg: number): Paths {
  if (!deg) return paths;
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return paths.map((r) => r.map((p) => ({ X: Math.round(p.X * c - p.Y * s), Y: Math.round(p.X * s + p.Y * c) })));
}

interface IBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
function boxOf(paths: Paths): IBox {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of paths)
    for (const p of r) {
      if (p.X < b.minX) b.minX = p.X;
      if (p.Y < b.minY) b.minY = p.Y;
      if (p.X > b.maxX) b.maxX = p.X;
      if (p.Y > b.maxY) b.maxY = p.Y;
    }
  return b;
}
const shift = (paths: Paths, dx: number, dy: number): Paths => paths.map((r) => r.map((p) => ({ X: p.X + dx, Y: p.Y + dy })));

/**
 * Minkowski sum of two closed outlines (their borders swept along each other). Same result as
 * Clipper's MinkowskiSum, but the edge-by-edge quads are merged per edge of `a` and then in
 * pairs: one union of all n×m overlapping quads takes minutes for outlines of a few hundred
 * points, this takes well under a second.
 */
function minkowski(b: Path, a: Path): Paths {
  let level: Paths[] = [];
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    const quads: Paths = [];
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j];
      const b2 = b[(j + 1) % b.length];
      const q = [
        { X: a1.X + b1.X, Y: a1.Y + b1.Y },
        { X: a2.X + b1.X, Y: a2.Y + b1.Y },
        { X: a2.X + b2.X, Y: a2.Y + b2.Y },
        { X: a1.X + b2.X, Y: a1.Y + b2.Y },
      ];
      // All the same way round: with NonZero, a reversed quad would cancel the others
      if (!ClipperLib.Clipper.Orientation(q)) q.reverse();
      quads.push(q);
    }
    level.push(clip(ClipperLib.ClipType.ctUnion, quads, []));
  }
  while (level.length > 1) {
    const next: Paths[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? clip(ClipperLib.ClipType.ctUnion, [...level[i], ...level[i + 1]], []) : level[i]);
    level = next;
  }
  return level[0] ?? [];
}

/** Positions of B (its offset) where B touches/overlaps A: A ⊕ (−B). */
function noFitPolygon(A: Paths, B: Paths): Paths {
  const parts: Paths = [];
  for (const b of B) {
    const neg = b.map((p) => ({ X: -p.X, Y: -p.Y }));
    for (const a of A) {
      // The sum of the outlines sweeps the border; the interior of A shifted by one point of −B fills the middle
      for (const q of minkowski(neg, a)) if (q.length >= 3) parts.push(q);
      parts.push(a.map((p) => ({ X: p.X + neg[0].X, Y: p.Y + neg[0].Y })));
    }
  }
  for (const r of parts) if (!ClipperLib.Clipper.Orientation(r)) r.reverse();
  // Shrunk by a few µm: touching is allowed, and an exact fit (a zero-width gap) stays a
  // usable position instead of vanishing from the free area
  return offset(clip(ClipperLib.ClipType.ctUnion, parts, []), -TOUCH);
}
/** Overlap allowed between touching parts (µm) */
const TOUCH = 5;

// ---------- the nester ----------

interface Prepared {
  /** Outline per allowed angle */
  rot: Map<number, { paths: Paths; box: IBox }>;
  area: number;
  /** Outline length (µm) */
  perimeter: number;
  /** Shared edges: the real outline per angle (not simplified), to slide parts into contact */
  exact?: Map<number, Paths>;
}

interface Placed {
  shape: number;
  angle: number;
  dx: number;
  dy: number;
  box: IBox;
  /** Shared edge length with the parts placed before it (mm) and its score bonus (mm²) */
  shared: number;
  bonus: number;
}

export class Nester {
  private prep: Prepared[];
  private obstacles: Paths;
  private inner: IBox;
  private nfpCache = new Map<string, Paths>();
  private exactObstacles: Paths = [];

  constructor(private input: NestInput) {
    const grow = Math.max(0, input.spacing) / 2;
    const angles = [...new Set((input.rotations.length ? input.rotations : [0]).map((a) => ((Math.round(a * 1000) / 1000) % 360 + 360) % 360))];
    this.prep = input.shapes.map((s) => {
      const base = nestOutline(s.polys, grow);
      const rot = new Map<number, { paths: Paths; box: IBox }>();
      for (const a of s.rotatable ? angles : [0]) {
        const paths = rotate(base, a);
        rot.set(a, { paths, box: boxOf(paths) });
      }
      const area = base.reduce((t, r) => t + Math.abs(ClipperLib.Clipper.Area(r)), 0);
      const perimeter = base.reduce((t, r) => t + r.reduce((u, p, i) => u + Math.hypot(r[(i + 1) % r.length].X - p.X, r[(i + 1) % r.length].Y - p.Y), 0), 0);
      let exact: Map<number, Paths> | undefined;
      if (input.sharedEdges) {
        const ex = exactOutline(s.polys);
        exact = new Map([...rot.keys()].map((a) => [a, rotate(ex, a)]));
      }
      return { rot, area, perimeter, exact };
    });
    // Only the outer outlines of the other objects, simplified like the parts: their engraving
    // (text, details) lies inside and would make every no-fit polygon huge and very slow
    this.obstacles = input.obstacles.length ? nestOutline(input.obstacles, grow) : [];
    if (input.sharedEdges && input.obstacles.length) this.exactObstacles = exactOutline(input.obstacles);
    // Parts are grown by half the gap, so the edge only needs the rest of the margin
    const inset = Math.max(0, input.margin - grow) * SCALE;
    const c = input.container;
    this.inner = { minX: c.minX * SCALE + inset, minY: c.minY * SCALE + inset, maxX: c.maxX * SCALE - inset, maxY: c.maxY * SCALE - inset };
  }

  /** Default order: biggest parts first. */
  defaultOrder(): number[] {
    return this.prep.map((_, i) => i).sort((a, b) => this.prep[b].area - this.prep[a].area);
  }

  private nfp(a: number, aa: number, b: number, ba: number): Paths {
    const k = `${a}:${aa}|${b}:${ba}`;
    let v = this.nfpCache.get(k);
    if (!v) {
      v = noFitPolygon(this.prep[a].rot.get(aa)!.paths, this.prep[b].rot.get(ba)!.paths);
      this.nfpCache.set(k, v);
    }
    return v;
  }

  /** Best position for one part next to the ones already placed, or null when it does not fit. */
  private placeOne(shape: number, placed: Placed[], obstacleNfp: Map<number, Paths>, total: IBox | null): Placed | null {
    let best: { p: Placed; score: number[] } | null = null;
    const pr = this.prep[shape];
    // Shared edges: a full edge as long as the part is wide is worth half its area
    const weight = this.input.sharedEdges ? (0.5 * Math.sqrt(pr.area)) / SCALE : 0;
    const maxBonus = weight * (pr.perimeter / SCALE);
    for (const [angle, { paths, box }] of pr.rot) {
      if (!paths.length) continue;
      // Inner-fit rectangle: offsets that keep the part inside the container
      const x0 = this.inner.minX - box.minX;
      const x1 = this.inner.maxX - box.maxX;
      const y0 = this.inner.minY - box.minY;
      const y1 = this.inner.maxY - box.maxY;
      if (x1 < x0 || y1 < y0) continue;
      const ifp: Path = [
        { X: x0, Y: y0 },
        { X: Math.max(x1, x0 + 1), Y: y0 },
        { X: Math.max(x1, x0 + 1), Y: Math.max(y1, y0 + 1) },
        { X: x0, Y: Math.max(y1, y0 + 1) },
      ];
      const forbidden: Paths = [];
      for (const q of placed) {
        for (const r of shift(this.nfp(q.shape, q.angle, shape, angle), q.dx, q.dy)) forbidden.push(r);
      }
      const ob = this.obstacleNfpFor(shape, angle, obstacleNfp);
      for (const r of ob) forbidden.push(r);
      const free = forbidden.length ? clip(ClipperLib.ClipType.ctDifference, [ifp], forbidden) : [ifp];
      for (const r of free)
        for (const v of r) {
          const pb = { minX: box.minX + v.X, minY: box.minY + v.Y, maxX: box.maxX + v.X, maxY: box.maxY + v.Y };
          const t = total
            ? { minX: Math.min(total.minX, pb.minX), minY: Math.min(total.minY, pb.minY), maxX: Math.max(total.maxX, pb.maxX), maxY: Math.max(total.maxY, pb.maxY) }
            : pb;
          // Compact first (box area, in mm²), then as low and as far left as possible
          const area = ((t.maxX - t.minX) / SCALE) * ((t.maxY - t.minY) / SCALE);
          let shared = 0;
          let bonus = 0;
          if (weight > 0 && placed.length && !(best && Math.round(area - maxBonus) > best.score[0])) {
            shared = sharedLength(paths, v, pb, placed, (q) => this.prep[q.shape].rot.get(q.angle)!.paths) / SCALE;
            bonus = weight * shared;
          }
          const score = [Math.round(area - bonus), Math.round(pb.minY / 100), pb.minX];
          if (!best || less(score, best.score)) best = { p: { shape, angle, dx: v.X, dy: v.Y, box: pb, shared, bonus }, score };
        }
    }
    return best?.p ?? null;
  }

  private obstacleNfpFor(shape: number, angle: number, cache: Map<number, Paths>): Paths {
    if (!this.obstacles.length) return [];
    const k = shape * 1000 + angle;
    let v = cache.get(k);
    if (!v) {
      v = noFitPolygon(this.obstacles, this.prep[shape].rot.get(angle)!.paths);
      cache.set(k, v);
    }
    return v;
  }

  private obstacleCache = new Map<number, Paths>();

  /**
   * Slide a placed part down, then left, then down again until its real outline touches its
   * neighbours. The nester works on simplified outlines grown by up to 0.5 mm, which leaves a
   * thin gap; closing it makes straight edges coincide, so the shared line can be cut once.
   */
  private settle(p: Placed, placed: Placed[]): Placed {
    const ex = this.prep[p.shape].exact?.get(p.angle);
    if (!ex?.length) return p;
    const own = boxOf(ex);
    const hits = (dx: number, dy: number) => {
      const b = { minX: own.minX + dx, minY: own.minY + dy, maxX: own.maxX + dx, maxY: own.maxY + dy };
      if (b.minX < this.inner.minX - TOUCH || b.minY < this.inner.minY - TOUCH) return true;
      const me = shift(ex, dx, dy);
      const near = (o: Paths, ob: IBox) => ob.minX < b.maxX && ob.maxX > b.minX && ob.minY < b.maxY && ob.maxY > b.minY && overlapArea(me, o) > OVERLAP_AREA;
      for (const q of placed) {
        const qe = this.prep[q.shape].exact?.get(q.angle);
        if (!qe) continue;
        const qb = boxOf(qe);
        if (near(shift(qe, q.dx, q.dy), { minX: qb.minX + q.dx, minY: qb.minY + q.dy, maxX: qb.maxX + q.dx, maxY: qb.maxY + q.dy })) return true;
      }
      return this.exactObstacles.length > 0 && near(this.exactObstacles, boxOf(this.exactObstacles));
    };
    let { dx, dy } = p;
    if (hits(dx, dy)) return p;
    for (const [ux, uy] of [[0, -1], [-1, 0], [0, -1]]) {
      // Largest free slide up to SETTLE_MAX, to the µm
      let lo = 0;
      let hi = SETTLE_MAX;
      if (!hits(dx + ux * hi, dy + uy * hi)) lo = hi;
      else
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if (hits(dx + ux * mid, dy + uy * mid)) hi = mid;
          else lo = mid;
        }
      dx += ux * lo;
      dy += uy * lo;
    }
    if (dx === p.dx && dy === p.dy) return p;
    const mx = dx - p.dx;
    const my = dy - p.dy;
    return { ...p, dx, dy, box: { minX: p.box.minX + mx, minY: p.box.minY + my, maxX: p.box.maxX + mx, maxY: p.box.maxY + my } };
  }

  /** One greedy layout for a given part order. */
  run(order: number[], onPart?: (done: number, total: number) => void): NestResult {
    const placed: Placed[] = [];
    const unplaced: number[] = [];
    let total: IBox | null = null;
    const add = (s: number) => {
      const p0 = this.placeOne(s, placed, this.obstacleCache, total);
      onPart?.(placed.length + unplaced.length + (p0 ? 1 : 0), order.length);
      if (!p0) return false;
      const p = this.input.sharedEdges ? this.settle(p0, placed) : p0;
      placed.push(p);
      total = total
        ? { minX: Math.min(total.minX, p.box.minX), minY: Math.min(total.minY, p.box.minY), maxX: Math.max(total.maxX, p.box.maxX), maxY: Math.max(total.maxY, p.box.maxY) }
        : { ...p.box };
      return true;
    };
    for (const s of order) if (!add(s)) unplaced.push(s);
    if (this.input.fill) {
      const max = this.input.maxParts ?? 500;
      const fits = order.filter((s) => !unplaced.includes(s));
      let more = fits.length > 0;
      while (more && placed.length < max) {
        more = false;
        for (const s of fits) {
          if (placed.length >= max) break;
          if (add(s)) more = true;
        }
      }
    }
    const t = total as IBox | null;
    return {
      placements: placed.map((p) => ({ shape: p.shape, angle: p.angle, x: p.dx / SCALE, y: p.dy / SCALE })),
      unplaced: this.input.fill ? [] : unplaced,
      bounds: t ? { minX: t.minX / SCALE, minY: t.minY / SCALE, maxX: t.maxX / SCALE, maxY: t.maxY / SCALE } : null,
      shared: placed.reduce((n, p) => n + p.shared, 0),
      bonus: placed.reduce((n, p) => n + p.bonus, 0),
    };
  }

  /** Larger is better: more parts placed, then a smaller box around them. */
  static score(r: NestResult): number[] {
    const b = r.bounds;
    return [r.placements.length, b ? -Math.round((b.maxX - b.minX) * (b.maxY - b.minY) - (r.bonus ?? 0)) : 0];
  }
}

/** How far a part may slide to close the gap left by simplified outlines (µm) */
const SETTLE_MAX = 600;
/** Overlap area that still counts as touching (µm²): 0.0004 mm² */
const OVERLAP_AREA = 400;

/** The part's real outer outline (merged, holes dropped, not simplified). */
function exactOutline(polys: Pt[][]): Paths {
  const rings = polys.map(toPath).filter((r) => r.length >= 3);
  for (const r of rings) if (!ClipperLib.Clipper.Orientation(r)) r.reverse();
  return clip(ClipperLib.ClipType.ctUnion, rings, [])
    .filter((r) => ClipperLib.Clipper.Orientation(r))
    .map((r) => ClipperLib.Clipper.CleanPolygon(r, 0.002 * SCALE))
    .filter((r) => r.length >= 3);
}

function overlapArea(a: Paths, b: Paths): number {
  return clip(ClipperLib.ClipType.ctIntersection, a, b).reduce((t, r) => t + Math.abs(ClipperLib.Clipper.Area(r)), 0);
}

/** Edges closer than this (µm) and parallel count as one line */
const SHARE_TOL = 20;

/**
 * Length (µm) of the part's edges, moved by `v`, that run along edges of parts already placed
 * (parallel, on the same line within SHARE_TOL, overlapping).
 */
function sharedLength(paths: Paths, v: { X: number; Y: number }, pb: IBox, placed: Placed[], outline: (q: Placed) => Paths): number {
  let total = 0;
  for (const q of placed) {
    const b = q.box;
    if (b.minX > pb.maxX + SHARE_TOL || b.maxX < pb.minX - SHARE_TOL || b.minY > pb.maxY + SHARE_TOL || b.maxY < pb.minY - SHARE_TOL) continue;
    const other = outline(q);
    for (const r of paths)
      for (let i = 0; i < r.length; i++) {
        const ax = r[i].X + v.X;
        const ay = r[i].Y + v.Y;
        const bx = r[(i + 1) % r.length].X + v.X;
        const by = r[(i + 1) % r.length].Y + v.Y;
        const L = Math.hypot(bx - ax, by - ay);
        if (L < 1000) continue; // edges under 1 mm: curves, not worth it
        const ux = (bx - ax) / L;
        const uy = (by - ay) / L;
        for (const o of other)
          for (let j = 0; j < o.length; j++) {
            const cx = o[j].X + q.dx;
            const cy = o[j].Y + q.dy;
            const dx = o[(j + 1) % o.length].X + q.dx;
            const dy = o[(j + 1) % o.length].Y + q.dy;
            // Both ends of the other edge on this edge's line?
            if (Math.abs((cx - ax) * uy - (cy - ay) * ux) > SHARE_TOL || Math.abs((dx - ax) * uy - (dy - ay) * ux) > SHARE_TOL) continue;
            const t0 = (cx - ax) * ux + (cy - ay) * uy;
            const t1 = (dx - ax) * ux + (dy - ay) * uy;
            const lo = Math.max(0, Math.min(t0, t1));
            const hi = Math.min(L, Math.max(t0, t1));
            if (hi > lo) total += hi - lo;
          }
      }
  }
  return total;
}

function less(a: number[], b: number[]) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
export const better = (a: NestResult, b: NestResult | null) => !b || less(Nester.score(b), Nester.score(a));

/**
 * Nest within a time budget: the biggest-first layout, then random variations of the part
 * order (swaps); the best layout is kept. `onBest` is called whenever it improves; returning
 * true from `shouldStop` ends the search early (the best so far is returned).
 */
export function nest(
  input: NestInput,
  timeMs: number,
  onBest?: (r: NestResult, tries: number) => void,
  shouldStop?: () => boolean,
  rnd: () => number = Math.random,
  onFirstPart?: (done: number, total: number) => void,
): NestResult {
  const n = new Nester(input);
  const start = Date.now();
  let order = n.defaultOrder();
  // The first layout can take a while with many detailed parts: report each part placed
  let best = n.run(order, onFirstPart);
  let tries = 1;
  onBest?.(best, tries);
  // Only one part type: the order cannot change anything
  if (input.shapes.length < 2) return best;
  while (Date.now() - start < timeMs && !(shouldStop?.() ?? false)) {
    const next = [...order];
    const swaps = 1 + Math.floor(rnd() * 2);
    for (let k = 0; k < swaps; k++) {
      const i = Math.floor(rnd() * next.length);
      const j = Math.floor(rnd() * next.length);
      [next[i], next[j]] = [next[j], next[i]];
    }
    const r = n.run(next);
    tries++;
    if (better(r, best)) {
      best = r;
      order = next;
      onBest?.(best, tries);
    }
  }
  return best;
}

/** Apply a placement to a point: rotate about the bed origin, then move. */
export function placePoint(p: Pt, pl: Pick<Placement, 'angle' | 'x' | 'y'>): Pt {
  if (!pl.angle) return { x: p.x + pl.x, y: p.y + pl.y };
  const a = (pl.angle * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  // Same rounding as the nester (µm), so the result matches the computed layout
  const rx = Math.round(p.x * SCALE * c - p.y * SCALE * s) / SCALE;
  const ry = Math.round(p.x * SCALE * s + p.y * SCALE * c) / SCALE;
  return { x: rx + pl.x, y: ry + pl.y };
}
