import { useEffect, useRef, useState } from 'react';
import { buildSnapIndex, findEdgeSnap, findSnap, movingEdges, type MovingEdge, type SnapIndex, type SnapPoint } from '../core/snap';
import type { Bounds, Item, Layer, Polyline, Pt, ShapeSpec } from '../core/types';
import { copyOffsets, isEmpty, itemBounds, placedPaths, pathsBounds } from '../core/geometry';
import { regularPolygonBox, shapePaths } from '../core/shapes';
import { hitItem, itemTouchesRect, moveItems, rotateItems, scaleItems, selBounds } from './designOps';
import { deleteNode, hitNode, hitSegment, insertNode, itemWithPaths, moveNode, nodeCount, worldPaths, type NodeRef } from '../core/nodes';
import { trimPath } from '../core/cutPaths';
import { withGroupMates } from '../core/group';
import { t, type Key } from '../i18n';

/** 'goto': the next click on the bed moves the laser head there */
export type Tool = 'select' | 'node' | 'line' | 'rect' | 'ellipse' | 'polygon' | 'text' | 'goto' | 'measure' | 'trim';

export type NewItem = Omit<Item, 'id' | 'copies'>;

interface Props {
  bedW: number;
  bedH: number;
  items: Item[];
  layers: Layer[];
  selectedIds: string[];
  tool: Tool;
  polygonSides: number;
  /** Polygon tool draws a star with this inner radius ratio (undefined = regular polygon) */
  polygonStar?: number;
  /** Snap to object vertices, midpoints, centres and crossings (Alt switches it off while held) */
  snapObjects?: boolean;
  /** Wireframe: outlines only (no fill tint, images as frames) — easier to see dense designs */
  wireframe?: boolean;
  activeLayer: Layer | undefined;
  onSelect: (ids: string[]) => void;
  /** The group double-clicked into (its members are picked one by one), and how to open one */
  openGroup?: string | null;
  onOpenGroup?: (groupId: string | null) => void;
  /** Record an undo step before a drag starts */
  onBeginEdit: () => void;
  /** Live update while dragging (no history) */
  onLive: (fn: (items: Item[]) => Item[]) => void;
  /** Single-step change (recorded in history) */
  onCommit: (fn: (items: Item[]) => Item[]) => void;
  onCreate: (it: NewItem) => void;
  onTextAt: (p: Pt) => void;
  onToolDone: () => void;
  /** Double-click on an object with the select tool (edit text / nodes) */
  onEditItem: (it: Item) => void;
  laserPos: Pt | null;
  /** Saved user origin, drawn when the job starts from it */
  userOrigin?: Pt | null;
  /** Click with the 'goto' tool: move the laser head to this bed position */
  onGoto?: (p: Pt) => void;
  jobFrame: Bounds | null;
  preview: { cut: Polyline[]; travel: Polyline[] } | null;
  /** Right-click without dragging: open the context menu (the object under the cursor, if any, is selected first) */
  onContextMenu?: (x: number, y: number, hitId: string | null) => void;
  /** Cursor position on the bed (null when outside) and what the current tool is drawing */
  onCursor?: (pt: Pt | null, info?: string) => void;
}

const imgCache = new Map<string, HTMLImageElement>();
function getImg(url: string, redraw: () => void) {
  let im = imgCache.get(url);
  if (!im) {
    im = new Image();
    im.onload = redraw;
    im.src = url;
    imgCache.set(url, im);
  }
  return im;
}

type Handle = 'tl' | 't' | 'tr' | 'r' | 'br' | 'b' | 'bl' | 'l';
const HANDLES: Handle[] = ['tl', 't', 'tr', 'r', 'br', 'b', 'bl', 'l'];

type Drag =
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number; right?: boolean; moved?: boolean }
  | { kind: 'move'; base: Item[]; ids: Set<string>; start: Pt; moved: boolean; edges?: MovingEdge[] }
  | { kind: 'scale'; base: Item[]; ids: Set<string>; b: Bounds; h: Handle }
  | { kind: 'rotate'; ids: Set<string>; c: Pt; a0: number }
  | { kind: 'marquee'; start: Pt; additive: boolean }
  | { kind: 'draw'; start: Pt }
  | { kind: 'measure'; start: Pt }
  | { kind: 'node'; base: Item; wp: Polyline[]; ref: NodeRef; start: Pt; moved: boolean };

interface Overlay {
  marquee?: { a: Pt; b: Pt };
  ghost?: Polyline[];
  rotate?: { c: Pt; angle: number; b: Bounds };
  /** Measure tool: the line being (or last) measured */
  measure?: { a: Pt; b: Pt };
  /** Trim tool: the piece that a click would delete */
  trim?: Polyline;
}

/** Measure: Shift keeps the angle to 15° steps */
const measureEnd = (a: Pt, m: Pt, shift: boolean): Pt => {
  if (!shift) return m;
  const d = Math.hypot(m.x - a.x, m.y - a.y);
  const ang = Math.round(Math.atan2(m.y - a.y, m.x - a.x) / (Math.PI / 12)) * (Math.PI / 12);
  return { x: a.x + d * Math.cos(ang), y: a.y + d * Math.sin(ang) };
};
const measureText = (a: Pt, b: Pt) =>
  t('measure.info', {
    len: Math.hypot(b.x - a.x, b.y - a.y).toFixed(2),
    dx: Math.abs(b.x - a.x).toFixed(2),
    dy: Math.abs(b.y - a.y).toFixed(2),
    ang: ((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI).toFixed(1),
  });

const snap = (v: number, on: boolean) => (on ? Math.round(v * 2) / 2 : v);

function handlePos(b: Bounds, h: Handle): Pt {
  const x = h.includes('l') ? b.minX : h.includes('r') ? b.maxX : (b.minX + b.maxX) / 2;
  const y = h.startsWith('t') ? b.maxY : h.startsWith('b') ? b.minY : (b.minY + b.maxY) / 2;
  return { x, y };
}

export function Workspace(p: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState({ scale: 1.5, ox: 40, oy: 40 }); // ox/oy: screen position of the (0,0) origin, measured from the bottom-left
  const drag = useRef<Drag | null>(null);
  const [tick, setTick] = useState(0);
  const [overlay, setOverlay] = useState<Overlay>({});
  const [pen, setPen] = useState<Pt[]>([]);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [space, setSpace] = useState(false);
  const userMoved = useRef(false);
  const [snapMark, setSnapMark] = useState<SnapPoint | null>(null);
  /** Edges of other objects the dragged ones are lined up with */
  const [snapEdges, setSnapEdges] = useState<[Pt, Pt][] | null>(null);

  const selSet = new Set(p.selectedIds);
  const hiddenLayers = new Set(p.layers.filter((l) => l.hidden).map((l) => l.id));
  const shown = (it: Item) => !hiddenLayers.has(it.layerId);
  const selItems = p.items.filter((i) => selSet.has(i.id));
  const sb = selItems.length ? selBounds(selItems) : null;
  // Node editing: the one selected vector object and its selected node
  const nodeItem = p.tool === 'node' && selItems.length === 1 && selItems[0].kind === 'vector' ? selItems[0] : null;
  const [node, setNode] = useState<NodeRef | null>(null);
  useEffect(() => setNode(null), [p.tool, nodeItem?.id]);

  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.max(100, r.width), h: Math.max(100, r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (userMoved.current || size.w < 200) return;
    const s = Math.min((size.w - 60) / p.bedW, (size.h - 60) / p.bedH);
    setView({ scale: s, ox: (size.w - p.bedW * s) / 2, oy: (size.h - p.bedH * s) / 2 });
  }, [size, p.bedW, p.bedH]);

  // Switching tools cancels an unfinished pen path
  useEffect(() => {
    setPen([]);
    // …and clears the last measurement
    setOverlay((o) => (o.measure || o.trim ? {} : o));
  }, [p.tool]);
  /** Locked objects can be selected but not moved, resized or rotated */
  const unlocked = (ids: Set<string>) => new Set([...ids].filter((id) => !p.items.find((i) => i.id === id)?.locked));

  const toS = (x: number, y: number) => [view.ox + x * view.scale, size.h - (view.oy + y * view.scale)] as const;
  const toMM = (sx: number, sy: number): Pt => ({ x: (sx - view.ox) / view.scale, y: (size.h - sy - view.oy) / view.scale });

  // ---------- Pen (polyline) tool ----------
  const finishPen = (close: boolean) => {
    const pts = close && pen.length > 2 ? [...pen, { ...pen[0] }] : pen;
    setPen([]);
    if (pts.length < 2) return;
    const b = pathsBounds([pts]);
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    p.onCreate({
      name: t(close ? 'shape.closed' : 'shape.line'),
      kind: 'vector',
      shape: { type: 'line' },
      paths: [pts.map((q) => ({ x: q.x - b.minX, y: q.y - b.minY }))],
      srcW: w,
      srcH: h,
      w,
      h,
      x: b.minX,
      y: b.minY,
      layerId: p.activeLayer?.id ?? 'cut',
    });
    p.onToolDone();
  };

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space' && !space) setSpace(true);
      if (nodeItem && node && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        const it = nodeItem;
        const rest = deleteNode(worldPaths(it), node);
        setNode(null);
        // Deleting the last node of the last path removes the object
        p.onCommit((items) => (rest.length ? items.map((i) => (i.id === it.id ? itemWithPaths(i, rest) : i)) : items.filter((i) => i.id !== it.id)));
      }
      if (p.tool === 'line' && pen.length) {
        if (e.key === 'Enter') finishPen(false);
        else if (e.key === 'Escape') setPen([]);
        else if (e.key === 'Backspace') setPen((a) => a.slice(0, -1));
      }
    };
    const up = (e: KeyboardEvent) => e.code === 'Space' && setSpace(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  });

  // ---------- Rendering ----------
  useEffect(() => {
    const c = cv.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr;
    c.height = size.h * dpr;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#15171b';
    ctx.fillRect(0, 0, size.w, size.h);

    const line = (pl: Pt[]) =>
      pl.forEach((q, i) => {
        const [x, y] = toS(q.x, q.y);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });

    // Bed and grid (1 mm grid when zoomed in far enough)
    const [bx0, by0] = toS(0, 0);
    const [bx1, by1] = toS(p.bedW, p.bedH);
    ctx.fillStyle = '#f4f1ea';
    ctx.fillRect(bx0, by1, bx1 - bx0, by0 - by1);
    ctx.lineWidth = 1;
    const fine = view.scale > 6 ? 1 : 10;
    for (let g = 0; g <= Math.max(p.bedW, p.bedH); g += fine) {
      ctx.strokeStyle = g % 50 === 0 ? '#cfc9bd' : g % 10 === 0 ? '#e0dacd' : '#ece8de';
      if (g <= p.bedW) {
        const [x] = toS(g, 0);
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, by0);
        ctx.lineTo(Math.round(x) + 0.5, by1);
        ctx.stroke();
      }
      if (g <= p.bedH) {
        const [, y] = toS(0, g);
        ctx.beginPath();
        ctx.moveTo(bx0, Math.round(y) + 0.5);
        ctx.lineTo(bx1, Math.round(y) + 0.5);
        ctx.stroke();
      }
    }
    ctx.fillStyle = '#8b93a1';
    ctx.font = '11px system-ui';
    const lab = view.scale > 3 ? 10 : 50;
    for (let g = 0; g <= p.bedW; g += lab) {
      const [x] = toS(g, 0);
      ctx.fillText(String(g), x + 2, by0 + 13);
    }
    for (let g = lab; g <= p.bedH; g += lab) {
      const [, y] = toS(0, g);
      ctx.fillText(String(g), bx0 - 26, y + 4);
    }

    // Objects
    const layerOf = (id: string) => p.layers.find((l) => l.id === id);
    for (const it of p.items) {
      if (!shown(it)) continue;
      const layer = layerOf(it.layerId);
      const color = layer?.color ?? '#000';
      // Tool layers are never output but stay fully visible (dashed)
      ctx.globalAlpha = layer && !layer.enabled && !layer.toolLayer ? 0.25 : 1;
      if (layer?.toolLayer) ctx.setLineDash([6, 4]);
      for (const o of copyOffsets(it)) {
        if (it.kind === 'bitmap' && it.bitmap && p.wireframe) {
          const [x, y] = toS(o.x, o.y + it.h);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.strokeRect(x, y, it.w * view.scale, it.h * view.scale);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + it.w * view.scale, y + it.h * view.scale);
          ctx.moveTo(x + it.w * view.scale, y);
          ctx.lineTo(x, y + it.h * view.scale);
          ctx.stroke();
        } else if (it.kind === 'bitmap' && it.bitmap) {
          const im = getImg(it.bitmap.url, () => setTick((t) => t + 1));
          const [x, y] = toS(o.x, o.y + it.h);
          if (im.complete) {
            // Masked image: only the part inside the mask is shown (and engraved)
            if (it.mask?.paths.length) {
              ctx.save();
              ctx.beginPath();
              for (const pl of it.mask.paths) line(pl.map((q) => ({ x: o.x + q.x * it.w, y: o.y + q.y * it.h })));
              ctx.clip('evenodd');
            }
            ctx.drawImage(im, x, y, it.w * view.scale, it.h * view.scale);
            if (it.mask?.paths.length) {
              ctx.restore();
              ctx.strokeStyle = '#ff2fd0';
              ctx.lineWidth = 1;
              ctx.setLineDash([4, 3]);
              ctx.beginPath();
              for (const pl of it.mask.paths) line(pl.map((q) => ({ x: o.x + q.x * it.w, y: o.y + q.y * it.h })));
              ctx.stroke();
              ctx.setLineDash([]);
            }
          }
        } else {
          ctx.strokeStyle = color;
          ctx.lineWidth = p.wireframe ? 0.8 : 1.2;
          ctx.beginPath();
          placedPaths(it, o).forEach(line);
          if (layer?.mode === 'fill' && !layer.toolLayer && !p.wireframe) {
            ctx.fillStyle = color + '55';
            ctx.fill('evenodd');
          }
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      if (it.locked) {
        const [lx, ly] = toS(it.x + it.w, it.y + it.h);
        ctx.font = '11px system-ui';
        ctx.fillText('🔒', lx + 2, ly + 4);
      }
    }

    // Toolpath preview
    if (p.preview) {
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = 'rgba(80,110,160,.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      p.preview.travel.forEach(line);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(220,40,40,.45)';
      ctx.beginPath();
      p.preview.cut.forEach(line);
      ctx.stroke();
    }

    // Selected objects: blue dashed overlay
    if (selItems.length) {
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = '#1a5fd6';
      ctx.lineWidth = 1.5;
      for (const it of selItems) {
        ctx.beginPath();
        if (it.kind === 'bitmap') {
          const [x0, y0] = toS(it.x, it.y + it.h);
          ctx.rect(x0, y0, it.w * view.scale, it.h * view.scale);
        } else placedPaths(it, it).forEach(line);
        ctx.stroke();
        // Outline of the grid copies
        if (it.copies.cols * it.copies.rows > 1) {
          const b = itemBounds(it);
          const [x0, y0] = toS(b.minX, b.maxY);
          const [x1, y1] = toS(b.maxX, b.minY);
          ctx.strokeStyle = 'rgba(26,95,214,.35)';
          ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
          ctx.strokeStyle = '#1a5fd6';
        }
      }
      ctx.setLineDash([]);
    }

    // Node editing: every vertex of the object, the selected one filled
    if (nodeItem) {
      worldPaths(nodeItem).forEach((pl, pi) => {
        const n = nodeCount(pl);
        for (let ni = 0; ni < n; ni++) {
          const [x, y] = toS(pl[ni].x, pl[ni].y);
          const sel = node && node.pi === pi && node.ni === ni;
          ctx.fillStyle = sel ? '#1a5fd6' : '#fff';
          ctx.strokeStyle = '#1a5fd6';
          ctx.lineWidth = 1;
          ctx.fillRect(x - 3.5, y - 3.5, 7, 7);
          ctx.strokeRect(x - 3.5, y - 3.5, 7, 7);
        }
      });
    }

    // Open group (double-clicked into): a faint box around all its members
    if (p.openGroup) {
      const gb = selBounds(p.items.filter((i) => i.groupId === p.openGroup));
      if (!isEmpty(gb)) {
        const [x0, y0] = toS(gb.minX, gb.maxY);
        const [x1, y1] = toS(gb.maxX, gb.minY);
        ctx.strokeStyle = 'rgba(47,124,246,0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.strokeRect(x0 - 4.5, y0 - 4.5, x1 - x0 + 9, y1 - y0 + 9);
        ctx.setLineDash([]);
      }
    }

    // Selection box + handles
    if (sb && !overlay.rotate && p.tool !== 'node') {
      const [x0, y0] = toS(sb.minX, sb.maxY);
      const [x1, y1] = toS(sb.maxX, sb.minY);
      ctx.strokeStyle = '#2f7cf6';
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(x0 - 0.5, y0 - 0.5, x1 - x0 + 1, y1 - y0 + 1);
      ctx.setLineDash([]);
      ctx.fillStyle = '#fff';
      for (const h of HANDLES) {
        const q = handlePos(sb, h);
        const [hx, hy] = toS(q.x, q.y);
        ctx.fillRect(hx - 4, hy - 4, 8, 8);
        ctx.strokeRect(hx - 4, hy - 4, 8, 8);
      }
      // Rotation handle on top
      const [rx, ry] = toS((sb.minX + sb.maxX) / 2, sb.maxY);
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx, ry - 22);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(rx, ry - 26, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#2f7cf6';
      ctx.fillText(`${(sb.maxX - sb.minX).toFixed(1)} × ${(sb.maxY - sb.minY).toFixed(1)} mm`, x0, y1 + 14);
    }

    // While rotating: draw the rotated box
    if (overlay.rotate) {
      const { c, angle, b } = overlay.rotate;
      const t = (angle * Math.PI) / 180;
      const corners = [
        { x: b.minX, y: b.minY },
        { x: b.maxX, y: b.minY },
        { x: b.maxX, y: b.maxY },
        { x: b.minX, y: b.maxY },
        { x: b.minX, y: b.minY },
      ].map((q) => ({ x: c.x + (q.x - c.x) * Math.cos(t) - (q.y - c.y) * Math.sin(t), y: c.y + (q.x - c.x) * Math.sin(t) + (q.y - c.y) * Math.cos(t) }));
      ctx.strokeStyle = '#2f7cf6';
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      line(corners);
      ctx.stroke();
      ctx.setLineDash([]);
      const [cx, cy] = toS(c.x, c.y);
      ctx.fillStyle = '#2f7cf6';
      ctx.fillText(`${angle.toFixed(1)}°`, cx + 8, cy - 8);
    }

    // Marquee: left→right = window select, right→left = crossing select
    if (overlay.marquee) {
      const { a, b } = overlay.marquee;
      const [x0, y0] = toS(a.x, a.y);
      const [x1, y1] = toS(b.x, b.y);
      const crossing = b.x < a.x;
      ctx.fillStyle = crossing ? 'rgba(24,160,88,.08)' : 'rgba(47,124,246,.08)';
      ctx.strokeStyle = crossing ? '#18a058' : '#2f7cf6';
      ctx.setLineDash(crossing ? [5, 4] : []);
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
    }

    // Trim tool: the piece a click would delete
    if (overlay.trim && overlay.trim.length > 1) {
      ctx.strokeStyle = '#ff3b30';
      ctx.lineWidth = 3;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      line(overlay.trim);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Edges the dragged objects are lined up with
    if (snapEdges) {
      ctx.strokeStyle = '#ff2fd0';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (const [a, b] of snapEdges) {
        const [ax, ay] = toS(a.x, a.y);
        const [bx, by] = toS(b.x, b.y);
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
    }
    // Snap target under the cursor: □ vertex, △ midpoint, ○ centre, ✕ crossing
    if (snapMark) {
      const [x, y] = toS(snapMark.p.x, snapMark.p.y);
      ctx.strokeStyle = '#ff2fd0';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (snapMark.kind === 'vertex') ctx.rect(x - 5, y - 5, 10, 10);
      else if (snapMark.kind === 'mid') (ctx.moveTo(x, y - 6), ctx.lineTo(x + 6, y + 5), ctx.lineTo(x - 6, y + 5), ctx.closePath());
      else if (snapMark.kind === 'center') ctx.arc(x, y, 6, 0, Math.PI * 2);
      else (ctx.moveTo(x - 6, y - 6), ctx.lineTo(x + 6, y + 6), ctx.moveTo(x + 6, y - 6), ctx.lineTo(x - 6, y + 6));
      ctx.stroke();
    }

    // Measure tool: the line with its length, X/Y distances and angle
    if (overlay.measure) {
      const { a, b } = overlay.measure;
      const [x0, y0] = toS(a.x, a.y);
      const [x1, y1] = toS(b.x, b.y);
      ctx.strokeStyle = '#ffb000';
      ctx.fillStyle = '#ffb000';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const [x, y] of [
        [x0, y0],
        [x1, y1],
      ]) {
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      if (Math.hypot(x1 - x0, y1 - y0) > 4) {
        const txt = measureText(a, b);
        ctx.font = '12px system-ui';
        const tw = ctx.measureText(txt).width;
        const tx = (x0 + x1) / 2 + 8;
        const ty = (y0 + y1) / 2 - 8;
        ctx.fillStyle = 'rgba(20,22,26,.85)';
        ctx.fillRect(tx - 4, ty - 13, tw + 8, 18);
        ctx.fillStyle = '#ffb000';
        ctx.fillText(txt, tx, ty);
      }
    }

    // Shape being drawn / pen path
    const ghostColor = p.activeLayer?.color ?? '#e5243b';
    if (overlay.ghost) {
      ctx.strokeStyle = ghostColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      overlay.ghost.forEach(line);
      ctx.stroke();
    }
    if (pen.length) {
      ctx.strokeStyle = ghostColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      line(cursor ? [...pen, cursor] : pen);
      ctx.stroke();
      ctx.fillStyle = ghostColor;
      for (const q of pen) {
        const [x, y] = toS(q.x, q.y);
        ctx.fillRect(x - 3, y - 3, 6, 6);
      }
    }

    // Job outline (when running from the current position)
    if (p.jobFrame && !isEmpty(p.jobFrame)) {
      const b = p.jobFrame;
      const [x0, y0] = toS(b.minX, b.maxY);
      const [x1, y1] = toS(b.maxX, b.minY);
      ctx.setLineDash([8, 4]);
      ctx.strokeStyle = '#f08a24';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
    }

    // Work origin and laser head position
    const [zx, zy] = toS(0, 0);
    ctx.strokeStyle = '#18a058';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(zx, zy);
    ctx.lineTo(zx + 24, zy);
    ctx.moveTo(zx, zy);
    ctx.lineTo(zx, zy - 24);
    ctx.stroke();
    if (p.userOrigin) {
      const [ux, uy] = toS(p.userOrigin.x, p.userOrigin.y);
      ctx.strokeStyle = '#8e44ad';
      ctx.fillStyle = '#8e44ad';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ux - 9, uy);
      ctx.lineTo(ux + 9, uy);
      ctx.moveTo(ux, uy - 9);
      ctx.lineTo(ux, uy + 9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ux, uy, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText(t('ws.userOrigin'), ux + 6, uy + 14);
    }
    if (p.laserPos) {
      const [lx, ly] = toS(p.laserPos.x, p.laserPos.y);
      ctx.strokeStyle = '#e5243b';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(lx, ly, 7, 0, Math.PI * 2);
      ctx.moveTo(lx - 12, ly);
      ctx.lineTo(lx + 12, ly);
      ctx.moveTo(lx, ly - 12);
      ctx.lineTo(lx, ly + 12);
      ctx.stroke();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.items, p.layers, p.selectedIds, p.preview, p.jobFrame, p.laserPos, p.userOrigin, p.bedW, p.bedH, view, size, tick, overlay, pen, cursor && p.tool === 'line' ? cursor : null, p.tool, node, snapMark, p.wireframe, p.openGroup, snapEdges]);

  // ---------- Mouse ----------
  const local = (e: React.MouseEvent) => {
    const r = cv.current!.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };
  const tolMM = () => 5 / view.scale;

  // ---------- Object snapping ----------
  const snapCache = useRef<{ items: Item[]; ix: SnapIndex } | null>(null);
  const snapIndex = (src: Item[]) => {
    if (snapCache.current?.items !== src) {
      const objs = src
        .filter(shown)
        .map((it) => {
          const paths = it.kind === 'vector' && it.paths ? worldPaths(it) : [];
          return { id: it.id, paths, b: paths.length ? pathsBounds(paths) : { minX: it.x, minY: it.y, maxX: it.x + it.w, maxY: it.y + it.h } };
        });
      snapCache.current = { items: src, ix: buildSnapIndex(objs) };
    }
    return snapCache.current.ix;
  };
  /** The object point under the cursor to snap to (none when off or Alt is held) */
  const objSnap = (m: Pt, e: { altKey: boolean }, skip?: Set<string>, src: Item[] = p.items): SnapPoint | null =>
    p.snapObjects && !e.altKey ? findSnap(snapIndex(src), m, 8 / view.scale, skip) : null;

  const topHit = (m: Pt) => {
    for (let i = p.items.length - 1; i >= 0; i--) {
      const it = p.items[i];
      if (!shown(it)) continue;
      const filled = p.layers.find((l) => l.id === it.layerId)?.mode === 'fill';
      if (hitItem(it, m, tolMM(), filled)) return it;
    }
    return null;
  };

  /** Drawing point: snaps to a 0.5 mm grid (hold Alt to disable); Shift locks 15° steps from the previous point. */
  const drawPt = (m: Pt, e: React.MouseEvent, prev?: Pt): Pt => {
    if (prev && e.shiftKey) {
      const d = Math.hypot(m.x - prev.x, m.y - prev.y);
      const a = Math.round(Math.atan2(m.y - prev.y, m.x - prev.x) / (Math.PI / 12)) * (Math.PI / 12);
      return { x: prev.x + d * Math.cos(a), y: prev.y + d * Math.sin(a) };
    }
    const o = objSnap(m, e);
    if (o) return o.p;
    return { x: snap(m.x, !e.altKey), y: snap(m.y, !e.altKey) };
  };

  const polySpec = (): ShapeSpec => (p.polygonStar !== undefined ? { type: 'star', sides: p.polygonSides, inner: p.polygonStar } : { type: 'polygon', sides: p.polygonSides });

  const shapeBox = (a: Pt, b: Pt, square: boolean, fromCenter: boolean) => {
    if (p.tool === 'polygon') {
      // Regular polygon: centered on the start point, radius to the cursor
      const pb = regularPolygonBox(p.polygonSides, Math.hypot(b.x - a.x, b.y - a.y), p.polygonStar);
      return { x: a.x - pb.cx, y: a.y - pb.cy, w: pb.w, h: pb.h };
    }
    let w = Math.abs(b.x - a.x);
    let h = Math.abs(b.y - a.y);
    if (square) w = h = Math.max(w, h);
    if (fromCenter) return { x: a.x - w, y: a.y - h, w: 2 * w, h: 2 * h };
    return { x: b.x < a.x ? a.x - w : a.x, y: b.y < a.y ? a.y - h : a.y, w, h };
  };

  /** Trim tool: the object and path piece under the cursor, cut back to the nearest crossings */
  const trimAt = (m: Pt) => {
    const it = topHit(m);
    if (!it || it.kind !== 'vector' || !it.paths || it.locked) return null;
    const wp = worldPaths(it);
    const seg = hitSegment(wp, m, tolMM());
    if (!seg) return null;
    const ib = itemBounds(it);
    const others: Polyline[] = [];
    let selfIndex = -1;
    for (const o of p.items) {
      if (!shown(o) || o.kind !== 'vector' || !o.paths) continue;
      const ob = itemBounds(o);
      if (o.id !== it.id && (ob.minX > ib.maxX || ob.maxX < ib.minX || ob.minY > ib.maxY || ob.maxY < ib.minY)) continue;
      (o.id === it.id ? wp : worldPaths(o)).forEach((pl, i) => {
        if (o.id === it.id && i === seg.pi) selfIndex = others.length;
        others.push(pl);
      });
    }
    return { it, r: trimPath(wp, seg.pi, seg.seg, seg.p, others, selfIndex) };
  };

  const onDown = (e: React.MouseEvent) => {
    const { sx, sy } = local(e);
    const m = toMM(sx, sy);
    if (e.button === 1 || e.button === 2 || space) {
      drag.current = { kind: 'pan', sx, sy, ox: view.ox, oy: view.oy, right: e.button === 2 && !space, moved: false };
      return;
    }
    if (e.button !== 0) return;

    if (p.tool === 'text') {
      p.onTextAt(drawPt(m, e));
      return;
    }
    if (p.tool === 'goto') {
      p.onGoto?.(m);
      p.onToolDone();
      return;
    }
    if (p.tool === 'trim') {
      const c = trimAt(m);
      setOverlay({});
      if (c) p.onCommit((items) => (c.r.paths.length ? items.map((i) => (i.id === c.it.id ? itemWithPaths(i, c.r.paths) : i)) : items.filter((i) => i.id !== c.it.id)));
      return;
    }
    if (p.tool === 'measure') {
      drag.current = { kind: 'measure', start: objSnap(m, e)?.p ?? m };
      const ms = objSnap(m, e)?.p ?? m;
      setOverlay({ measure: { a: ms, b: ms } });
      return;
    }
    if (p.tool === 'node') {
      if (nodeItem) {
        const wp = worldPaths(nodeItem);
        const tol = 6 / view.scale;
        const hitN = hitNode(wp, m, tol);
        if (hitN) {
          setNode(hitN);
          drag.current = { kind: 'node', base: nodeItem, wp, ref: hitN, start: m, moved: false };
          return;
        }
        // Double-click on a segment adds a node there
        const seg = e.detail >= 2 ? hitSegment(wp, m, tol) : null;
        if (seg) {
          const r = insertNode(wp, seg.pi, seg.seg, seg.p);
          const it = nodeItem;
          p.onCommit((items) => items.map((i) => (i.id === it.id ? itemWithPaths(i, r.paths) : i)));
          setNode(r.node);
          return;
        }
      }
      const hit = topHit(m);
      if (hit && hit.kind === 'vector') {
        if (hit.id !== nodeItem?.id) p.onSelect([hit.id]);
      } else if (!hit) {
        setNode(null);
        if (!nodeItem) p.onSelect([]);
      }
      return;
    }
    if (p.tool === 'line') {
      const q = drawPt(m, e, pen[pen.length - 1]);
      if (pen.length > 2) {
        const [fx, fy] = toS(pen[0].x, pen[0].y);
        if (Math.hypot(sx - fx, sy - fy) < 8) return finishPen(true);
      }
      if (e.detail >= 2) return finishPen(false); // double-click finishes
      setPen((a) => [...a, q]);
      return;
    }
    if (p.tool !== 'select') {
      drag.current = { kind: 'draw', start: drawPt(m, e) };
      return;
    }

    // Selection box handles (not when every selected object is locked)
    const movable = unlocked(selSet);
    if (sb && movable.size) {
      const [rx, ry] = toS((sb.minX + sb.maxX) / 2, sb.maxY);
      if (Math.hypot(sx - rx, sy - (ry - 26)) < 8) {
        p.onBeginEdit();
        const c = { x: (sb.minX + sb.maxX) / 2, y: (sb.minY + sb.maxY) / 2 };
        drag.current = { kind: 'rotate', ids: movable, c, a0: Math.atan2(m.y - c.y, m.x - c.x) };
        setOverlay({ rotate: { c, angle: 0, b: sb } });
        return;
      }
      for (const h of HANDLES) {
        const q = handlePos(sb, h);
        const [hx, hy] = toS(q.x, q.y);
        if (Math.abs(sx - hx) < 7 && Math.abs(sy - hy) < 7) {
          p.onBeginEdit();
          drag.current = { kind: 'scale', base: p.items, ids: movable, b: sb, h };
          return;
        }
      }
    }

    const hit = topHit(m);
    if (hit && e.detail >= 2 && !e.shiftKey && !e.ctrlKey) {
      // Double-click on a group: step into it and pick this one object; once inside, edit it
      if (hit.groupId && hit.groupId !== p.openGroup) {
        p.onOpenGroup?.(hit.groupId);
        p.onSelect([hit.id]);
        return;
      }
      p.onSelect([hit.id]);
      p.onEditItem(hit);
      return;
    }
    if (hit) {
      const mates = withGroupMates(p.items, [hit.id], p.openGroup);
      if (e.shiftKey || e.ctrlKey) {
        // Shift/Ctrl + click: add to / remove from the selection (a whole group at once)
        const gone = new Set(mates);
        p.onSelect(selSet.has(hit.id) ? p.selectedIds.filter((i) => !gone.has(i)) : [...new Set([...p.selectedIds, ...mates])]);
        return;
      }
      const ids = unlocked(selSet.has(hit.id) ? selSet : new Set(mates));
      if (!selSet.has(hit.id)) p.onSelect(mates);
      if (ids.size) drag.current = { kind: 'move', base: p.items, ids, start: objSnap(m, e)?.p ?? m, moved: false };
      return;
    }
    if (sb && m.x >= sb.minX && m.x <= sb.maxX && m.y >= sb.minY && m.y <= sb.maxY && !e.shiftKey) {
      if (movable.size) drag.current = { kind: 'move', base: p.items, ids: movable, start: objSnap(m, e)?.p ?? m, moved: false };
      return;
    }
    drag.current = { kind: 'marquee', start: m, additive: e.shiftKey || e.ctrlKey };
  };

  const onMove = (e: React.MouseEvent) => {
    const { sx, sy } = local(e);
    const m = toMM(sx, sy);
    const cpt = p.tool === 'line' && pen.length ? drawPt(m, e, pen[pen.length - 1]) : m;
    setCursor(cpt);
    const d = drag.current;
    if (p.onCursor) {
      let info: string | undefined;
      if (p.tool === 'line' && pen.length) {
        const a = pen[pen.length - 1];
        const len = Math.hypot(cpt.x - a.x, cpt.y - a.y);
        const ang = (Math.atan2(cpt.y - a.y, cpt.x - a.x) * 180) / Math.PI;
        info = t('st.segment', { len: len.toFixed(2), ang: ang.toFixed(1) });
      } else if (d?.kind === 'draw') {
        const q = drawPt(m, e);
        const poly = p.tool === 'polygon';
        const box = shapeBox(d.start, q, e.shiftKey || poly, poly || e.ctrlKey);
        info = t('st.size', { w: box.w.toFixed(2), h: box.h.toFixed(2) });
      } else if (d?.kind === 'measure') {
        info = measureText(d.start, measureEnd(d.start, m, e.shiftKey));
      } else if (d?.kind === 'rotate' && overlay.rotate) {
        info = t('st.angle', { a: overlay.rotate.angle.toFixed(1) });
      }
      p.onCursor(cpt, info);
    }
    // Snap marker: drawing tools and measuring show where the next point would land
    if (!d || d.kind === 'draw') {
      const drawing = p.tool === 'line' || p.tool === 'rect' || p.tool === 'ellipse' || p.tool === 'polygon' || p.tool === 'measure';
      setSnapMark(drawing && !(p.tool === 'line' && pen.length && e.shiftKey) ? objSnap(m, e) : null);
    }
    if (p.tool === 'trim' && !d) {
      const c = trimAt(m);
      setOverlay(c ? { trim: c.r.removed } : {});
      return;
    }
    if (!d) return;
    switch (d.kind) {
      case 'pan':
        if (!d.moved && Math.hypot(sx - d.sx, sy - d.sy) < 4) return;
        d.moved = true;
        userMoved.current = true;
        setView((v) => ({ ...v, ox: d.ox + (sx - d.sx), oy: d.oy - (sy - d.sy) }));
        break;
      case 'move': {
        // A grabbed vertex lands exactly on another object's point; otherwise the 0.5 mm grid
        const to = objSnap(m, e, d.ids, d.base);
        setSnapMark(to);
        let dx = to ? to.p.x - d.start.x : snap(m.x - d.start.x, !e.altKey);
        let dy = to ? to.p.y - d.start.y : snap(m.y - d.start.y, !e.altKey);
        if (!d.moved && Math.hypot(dx, dy) * view.scale < 3) return;
        // No point to snap to: a straight edge near a parallel edge of another object lands exactly on it
        let lined: [Pt, Pt][] | null = null;
        if (!to && p.snapObjects && !e.altKey && !e.shiftKey) {
          d.edges ??= movingEdges(d.base.filter((it) => d.ids.has(it.id) && it.kind === 'vector' && it.paths).flatMap((it) => worldPaths(it)));
          const es = findEdgeSnap(snapIndex(d.base), d.edges, { x: dx, y: dy }, 8 / view.scale, d.ids);
          if (es) {
            dx = es.d.x;
            dy = es.d.y;
            lined = es.edges;
          }
        }
        setSnapEdges(lined);
        if (!d.moved) {
          d.moved = true;
          p.onBeginEdit();
        }
        // Shift: constrain to one axis
        const [mx, my] = e.shiftKey ? (Math.abs(dx) > Math.abs(dy) ? [dx, 0] : [0, dy]) : [dx, dy];
        p.onLive(() => moveItems(d.base, d.ids, mx, my));
        break;
      }
      case 'scale': {
        const { b, h } = d;
        const opp = handlePos(b, ({ tl: 'br', t: 'b', tr: 'bl', r: 'l', br: 'tl', b: 't', bl: 'tr', l: 'r' } as const)[h]);
        const w0 = b.maxX - b.minX || 1;
        const h0 = b.maxY - b.minY || 1;
        let sxk = h === 't' || h === 'b' ? 1 : Math.abs(m.x - opp.x) / w0;
        let syk = h === 'l' || h === 'r' ? 1 : Math.abs(m.y - opp.y) / h0;
        // Corners keep the aspect ratio (Shift stretches freely)
        if (h.length === 2 && !e.shiftKey) sxk = syk = Math.max(sxk, syk);
        sxk = Math.max(0.01, sxk);
        syk = Math.max(0.01, syk);
        p.onLive(() => scaleItems(d.base, d.ids, opp, sxk, syk));
        break;
      }
      case 'rotate': {
        let ang = ((Math.atan2(m.y - d.c.y, m.x - d.c.x) - d.a0) * 180) / Math.PI;
        ang = ((ang + 540) % 360) - 180;
        if (e.shiftKey) ang = Math.round(ang / 15) * 15;
        setOverlay((o) => (o.rotate ? { rotate: { ...o.rotate, angle: ang } } : o));
        break;
      }
      case 'marquee':
        setOverlay({ marquee: { a: d.start, b: m } });
        break;
      case 'measure': {
        const o = e.shiftKey ? null : objSnap(m, e);
        setSnapMark(o);
        setOverlay({ measure: { a: d.start, b: o ? o.p : measureEnd(d.start, m, e.shiftKey) } });
        break;
      }
      case 'node': {
        if (!d.moved && Math.hypot(m.x - d.start.x, m.y - d.start.y) * view.scale < 2) return;
        if (!d.moved) {
          d.moved = true;
          p.onBeginEdit();
        }
        const os = objSnap(m, e, new Set([d.base.id]), d.base === nodeItem ? p.items : p.items);
        setSnapMark(os);
        const to = os ? os.p : { x: snap(m.x, !e.altKey), y: snap(m.y, !e.altKey) };
        const moved = moveNode(d.wp, d.ref, to);
        p.onLive((items) => items.map((i) => (i.id === d.base.id ? itemWithPaths(d.base, moved) : i)));
        break;
      }
      case 'draw': {
        const q = drawPt(m, e);
        const poly = p.tool === 'polygon';
        const box = shapeBox(d.start, q, e.shiftKey || poly, poly || e.ctrlKey);
        const spec: ShapeSpec = p.tool === 'rect' ? { type: 'rect' } : poly ? polySpec() : { type: 'ellipse' };
        const ps = shapePaths(spec, box.w, box.h) ?? [];
        setOverlay({ ghost: ps.map((pl) => pl.map((z) => ({ x: z.x + box.x, y: z.y + box.y }))) });
        break;
      }
    }
  };

  const onUp = (e: React.MouseEvent) => {
    const d = drag.current;
    drag.current = null;
    setSnapMark(null);
    setSnapEdges(null);
    if (!d) return;
    const { sx, sy } = local(e);
    const m = toMM(sx, sy);
    if (d.kind === 'pan' && d.right && !d.moved) {
      const hit = p.tool === 'select' ? topHit(m) : null;
      if (hit && !selSet.has(hit.id)) p.onSelect(withGroupMates(p.items, [hit.id], p.openGroup));
      p.onContextMenu?.(e.clientX, e.clientY, hit?.id ?? null);
      return;
    }
    if (d.kind === 'rotate') {
      const ang = overlay.rotate?.angle ?? 0;
      setOverlay({});
      if (Math.abs(ang) > 0.01) p.onLive((items) => rotateItems(items, d.ids, ang, d.c));
    } else if (d.kind === 'marquee') {
      setOverlay({});
      const r = { minX: Math.min(d.start.x, m.x), maxX: Math.max(d.start.x, m.x), minY: Math.min(d.start.y, m.y), maxY: Math.max(d.start.y, m.y) };
      if ((r.maxX - r.minX) * view.scale < 3 && (r.maxY - r.minY) * view.scale < 3) {
        if (!d.additive) p.onSelect([]);
        return;
      }
      const crossing = m.x < d.start.x;
      const hits = p.items
        .filter(shown)
        .filter((it) =>
          crossing ? itemTouchesRect(it, r) : it.x >= r.minX && it.x + it.w <= r.maxX && it.y >= r.minY && it.y + it.h <= r.maxY,
        )
        .map((i) => i.id);
      // A box that catches part of a group takes the whole group
      const all = withGroupMates(p.items, hits, p.openGroup);
      p.onSelect(d.additive ? [...new Set([...p.selectedIds, ...all])] : all);
    } else if (d.kind === 'draw') {
      setOverlay({});
      const q = drawPt(m, e);
      const poly = p.tool === 'polygon';
      const box = shapeBox(d.start, q, e.shiftKey || poly, poly || e.ctrlKey);
      if (box.w < 0.3 || box.h < 0.3) return;
      const spec: ShapeSpec = p.tool === 'rect' ? { type: 'rect', radius: 0 } : poly ? polySpec() : { type: 'ellipse' };
      const names: Partial<Record<ShapeSpec['type'], string>> = {
        rect: t('shape.rect'),
        ellipse: t('shape.ellipse'),
        polygon: t('shape.polygon', { n: p.polygonSides }),
        star: t('shape.star', { n: p.polygonSides }),
      };
      p.onCreate({
        name: names[spec.type] ?? '',
        kind: 'vector',
        shape: spec,
        paths: shapePaths(spec, box.w, box.h)!,
        srcW: box.w,
        srcH: box.h,
        w: box.w,
        h: box.h,
        x: box.x,
        y: box.y,
        layerId: p.activeLayer?.id ?? 'cut',
      });
      p.onToolDone();
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const { sx, sy } = local(e);
    const m = toMM(sx, sy);
    const k = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    userMoved.current = true;
    const scale = Math.min(80, Math.max(0.3, view.scale * k));
    setView({ scale, ox: sx - m.x * scale, oy: size.h - sy - m.y * scale });
  };

  const fit = () => {
    userMoved.current = false;
    const s = Math.min((size.w - 60) / p.bedW, (size.h - 60) / p.bedH);
    setView({ scale: s, ox: (size.w - p.bedW * s) / 2, oy: (size.h - p.bedH * s) / 2 });
  };
  /** Zoom about the centre of the view */
  const zoomBy = (k: number) => {
    userMoved.current = true;
    const m = toMM(size.w / 2, size.h / 2);
    const scale = Math.min(80, Math.max(0.3, view.scale * k));
    setView({ scale, ox: size.w / 2 - m.x * scale, oy: size.h / 2 - m.y * scale });
  };
  /** Fit the selection (or every object when nothing is selected) */
  const fitObjects = () => {
    const its = selItems.length ? selItems : p.items.filter(shown);
    if (!its.length) return fit();
    const b = selBounds(its);
    const w = Math.max(1, b.maxX - b.minX);
    const h = Math.max(1, b.maxY - b.minY);
    const scale = Math.min(80, Math.max(0.3, Math.min((size.w - 80) / w, (size.h - 80) / h)));
    userMoved.current = true;
    setView({ scale, ox: size.w / 2 - ((b.minX + b.maxX) / 2) * scale, oy: size.h / 2 - ((b.minY + b.maxY) / 2) * scale });
  };
  const zoomRef = useRef({ fit, zoomBy, fitObjects });
  zoomRef.current = { fit, zoomBy, fitObjects };
  useEffect(() => {
    const on = (e: Event) => {
      const k = (e as CustomEvent<string>).detail;
      if (k === 'in') zoomRef.current.zoomBy(1.25);
      else if (k === 'out') zoomRef.current.zoomBy(1 / 1.25);
      else if (k === 'objects') zoomRef.current.fitObjects();
      else zoomRef.current.fit();
    };
    window.addEventListener('ws-zoom', on);
    return () => window.removeEventListener('ws-zoom', on);
  }, []);

  // Test hook: convert mm to screen coordinates for simulated mouse input
  (window as any).__wsClient = (x: number, y: number) => {
    const [sx, sy] = toS(x, y);
    const r = cv.current!.getBoundingClientRect();
    return [r.left + sx, r.top + sy];
  };

  const cursorStyle = space || drag.current?.kind === 'pan' ? 'grab' : p.tool === 'select' || p.tool === 'node' ? 'default' : p.tool === 'text' ? 'text' : 'crosshair';
  const hintKey: Record<Tool, Key> = {
    select: 'hint.select',
    node: 'hint.node',
    line: 'hint.line',
    rect: 'hint.rect',
    ellipse: 'hint.ellipse',
    polygon: 'hint.polygon',
    text: 'hint.text',
    goto: 'hint.goto',
    measure: 'hint.measure',
    trim: 'hint.trim',
  };

  return (
    <div ref={wrap} className="workspace">
      <canvas
        ref={cv}
        style={{ width: size.w, height: size.h, cursor: cursorStyle }}
        onMouseDown={onDown}
        onMouseMove={onMove}
        onMouseUp={onUp}
        onMouseLeave={(e) => {
          if (drag.current) onUp(e);
          setCursor(null);
          p.onCursor?.(null);
        }}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
      <div className="ws-hint">{t(hintKey[p.tool])}</div>
      <div className="ws-coords">
        <button className="tiny" onClick={() => zoomBy(1 / 1.25)} title={t('zoom.out')}>−</button>
        <button className="tiny" onClick={() => zoomBy(1.25)} title={t('zoom.in')}>+</button>
        <button className="tiny" onClick={fitObjects} title={t('zoom.objects')}>⬚</button>
        <button className="tiny" onClick={fit} title={t('ws.fitTip')}>⤢ {t('ws.fit')}</button>
      </div>
    </div>
  );
}
