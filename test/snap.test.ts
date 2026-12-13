import { describe, expect, it } from 'vitest';
import { buildSnapIndex, findEdgeSnap, movingEdges } from '../src/renderer/src/core/snap';

describe('edge snapping while dragging', () => {
  const rect = (x: number, y: number, w: number, h: number) => [[{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y }]];
  const ix = buildSnapIndex([{ id: 's', paths: rect(0, 0, 100, 50), b: { minX: 0, minY: 0, maxX: 100, maxY: 50 } }]);
  it('puts a nearby parallel edge exactly on the other one (off the 0.5 mm grid)', () => {
    // A 100 × 30 panel dragged to 0.3 mm above the top edge (y = 50)
    const moving = movingEdges(rect(0, 0, 100, 30));
    const r = findEdgeSnap(ix, moving, { x: 10, y: 50.3 }, 1)!;
    expect(r.d.x).toBeCloseTo(10, 9);
    expect(r.d.y).toBeCloseTo(50, 9);
    // Overlapping by 0.2 mm snaps back as well
    expect(findEdgeSnap(ix, moving, { x: 10, y: 49.8 }, 1)!.d.y).toBeCloseTo(50, 9);
  });
  it('lines up a crossing pair of edges too', () => {
    // Into a corner: left side near the right side of the first panel (x = 100), bottom near
    // the top of a second panel below it (y = 0)
    const ix2 = buildSnapIndex([
      { id: 's', paths: rect(0, 0, 100, 50), b: { minX: 0, minY: 0, maxX: 100, maxY: 50 } },
      { id: 't', paths: rect(100, -60, 100, 60), b: { minX: 100, minY: -60, maxX: 200, maxY: 0 } },
    ]);
    const r = findEdgeSnap(ix2, movingEdges(rect(0, 0, 40, 50)), { x: 100.4, y: 0.3 }, 1)!;
    expect(r.d.x).toBeCloseTo(100, 9);
    expect(r.d.y).toBeCloseTo(0, 9);
    expect(r.edges.length).toBe(2);
  });
  it('ignores far or side-by-side-less edges', () => {
    expect(findEdgeSnap(ix, movingEdges(rect(0, 0, 100, 30)), { x: 10, y: 52 }, 1)).toBeNull();
    expect(findEdgeSnap(ix, movingEdges(rect(0, 0, 20, 30)), { x: 150, y: 50.3 }, 1)).toBeNull();
  });
});
