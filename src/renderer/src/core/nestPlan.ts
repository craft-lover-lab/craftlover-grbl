import type { Bounds, Item, Polyline, Pt } from './types';
import { copyOffsets, itemBounds, pathsBounds, uid } from './geometry';
import { isClosedPath, itemWithPaths, worldPaths } from './nodes';
import { freshGroups, groupItems, splitParts } from './group';
import { placePoint, type NestInput, type NestResult } from './nest';

/** What the user picks in the nesting dialog. */
export interface NestOptions {
  /** Nest into the whole bed, or into the selected rectangle */
  area: 'bed' | 'rect';
  spacing: number;
  margin: number;
  /** Rotation step in degrees; 0 = no rotation */
  rotateStep: number;
  /** Split objects into their separate shapes first (e.g. 6 bookmarks in one object) */
  split: boolean;
  /** Keep adding copies until the area is full */
  fill: boolean;
  /** Keep clear of the other objects on the bed */
  avoidOthers: boolean;
  /** Search time (ms) */
  timeMs: number;
  /** Parts touch (no gap) and straight edges are lined up so a shared line is cut once */
  sharedEdges?: boolean;
}

export const DEFAULT_NEST: NestOptions = { area: 'bed', spacing: 2, margin: 2, rotateStep: 90, split: true, fill: false, avoidOthers: true, timeMs: 3000 };

const COPIES_1 = { cols: 1, rows: 1, gapX: 5, gapY: 5 };

/** A part to nest: one outline object with everything that lies inside it (its engraving). */
export interface Cluster {
  items: Item[];
  /** Original object each item came from (pieces of one split object are grouped again) */
  from: Map<string, string>;
}

export interface NestPlan {
  input: NestInput;
  clusters: Cluster[];
  /** Ids of the objects that are replaced by the result */
  replaced: Set<string>;
  /** Rectangle used as the area (kept as it is) */
  containerId: string | null;
}

const rectOf = (b: Bounds): Polyline => {
  // Lines and very thin objects still take a little room
  const minX = b.minX;
  const minY = b.minY;
  const maxX = Math.max(b.maxX, b.minX + 0.2);
  const maxY = Math.max(b.maxY, b.minY + 0.2);
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
    { x: minX, y: minY },
  ];
};

/** Outer outlines of an object on the bed (closed paths; open lines and pictures as their box). */
export function itemOutlines(it: Item): Polyline[] {
  if (it.kind !== 'vector' || !it.paths?.length) return [rectOf(itemBounds(it))];
  const out: Polyline[] = [];
  for (const pl of worldPaths(it)) out.push(isClosedPath(pl) && pl.length > 3 ? pl : rectOf(pathsBounds([pl])));
  return out;
}

function inside(p: Pt, poly: Polyline) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** Copies in a grid become separate objects, so each can be placed on its own. */
function expandCopies(it: Item): Item[] {
  const offs = copyOffsets(it);
  if (offs.length <= 1) return [it];
  return offs.map((o, k) => ({ ...it, id: k === 0 ? it.id : uid(), x: o.x, y: o.y, copies: COPIES_1 }));
}

/** Split into separate shapes (an outline keeps its holes); text and shapes stay whole when they are one piece. */
function splitItem(it: Item): Item[] {
  if (it.kind !== 'vector' || !it.paths?.length) return [it];
  const parts = splitParts(worldPaths(it));
  if (parts.length < 2) return [it];
  return parts.map((pp) => itemWithPaths({ ...it, id: uid(), copies: COPIES_1 }, pp));
}

/**
 * Turn the selection into parts: every object that is not inside another one is a part,
 * and objects inside it (engraving inside a cut outline) move with it.
 */
export function buildNestPlan(all: Item[], selectedIds: Set<string>, o: NestOptions, bed: { w: number; h: number }): NestPlan | { error: 'nothing' | 'noRect' } {
  const sel = all.filter((i) => selectedIds.has(i.id));
  // The area: the whole bed, or the biggest selected rectangle
  let containerId: string | null = null;
  let container: Bounds = { minX: 0, minY: 0, maxX: bed.w, maxY: bed.h };
  if (o.area === 'rect') {
    const rects = sel.filter((i) => i.shape?.type === 'rect');
    if (!rects.length) return { error: 'noRect' };
    const r = rects.reduce((a, b) => (a.w * a.h >= b.w * b.h ? a : b));
    containerId = r.id;
    container = { minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h };
  }
  const from = new Map<string, string>();
  const pieces: Item[] = [];
  for (const it of sel) {
    if (it.id === containerId) continue;
    for (const c of expandCopies(it))
      for (const p of o.split ? splitItem(c) : [c]) {
        from.set(p.id, it.id);
        pieces.push(p);
      }
  }
  if (!pieces.length) return { error: 'nothing' };

  // Containment: each piece hangs on the smallest closed outline (of another piece) around its centre
  const info = pieces.map((it) => {
    const outl = itemOutlines(it);
    const b = itemBounds(it);
    return { it, outl, b, area: (b.maxX - b.minX) * (b.maxY - b.minY), closed: it.kind === 'vector' && outl.some((pl) => isClosedPath(pl)) };
  });
  const parent = new Map<number, number>();
  const order = info.map((_, i) => i).sort((a, b) => info[a].area - info[b].area);
  for (const i of order) {
    const me = info[i];
    const c = { x: (me.b.minX + me.b.maxX) / 2, y: (me.b.minY + me.b.maxY) / 2 };
    let best = -1;
    for (const j of order) {
      if (j === i) continue;
      const o2 = info[j];
      if (o2.area <= me.area || !o2.closed) continue;
      if (o2.b.minX > me.b.minX + 0.01 || o2.b.maxX < me.b.maxX - 0.01 || o2.b.minY > me.b.minY + 0.01 || o2.b.maxY < me.b.maxY - 0.01) continue;
      if (!o2.outl.some((pl) => inside(c, pl))) continue;
      if (best < 0 || o2.area < info[best].area) best = j;
    }
    if (best >= 0) parent.set(i, best);
  }
  const root = (i: number): number => {
    let r = i;
    for (let k = 0; k < 1000 && parent.has(r); k++) r = parent.get(r)!;
    return r;
  };
  // A group moves as one part: the roots of its members hang on its biggest root
  const merged = new Map<number, number[]>();
  const byGroup = new Map<string, Set<number>>();
  info.forEach((x, i) => {
    const g = x.it.groupId;
    if (!g) return;
    if (!byGroup.has(g)) byGroup.set(g, new Set());
    byGroup.get(g)!.add(root(i));
  });
  for (const rs of byGroup.values()) {
    if (rs.size < 2) continue;
    const list = [...rs].sort((a, b) => info[b].area - info[a].area);
    for (const r of list.slice(1)) parent.set(r, list[0]);
    merged.set(list[0], list.slice(1));
  }
  const groups = new Map<number, number[]>();
  info.forEach((_, i) => {
    const r = root(i);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  });
  const clusters: Cluster[] = [];
  const shapes: NestInput['shapes'] = [];
  for (const [r, members] of groups) {
    const items = [info[r], ...members.filter((m) => m !== r).map((m) => info[m])];
    clusters.push({ items: items.map((x) => x.it), from: new Map(items.map((x) => [x.it.id, from.get(x.it.id)!])) });
    // The part's outline is its root object's (children lie inside it); pictures cannot rotate
    shapes.push({ polys: [...info[r].outl, ...(merged.get(r) ?? []).flatMap((m) => info[m].outl)], rotatable: o.rotateStep > 0 && items.every((x) => x.it.kind === 'vector') });
  }

  const replaced = new Set(sel.filter((i) => i.id !== containerId).map((i) => i.id));
  const obstacles: Polyline[] = [];
  if (o.avoidOthers)
    for (const it of all) {
      if (selectedIds.has(it.id)) continue;
      const b = itemBounds(it);
      if (b.maxX < container.minX || b.minX > container.maxX || b.maxY < container.minY || b.minY > container.maxY) continue;
      for (const pl of itemOutlines(it)) obstacles.push(pl);
    }

  const rotations = o.rotateStep > 0 ? Array.from({ length: Math.max(1, Math.round(360 / o.rotateStep)) }, (_, k) => k * o.rotateStep).filter((a) => a < 360) : [0];
  return {
    input: { shapes, container, obstacles, spacing: o.sharedEdges ? 0 : o.spacing, margin: o.margin, rotations, fill: o.fill, sharedEdges: !!o.sharedEdges },
    clusters,
    replaced,
    containerId,
  };
}

function moveItem(it: Item, pl: { angle: number; x: number; y: number }): Item {
  if (!pl.angle || it.kind !== 'vector') return { ...it, x: it.x + pl.x, y: it.y + pl.y };
  return itemWithPaths(it, worldPaths(it).map((path) => path.map((p) => placePoint(p, pl))));
}

/**
 * The objects after nesting: every placed part moved/rotated (copies get new ids), the pieces
 * of each split object grouped again per part. Parts that did not fit are put next to the area.
 */
export function applyNestResult(all: Item[], plan: NestPlan, r: NestResult): { items: Item[]; placed: number; unplaced: number; ids: string[] } {
  const out: Item[] = [];
  const seen = new Set<number>();
  const regroup = (cl: Cluster, moved: Item[]) => {
    // Pieces of one original object inside this part become one object again
    const byFrom = new Map<string, Item[]>();
    moved.forEach((m, k) => {
      const key = `${cl.from.get(cl.items[k].id)}|${m.layerId}`;
      const g = byFrom.get(key);
      if (g) g.push(m);
      else byFrom.set(key, [m]);
    });
    const res: Item[] = [];
    for (const [key, g] of byFrom) {
      const name = all.find((i) => i.id === key.split('|')[0])?.name ?? g[0].name;
      const grp = g.length > 1 ? groupItems(g, name) : null;
      res.push(grp ?? { ...g[0], name: g.length === 1 && g[0].name ? g[0].name : name });
    }
    return res;
  };
  for (const p of r.placements) {
    const cl = plan.clusters[p.shape];
    const first = !seen.has(p.shape);
    seen.add(p.shape);
    // Copies (fill mode) get groups of their own
    const moved = (first ? cl.items : freshGroups(cl.items.map((it) => ({ ...it, id: uid() })))).map((it) => moveItem(it, p));
    out.push(...regroup(cl, moved));
  }
  // Not placed: stacked to the right of the area, so they do not overlap the layout
  let y = plan.input.container.minY;
  const x = plan.input.container.maxX + 10;
  for (const s of r.unplaced) {
    const cl = plan.clusters[s];
    const b = cl.items.reduce(
      (acc, it) => {
        const ib = itemBounds(it);
        return { minX: Math.min(acc.minX, ib.minX), minY: Math.min(acc.minY, ib.minY), maxX: Math.max(acc.maxX, ib.maxX), maxY: Math.max(acc.maxY, ib.maxY) };
      },
      { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
    );
    out.push(...regroup(cl, cl.items.map((it) => moveItem(it, { angle: 0, x: x - b.minX, y: y - b.minY }))));
    y += b.maxY - b.minY + 5;
  }
  // Keep the objects where they were in the list (the first replaced one marks the place)
  const at = all.findIndex((i) => plan.replaced.has(i.id));
  const rest = all.filter((i) => !plan.replaced.has(i.id));
  const pos = Math.max(0, Math.min(rest.length, at < 0 ? rest.length : all.slice(0, at).filter((i) => !plan.replaced.has(i.id)).length));
  return { items: [...rest.slice(0, pos), ...out, ...rest.slice(pos)], placed: r.placements.length, unplaced: r.unplaced.length, ids: out.map((i) => i.id) };
}
