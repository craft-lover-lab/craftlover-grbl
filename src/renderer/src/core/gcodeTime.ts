import type { Pt } from './types';

/**
 * Estimated duration of every G-code line (seconds), from the distance it moves and its feed
 * rate. G0 uses `travelSpeed`; G1/G2/G3 use the modal F value. Comments, blank lines and
 * non-motion commands take 0 s. Acceleration is ignored, so real jobs run somewhat longer —
 * the progress display corrects for that with the measured pace.
 */
export function estimateLineTimes(lines: string[], travelSpeed: number): number[] {
  return walk(lines, travelSpeed).times;
}

/** Time of every line and the head position after it (absolute G90 coordinates). */
function walk(lines: string[], travelSpeed: number): { times: number[]; pts: Pt[] } {
  let x = 0;
  let y = 0;
  let feed = 1000;
  let motion = 0; // 0 = G0, 1 = G1 …
  const pts: Pt[] = [];
  const times = lines.map((raw) => {
    const t = lineTime(raw);
    pts.push({ x, y });
    return t;
  });
  return { times, pts };

  function lineTime(raw: string): number {
    const l = raw.replace(/;.*$/, '').toUpperCase();
    if (!l.trim()) return 0;
    const g = l.match(/\bG0*([0-3])\b/);
    if (g) motion = +g[1];
    const f = l.match(/F([\d.]+)/);
    if (f) feed = Math.max(1, parseFloat(f[1]));
    if (/\bG(10|92|53|4)\b/.test(l)) return 0;
    const mx = l.match(/X(-?[\d.]+)/);
    const my = l.match(/Y(-?[\d.]+)/);
    if (!mx && !my) return 0;
    const nx = mx ? parseFloat(mx[1]) : x;
    const ny = my ? parseFloat(my[1]) : y;
    const d = Math.hypot(nx - x, ny - y);
    x = nx;
    y = ny;
    return (d / (motion === 0 ? travelSpeed : feed)) * 60;
  }
}

/**
 * Cumulative estimated time indexed by the number of lines the controller has acknowledged.
 * Lines are filtered exactly like the sender does (comments and blanks are never sent).
 */
export interface ProgressPlan {
  /** cum[i] = estimated seconds after the first i sent lines */
  cum: number[];
  total: number;
  /** pts[i] = head position after the first i sent lines (pts[0]: unknown start, taken as the first move's start) */
  pts: Pt[];
}

export function progressPlan(lines: string[], travelSpeed: number): ProgressPlan {
  const { times, pts: at } = walk(lines, travelSpeed);
  const cum: number[] = [0];
  const pts: Pt[] = [];
  lines.forEach((l, i) => {
    if (!l.replace(/;.*$/, '').trim()) return;
    cum.push(cum[cum.length - 1] + times[i]);
    pts.push(at[i]);
  });
  pts.unshift(pts[0] ?? { x: 0, y: 0 });
  return { cum, total: cum[cum.length - 1], pts };
}

/** How many lines back from the last acknowledged one GRBL may still hold (planner + serial buffer) */
const BUFFER_WINDOW = 200;

/**
 * How far the job really is, in estimated seconds. GRBL acknowledges a line as soon as it is
 * queued, not when it has run: with slow cuts the queue holds minutes of work, so counting
 * acknowledged lines runs far ahead. Instead find the queued line the head is on now (from its
 * reported position) and how far along it is. `from` is the line found last time (lines never
 * run backwards, which also keeps repeated passes over the same path apart).
 */
export function executedTime(plan: ProgressPlan, acked: number, pos: Pt | null, from: number): { done: number; line: number } {
  const last = Math.max(0, Math.min(acked, plan.cum.length - 1));
  if (!pos || last === 0) return { done: plan.cum[last], line: last };
  const lo = Math.max(1, from, last - BUFFER_WINDOW);
  let best = -1;
  let bestD = Infinity;
  let bestU = 0;
  for (let k = lo; k <= last; k++) {
    const a = plan.pts[k - 1];
    const b = plan.pts[k];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L2 = dx * dx + dy * dy;
    if (L2 < 1e-12 || plan.cum[k] - plan.cum[k - 1] <= 0) continue;
    const u = Math.max(0, Math.min(1, ((pos.x - a.x) * dx + (pos.y - a.y) * dy) / L2));
    const d = Math.hypot(a.x + dx * u - pos.x, a.y + dy * u - pos.y);
    // The earliest line wins unless a later one is clearly closer
    if (d < bestD - 0.05) (best = k), (bestD = d), (bestU = u);
  }
  // Not on any queued line (relative G-code, a pause, a jog…): fall back to the oldest that may still be queued
  if (best < 0 || bestD > 1) {
    const k = Math.max(Math.min(lo, last), from);
    return { done: plan.cum[Math.max(0, k - 1)], line: k };
  }
  return { done: plan.cum[best - 1] + (plan.cum[best] - plan.cum[best - 1]) * bestU, line: best };
}

/**
 * Elapsed and remaining time for a running job. The estimate is scaled by the pace measured
 * so far (real moves are slower than the pure distance/feed estimate because of acceleration),
 * once enough of the job has run for that to be meaningful.
 */
export function jobTiming(plan: { cum: number[]; total: number }, acked: number, elapsedS: number, doneS?: number) {
  const done = doneS ?? plan.cum[Math.max(0, Math.min(acked, plan.cum.length - 1))];
  const frac = plan.total > 0 ? done / plan.total : 0;
  const pace = frac > 0.03 && done > 1 ? Math.min(5, Math.max(0.5, elapsedS / done)) : 1;
  return { frac, remainingS: Math.max(0, (plan.total - done) * pace) };
}
