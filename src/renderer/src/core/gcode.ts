import type { Bounds, Item, JobOptions, Layer, MachineProfile, Polyline, Pt } from './types';
import { anchorPoint, copyOffsets, isEmpty, itemsBounds, placedPaths } from './geometry';
import { DEFAULT_OPTIMIZE, orderCutPaths, userLines } from './optimize';
import { rotaryScale, scaleY } from './laserTools';
import { rasterize, type Raster } from './raster';
import { kerfOffset } from './kerf';
import { scanOffsetFor } from './scanOffset';
import { addTabs, isClosed } from './designTools';
import { leadAndOvercut, perforate } from './cutPaths';
import { orderCells, planScan, type ScanCell } from './scanPlan';

const f = (n: number) => {
  const s = n.toFixed(3);
  return s.replace(/\.?0+$/, '') || '0';
};

/** Objects that actually take part in a job: on an existing, enabled layer. */
export function activeItems(items: Item[], layers: Layer[]): Item[] {
  // Tool layers (T1/T2) never run
  const on = new Set(layers.filter((l) => l.enabled && !l.toolLayer).map((l) => l.id));
  return items.filter((i) => on.has(i.layerId));
}

/** A vector object turned by `angle` degrees around its own centre (cached, so its raster is too). */
const turned = new WeakMap<object, Map<string, Item>>();
function rotatedVector(it: Item, angle: number): Item {
  let m = turned.get(it.paths!);
  if (!m) turned.set(it.paths!, (m = new Map()));
  const k = [angle.toFixed(3), it.w, it.h, it.srcW, it.srcH].join('|');
  const hit = m.get(k);
  if (hit) return hit;
  if (m.size > 8) m.clear();
  const t = (angle * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const rot = placedPaths(it, { x: -it.w / 2, y: -it.h / 2 }).map((pl) => pl.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos })));
  const b = rot.reduce((a, pl) => pl.reduce((q, p) => ({ minX: Math.min(q.minX, p.x), minY: Math.min(q.minY, p.y), maxX: Math.max(q.maxX, p.x), maxY: Math.max(q.maxY, p.y) }), a), {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  });
  const w = Math.max(0.01, b.maxX - b.minX);
  const h = Math.max(0.01, b.maxY - b.minY);
  const r: Item = { ...it, paths: rot.map((pl) => pl.map((p) => ({ x: p.x - b.minX, y: p.y - b.minY }))), srcW: w, srcH: h, w, h };
  m.set(k, r);
  return r;
}

/** Offset applied to the whole job, depending on the origin mode. */
export function jobOffset(items: Item[], opt: JobOptions): Pt {
  if (opt.originMode === 'absolute') return { x: 0, y: 0 };
  const b = itemsBounds(items);
  if (isEmpty(b)) return { x: 0, y: 0 };
  const a = anchorPoint(b, opt.anchor);
  const to = startPoint(opt);
  return { x: to.x - a.x, y: to.y - a.y };
}

/** Where the job starts from (and returns to): X0 Y0, the head position, or the user origin. */
export function startPoint(opt: JobOptions): Pt {
  if (opt.originMode === 'current') return { ...opt.currentPos };
  if (opt.originMode === 'user') return { ...(opt.userOrigin ?? { x: 0, y: 0 }) };
  return { x: 0, y: 0 };
}

export function jobBounds(items: Item[], opt: JobOptions): Bounds {
  const b = itemsBounds(items);
  const o = jobOffset(items, opt);
  return { minX: b.minX + o.x, minY: b.minY + o.y, maxX: b.maxX + o.x, maxY: b.maxY + o.y };
}

/**
 * Work to run, in the user's layer order (top of the list runs first). Disabled layers are skipped.
 * Objects with their own speed/power override (e.g. material-test cells) form separate groups
 * that use the layer settings merged with the override.
 */
export function orderedWork(items: Item[], layers: Layer[]) {
  const out: { layer: Layer; items: Item[] }[] = [];
  for (const l of layers) {
    if (!l.enabled || l.toolLayer) continue;
    // Groups: same override, priority and power scale. Lower priority runs first.
    const groups = new Map<string, { prio: number; its: Item[] }>();
    for (const it of items) {
      if (it.layerId !== l.id) continue;
      const prio = it.priority ?? 0;
      const scale = it.powerScale ?? 100;
      const k = `${prio}|${scale}|${it.override ? JSON.stringify(it.override) : ''}`;
      const g = groups.get(k);
      if (g) g.its.push(it);
      else groups.set(k, { prio, its: [it] });
    }
    const sorted = [...groups.values()].sort((a, b) => a.prio - b.prio);
    for (const { its } of sorted) {
      const it = its[0];
      let layer = it.override ? { ...l, ...it.override } : l;
      const scale = it.powerScale ?? 100;
      const scaled = (x: Layer) => (scale !== 100 ? { ...x, power: Math.max(0, Math.min(100, (x.power * scale) / 100)) } : x);
      layer = scaled(layer);
      out.push({ layer, items: its });
      // Sub-layers: more operations on the same objects (images take no vector operations)
      const vec = its.filter((i) => i.kind === 'vector');
      for (const sub of l.subs ?? []) {
        if (!sub.enabled || !vec.length) continue;
        const sl: Layer = scaled({
          ...l,
          mode: sub.mode,
          speed: sub.speed,
          power: sub.power,
          passes: sub.passes,
          lineInterval: sub.lineInterval ?? l.lineInterval,
          scanAngle: sub.scanAngle ?? 0,
          crossHatch: false,
          outline: false,
          kerf: 0,
          tabCount: 0,
          perforate: false,
          leadIn: 0,
          overcut: 0,
          subs: undefined,
          name: `${l.name} ›`,
        });
        out.push({ layer: sl, items: vec });
      }
    }
  }
  return out;
}

export interface GcodeResult {
  lines: string[];
  bounds: Bounds;
  /** Every X/Y the head is commanded to (overscan, travel and the return move included) */
  motion: Bounds;
  /** Estimated run time (seconds), ignoring acceleration */
  seconds: number;
  /** Toolpaths for the preview (offset already applied) */
  preview: { cut: Polyline[]; travel: Polyline[] };
}

export function generateJob(
  items: Item[],
  layers: Layer[],
  m: MachineProfile,
  opt: JobOptions,
  /** Injectable for tests (the real rasterizer needs a browser canvas) */
  deps: { rasterize?: typeof rasterize } = {},
): GcodeResult {
  const raster = deps.rasterize ?? rasterize;
  // Objects on disabled layers neither run nor move the anchor point
  items = activeItems(items, layers);
  const off = jobOffset(items, opt);
  const out: string[] = [];
  const cut: Polyline[] = [];
  const travel: Polyline[] = [];
  let pos: Pt = startPoint(opt);
  const startPos = { ...pos };
  let seconds = 0;
  const S = (layer: Layer, frac: number) => Math.round(Math.max(0, Math.min(1, frac)) * (layer.power / 100) * m.sMax);

  const g0 = (p: Pt) => {
    travel.push([pos, p]);
    seconds += (Math.hypot(p.x - pos.x, p.y - pos.y) / m.travelSpeed) * 60;
    out.push(`G0 X${f(p.x)} Y${f(p.y)}`);
    pos = p;
  };

  out.push('; CraftLover GRBL - G-code for GRBL 1.1 (laser mode $32=1)');
  out.push(`; Created ${new Date().toISOString()}`);
  // The machine's own start G-code runs first; the setup lines after it restore the modes the job relies on
  const startUser = userLines(m.startGcode);
  if (startUser.length) out.push('; Start G-code (machine settings)', ...startUser);
  out.push('G90 G21', 'G17', 'M5 S0');

  for (const { layer, items: its } of orderedWork(items, layers)) {
    out.push(`; ---- Layer ${layer.id} (${layer.mode}) speed ${layer.speed} mm/min, power ${layer.power}%, ${layer.passes} pass(es)`);
    // Air assist per layer (M8 on / M9 off) — only for machines that have it wired to coolant
    if (m.airAssist) out.push(layer.air ? 'M8' : 'M9');
    // M4 = dynamic power: GRBL lowers power when the head slows down in corners → more even lines.
    // M3 = constant power (the layer option): full power even while the head brakes — some
    // diode modules need it to cut evenly, and engraving at very low power can look more even.
    out.push(layer.constantPower ? 'M3 S0' : 'M4 S0');
    for (let pass = 0; pass < Math.max(1, layer.passes); pass++) {
      if (layer.passes > 1) out.push(`; Pass ${pass + 1}/${layer.passes}`);
      if (layer.mode === 'line') {
        traceGcode(its, layer, layer.kerf ?? 0, true);
      } else {
        // Fill: scan angle and cross-hatch (a second pass at 90°); images always scan along X
        const a0 = layer.mode === 'fill' ? (layer.scanAngle ?? 0) : 0;
        const angles = layer.mode === 'fill' && layer.crossHatch ? [a0, a0 + 90] : [a0];
        // Fill all at once: every vector object of the layer (copies included) scanned as one
        const scanItems = layer.mode === 'fill' && layer.fillAll ? fillTogether(its) : its;
        for (const a of angles)
          for (const it of scanItems) {
            if (Math.abs(a % 360) < 1e-9 || it.kind !== 'vector' || !it.paths) {
              const r = raster(it, layer);
              // Smart direction: hollow and thin shapes are split into cells scanned along X or Y
              const plan =
                layer.mode === 'fill' && it.kind === 'vector' && layer.smartScan !== false && !layer.crossHatch
                  ? planScan(r, (v) => S(layer, v) > 0, layer.overscan)
                  : null;
              for (const o of copyOffsets(it)) {
                const at = { x: o.x + off.x, y: o.y + off.y };
                if (plan) cellsGcode(r, plan, at, layer);
                else rasterGcode(r, at, layer);
              }
              continue;
            }
            // Rasterize the object turned by −a, then turn every scan line back by +a
            const rv = rotatedVector(it, -a);
            const r = raster(rv, layer);
            const t = (a * Math.PI) / 180;
            for (const o of copyOffsets(it)) {
              const c = { x: o.x + off.x + it.w / 2, y: o.y + off.y + it.h / 2 };
              rasterGcode(r, { x: c.x - rv.w / 2, y: c.y - rv.h / 2 }, layer, { c, cos: Math.cos(t), sin: Math.sin(t) });
            }
          }
        // Fill + outline: one more trace along the edges (same speed/power) makes them crisp
        if (layer.mode === 'fill' && layer.outline) {
          out.push('; Outline');
          traceGcode(its.filter((i) => i.kind === 'vector'), layer, 0, false);
        }
      }
    }
    out.push('M5 S0');
  }

  /** Follow the vector paths of the objects (cut / score / outline). `cutOpts`: tabs, lead-in, overcut, perforation. */
  function traceGcode(its: Item[], layer: Layer, kerf: number, cutOpts: boolean) {
    /** Paths per object copy (kept apart for "finish one object first") */
    const groups: Polyline[][] = [];
    const nTabs = cutOpts ? Math.max(0, Math.round(layer.tabCount ?? 0)) : 0;
    const lead = cutOpts ? Math.max(0, layer.leadIn ?? 0) : 0;
    const over = cutOpts ? Math.max(0, layer.overcut ?? 0) : 0;
    const perf = cutOpts && layer.perforate ? { on: layer.perfOn ?? 1, off: layer.perfOff ?? 1 } : null;
    for (const it of its)
      for (const o of copyOffsets(it)) {
        const all: Polyline[] = [];
        // Kerf: grow part outlines / shrink holes by half the beam width (per object, so
        // holes are recognised inside their own part)
        for (const pl of kerfOffset(placedPaths(it, { x: o.x + off.x, y: o.y + off.y }), kerf))
          // Holding tabs: leave short uncut gaps so parts stay in the sheet
          if (nTabs) all.push(...addTabs(pl, nTabs, layer.tabWidth ?? 0.5));
          else all.push(pl);
        groups.push(all);
      }
    // Closed paths of the layer tell material from scrap (where a lead-in may start)
    const areas = lead > 0 ? groups.flat().filter(isClosed) : [];
    const s = S(layer, 1);
    let first = true;
    for (const ordered of orderCutPaths(groups, pos, opt.optimize ?? DEFAULT_OPTIMIZE)) {
      if (ordered.length < 2) continue;
      const pl = lead > 0 || over > 0 ? leadAndOvercut(ordered, lead, over, areas) : ordered;
      g0(pl[0]);
      const moves = perf ? perforate(pl, perf.on, perf.off) : pl.slice(1).map((p) => ({ p, burn: true }));
      let curS = -1;
      let prev = pl[0];
      let piece: Polyline = [pl[0]];
      for (const mv of moves) {
        const sv = mv.burn ? s : 0;
        let line = `G1 X${f(mv.p.x)} Y${f(mv.p.y)}`;
        if (sv !== curS) line += ` S${sv}`;
        if (first) line += ` F${layer.speed}`;
        first = false;
        curS = sv;
        out.push(line);
        seconds += (Math.hypot(mv.p.x - prev.x, mv.p.y - prev.y) / layer.speed) * 60;
        // Preview: only the burnt pieces
        if (mv.burn) piece.push(mv.p);
        else {
          if (piece.length > 1) cut.push(piece);
          piece = [mv.p];
        }
        prev = mv.p;
      }
      if (piece.length > 1) cut.push(piece);
      pos = prev;
    }
  }

  /** Scan the cells of a smart-direction plan of raster `r` placed at `o`, nearest cell first. */
  function cellsGcode(r: Raster, plan: ScanCell[], o: Pt, layer: Layer) {
    const from = { c: (pos.x - o.x) / r.px, r: r.rows - 1 - (pos.y - o.y) / r.py };
    for (const cell of orderCells(plan, from)) {
      const w = cell.c1 - cell.c0 + 1;
      const h = cell.r1 - cell.r0 + 1;
      // The cell's box on the bed (row r1 is its lowest row)
      const bx = o.x + cell.c0 * r.px;
      const by = o.y + (r.rows - 1 - cell.r1) * r.py;
      if (!cell.vertical) {
        rasterGcode({ cols: w, rows: h, data: cell.data, px: r.px, py: r.py }, { x: bx, y: by }, layer);
        continue;
      }
      // Along Y: the cell turned by −90° (its columns become rows), scan lines turned back by +90°
      const t = new Float32Array(w * h);
      for (let rr = 0; rr < w; rr++) for (let k = 0; k < h; k++) t[rr * h + k] = cell.data[(h - 1 - k) * w + rr];
      const c = { x: bx + (w * r.px) / 2, y: by + (h * r.py) / 2 };
      rasterGcode({ cols: h, rows: w, data: t, px: r.py, py: r.px }, { x: c.x - (h * r.py) / 2, y: c.y - (w * r.px) / 2 }, layer, { c, cos: 0, sin: 1 });
    }
  }

  /** How far the head can go from `p` in direction (dx, dy) without leaving the bed (mm). */
  function room(p: Pt, dx: number, dy: number) {
    let t = Infinity;
    if (dx > 1e-9) t = Math.min(t, (m.bedW - p.x) / dx);
    if (dx < -1e-9) t = Math.min(t, -p.x / dx);
    if (dy > 1e-9) t = Math.min(t, (m.bedH - p.y) / dy);
    if (dy < -1e-9) t = Math.min(t, -p.y / dy);
    return Math.max(0, t);
  }

  /**
   * Scan a raster placed at `o`. With `rot`, the raster was made from the object turned by −a
   * around `c`: every point is turned back by +a, so the scan lines run at angle a.
   */
  function rasterGcode(r: Raster, o: Pt, layer: Layer, rot?: { c: Pt; cos: number; sin: number }) {
    let dirLTR = true;
    let firstF = true;
    // Bidirectional: the burn lags behind the head, so lines going right land a bit right and
    // lines going left a bit left. Shift every line back by the measured offset to line them up.
    const shift = layer.bidirectional ? (layer.scanOffset ?? scanOffsetFor(m, layer.speed)) : 0;
    const W = (u: number, v: number): Pt =>
      rot ? { x: rot.c.x + (u - rot.c.x) * rot.cos - (v - rot.c.y) * rot.sin, y: rot.c.y + (u - rot.c.x) * rot.sin + (v - rot.c.y) * rot.cos } : { x: u, y: v };
    /** A burn move along the scan line to u (only X changes when not rotated) */
    const g1 = (u: number, v: number, s: number, feed = '') => {
      const p = W(u, v);
      return rot ? `G1 X${f(p.x)} Y${f(p.y)} S${s}${feed}` : `G1 X${f(p.x)} S${s}${feed}`;
    };
    for (let row = r.rows - 1; row >= 0; row--) {
      // The bottom image row maps to the smallest Y
      const y = o.y + (r.rows - 1 - row + 0.5) * r.py;
      const base = row * r.cols;
      let a = -1;
      let b = -1;
      for (let c = 0; c < r.cols; c++)
        if (S(layer, r.data[base + c]) > 0) {
          if (a < 0) a = c;
          b = c;
        }
      if (a < 0) continue; // blank row → skip
      const ltr = layer.bidirectional ? dirLTR : true;
      const sh = ltr ? -shift : shift;
      const ox = o.x + sh;
      const xL = ox + a * r.px;
      const xR = ox + (b + 1) * r.px;
      // Overscan is shortened at the bed edges so the head never travels past X = 0 / X = bed width
      // (turned scan lines: along their own direction)
      const ovL = rot ? Math.min(layer.overscan, room(W(xL, y), -rot.cos, -rot.sin)) : Math.max(0, Math.min(layer.overscan, xL));
      const ovR = rot ? Math.min(layer.overscan, room(W(xR, y), rot.cos, rot.sin)) : Math.max(0, Math.min(layer.overscan, m.bedW - xR));
      g0(W(ltr ? xL - ovL : xR + ovR, y));
      out.push(g1(ltr ? xL : xR, y, 0, firstF ? ` F${layer.speed}` : ''));
      firstF = false;
      const order = ltr ? range(a, b) : range(a, b).reverse();
      // Runs of equal power along the line, in scan order
      const runs: { s: number; end: number; start: number }[] = [];
      for (const c of order) {
        const s = S(layer, r.data[base + c]);
        const edge = ltr ? ox + (c + 1) * r.px : ox + c * r.px;
        const begin = ltr ? ox + c * r.px : ox + (c + 1) * r.px;
        const last = runs[runs.length - 1];
        if (last && last.s === s) last.end = edge;
        else runs.push({ s, start: begin, end: edge });
      }
      // Fast whitespace: a long blank stretch inside the line is crossed with G0 (the head slows
      // down past the last dot, rapids across, and speeds up again before the next one)
      const ov = Math.max(0, layer.overscan);
      const minGap = Math.max(2 * ov + 2, 5);
      for (const run of runs) {
        const len = Math.abs(run.end - run.start);
        if (layer.fastWhitespace && run.s === 0 && len > minGap) {
          const dir = ltr ? 1 : -1;
          const a1 = run.start + dir * ov;
          const b1 = run.end - dir * ov;
          out.push(g1(a1, y, 0));
          pos = W(a1, y);
          g0(W(b1, y));
          seconds -= (Math.abs(b1 - a1) / layer.speed) * 60;
          out.push(g1(run.end, y, 0));
        } else out.push(g1(run.end, y, run.s));
      }
      const endX = ltr ? xR + ovR : xL - ovL;
      out.push(g1(endX, y, 0));
      cut.push([W(xL - sh, y), W(xR - sh, y)]);
      seconds += ((xR - xL + ovL + ovR) / layer.speed) * 60;
      pos = W(endX, y);
      dirLTR = !dirLTR;
    }
  }

  out.push('M5 S0');
  if (m.airAssist) out.push('M9');
  const finish = opt.finish ?? 'start';
  if (finish === 'start') g0(startPos);
  else if (finish === 'zero') g0({ x: 0, y: 0 });
  const endUser = userLines(m.endGcode);
  if (endUser.length) out.push('; End G-code (machine settings)', ...endUser);
  out.push('M2');
  // Rotary: Y turns the object, so every Y distance is scaled from surface mm to Y-axis mm
  const k = rotaryScale(m.rotary);
  const lines = k ? scaleY(out, k, startPos.y) : out;
  return { lines, bounds: jobBounds(items, opt), motion: gcodeBounds(lines), seconds, preview: { cut, travel } };
}

/** All vector objects (and their copies) merged into one object, so a fill scans them line by line together */
const geomIds = new WeakMap<object, number>();
let nextGeom = 1;
const geomId = (o: object) => geomIds.get(o) ?? (geomIds.set(o, nextGeom++), nextGeom - 1);
/** The merged object is cached, so its raster (cached by geometry) is reused between previews */
const togetherCache = new Map<string, Item>();
function fillTogether(its: Item[]): Item[] {
  const vec = its.filter((i) => i.kind === 'vector' && i.paths?.length);
  if (vec.length < 2 && !vec.some((i) => i.copies.cols * i.copies.rows > 1)) return its;
  const key = vec.map((i) => [geomId(i.paths!), i.x, i.y, i.w, i.h, i.srcW, i.srcH, i.copies.cols, i.copies.rows, i.copies.gapX, i.copies.gapY].join(',')).join(';');
  const hit = togetherCache.get(key);
  if (hit) return [...its.filter((i) => i.kind !== 'vector'), hit];
  const paths: Polyline[] = [];
  for (const it of vec) for (const o of copyOffsets(it)) paths.push(...placedPaths(it, o));
  const pb = paths.reduce((q, pl) => pl.reduce((r, p) => ({ minX: Math.min(r.minX, p.x), minY: Math.min(r.minY, p.y), maxX: Math.max(r.maxX, p.x), maxY: Math.max(r.maxY, p.y) }), q), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
  const merged: Item = {
    ...vec[0],
    id: `${vec[0].id}+all`,
    paths: paths.map((pl) => pl.map((p) => ({ x: p.x - pb.minX, y: p.y - pb.minY }))),
    srcW: Math.max(0.01, pb.maxX - pb.minX),
    srcH: Math.max(0.01, pb.maxY - pb.minY),
    w: Math.max(0.01, pb.maxX - pb.minX),
    h: Math.max(0.01, pb.maxY - pb.minY),
    x: pb.minX,
    y: pb.minY,
    copies: { cols: 1, rows: 1, gapX: 0, gapY: 0 },
  };
  if (togetherCache.size > 16) togetherCache.clear();
  togetherCache.set(key, merged);
  return [...its.filter((i) => i.kind !== 'vector'), merged];
}

function range(a: number, b: number) {
  const r: number[] = [];
  for (let i = a; i <= b; i++) r.push(i);
  return r;
}

/**
 * Trace the job's bounding box at very low power (M3 = constant power) to position the material.
 * framePower = 0 → move the head only, laser off.
 */
export function frameGcode(items: Item[], m: MachineProfile, opt: JobOptions, hull = false): string[] {
  const b = jobBounds(items, opt);
  if (isEmpty(b)) return [];
  const s = Math.round((m.framePower / 100) * m.sMax);
  const back = opt.originMode !== 'absolute' ? startPoint(opt) : null;
  // Rubber-band frame: the tight outline around everything instead of the bounding box
  const ring = hull ? jobHull(items, opt) : [];
  const pts =
    ring.length >= 3
      ? [...ring, ring[0]]
      : [
          { x: b.minX, y: b.minY },
          { x: b.maxX, y: b.minY },
          { x: b.maxX, y: b.maxY },
          { x: b.minX, y: b.maxY },
          { x: b.minX, y: b.minY },
        ];
  const lines = ['G90 G21', `G0 X${f(pts[0].x)} Y${f(pts[0].y)}`, s > 0 ? `M3 S${s}` : 'M5 S0'];
  pts.slice(1).forEach((p, i) => lines.push(`G1 X${f(p.x)} Y${f(p.y)}${i === 0 ? ` F${m.frameSpeed}` : ''}`));
  lines.push('M5 S0');
  if (back) lines.push(`G0 X${f(back.x)} Y${f(back.y)}`);
  const k = rotaryScale(m.rotary);
  return k ? scaleY(lines, k, startPoint(opt).y) : lines;
}

/** Convex hull (counter-clockwise, no repeated end point) of everything the job marks, placed like the job. */
export function jobHull(items: Item[], opt: JobOptions): Pt[] {
  const off = jobOffset(items, opt);
  const pts: Pt[] = [];
  for (const it of items)
    for (const o of copyOffsets(it)) {
      const at = { x: o.x + off.x, y: o.y + off.y };
      if (it.kind === 'vector' && it.paths?.length) for (const pl of placedPaths(it, at)) pts.push(...pl);
      else pts.push(at, { x: at.x + it.w, y: at.y }, { x: at.x + it.w, y: at.y + it.h }, { x: at.x, y: at.y + it.h });
    }
  return convexHull(pts);
}

/** Andrew's monotone chain */
export function convexHull(input: Pt[]): Pt[] {
  const p = [...input].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 1e-9) lower.pop();
    lower.push(q);
  }
  const upper: Pt[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 1e-9) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * Bounding box of every position the G-code moves to (absolute G90 coordinates).
 * Used to check the real toolpath against the machine travel, not just the design.
 */
export function gcodeBounds(lines: string[]): Bounds {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  let x: number | null = null;
  let y: number | null = null;
  for (const raw of lines) {
    const l = raw.replace(/;.*$/, '').toUpperCase();
    const mx = l.match(/X(-?[\d.]+)/);
    const my = l.match(/Y(-?[\d.]+)/);
    if (!mx && !my) continue;
    if (/\bG(10|92|53)\b/.test(l)) continue; // coordinate-system setup, not a move
    if (mx) x = parseFloat(mx[1]);
    if (my) y = parseFloat(my[1]);
    if (x !== null) {
      b.minX = Math.min(b.minX, x);
      b.maxX = Math.max(b.maxX, x);
    }
    if (y !== null) {
      b.minY = Math.min(b.minY, y);
      b.maxY = Math.max(b.maxY, y);
    }
  }
  return b;
}

/** True when the bounds stay inside the bed (0..bedW × 0..bedH), with a tolerance of 0.01 mm (nesting lets parts touch the edge within a few µm). */
export function insideBed(b: Bounds, m: Pick<MachineProfile, 'bedW' | 'bedH'>, tol = 0.01): boolean {
  return b.minX >= -tol && b.minY >= -tol && b.maxX <= m.bedW + tol && b.maxY <= m.bedH + tol;
}
