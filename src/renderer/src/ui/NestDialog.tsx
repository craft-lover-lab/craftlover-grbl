import { useEffect, useRef, useState } from 'react';
import type { NestResult } from '../core/nest';
import { DEFAULT_NEST, type NestOptions, type NestPlan } from '../core/nestPlan';
import { t } from '../i18n';
import { NumField } from './DesignBars';

const TIMES = [
  { ms: 1000, key: 'nest.timeFast' },
  { ms: 3000, key: 'nest.timeNormal' },
  { ms: 10000, key: 'nest.timeGood' },
  { ms: 30000, key: 'nest.timeBest' },
] as const;
const STEPS = [0, 180, 90, 45, 15, 5];

function loadOpts(): NestOptions {
  try {
    return { ...DEFAULT_NEST, ...JSON.parse(localStorage.getItem('nestOpts') ?? '{}') };
  } catch {
    return DEFAULT_NEST;
  }
}

/**
 * Contour nesting: options, then a background search with live progress. "Stop" keeps the
 * best layout found so far, "Cancel" changes nothing.
 */
export function NestDialog(p: {
  hasRect: boolean;
  onClose: () => void;
  plan: (o: NestOptions) => NestPlan | { error: 'nothing' | 'noRect' };
  apply: (plan: NestPlan, r: NestResult) => void;
}) {
  const [o, setO] = useState<NestOptions>(() => {
    const v = loadOpts();
    return p.hasRect ? v : { ...v, area: 'bed' };
  });
  const set = (x: Partial<NestOptions>) => setO((v) => ({ ...v, ...x }));
  const [run, setRun] = useState<{ plan: NestPlan; best: NestResult | null; tries: number; started: number; done: number; total: number } | null>(null);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(Date.now());
  const worker = useRef<Worker | null>(null);
  const latest = useRef<{ plan: NestPlan; best: NestResult | null } | null>(null);

  useEffect(() => () => worker.current?.terminate(), []);
  useEffect(() => {
    if (!run) return;
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [run]);

  const finish = (keep: boolean) => {
    worker.current?.terminate();
    worker.current = null;
    const l = latest.current;
    setRun(null);
    if (keep && l?.best) p.apply(l.plan, l.best);
    else if (!keep) p.onClose();
  };

  const start = () => {
    setErr('');
    try {
      localStorage.setItem('nestOpts', JSON.stringify(o));
    } catch {
      /* ignore */
    }
    const plan = p.plan(o);
    if ('error' in plan) return setErr(t(plan.error === 'noRect' ? 'nest.noRect' : 'nest.nothing'));
    const w = new Worker(new URL('../core/nestWorker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    latest.current = { plan, best: null };
    setRun({ plan, best: null, tries: 0, started: Date.now(), done: 0, total: 0 });
    w.onmessage = (e: MessageEvent<{ type: string; result?: NestResult; tries?: number; message?: string; done?: number; total?: number }>) => {
      const d = e.data;
      if (d.type === 'part') {
        setRun((r) => (r ? { ...r, done: d.done ?? 0, total: d.total ?? 0 } : r));
        return;
      }
      if (d.type === 'error') {
        setErr(d.message ?? '');
        worker.current?.terminate();
        worker.current = null;
        setRun(null);
        return;
      }
      if (d.result) {
        latest.current = { plan, best: d.result };
        setRun((r) => (r ? { ...r, best: d.result!, tries: d.tries ?? r.tries } : r));
      }
      if (d.type === 'done') finish(true);
    };
    w.postMessage({ input: plan.input, timeMs: o.timeMs });
  };

  const best = run?.best;
  const total = run?.plan.clusters.length ?? 0;
  return (
    <div className="modal-bg" onMouseDown={() => !run && p.onClose()}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h3>🧩 {t('nest.title')}</h3>
        <div className="muted">{t('nest.intro')}</div>
        <div className="grid2">
          <label>{t('nest.area')}</label>
          <select value={o.area} disabled={!!run} onChange={(e) => set({ area: e.target.value as NestOptions['area'] })}>
            <option value="bed">{t('nest.areaBed')}</option>
            <option value="rect" disabled={!p.hasRect}>
              {t('nest.areaRect')}
            </option>
          </select>
          <label title={t('nest.spacingTip')}>{t('nest.spacing')}</label>
          <NumField value={o.sharedEdges ? 0 : o.spacing} min={0} step={0.5} disabled={!!o.sharedEdges} onCommit={(v) => set({ spacing: Math.max(0, Math.min(50, v)) })} />
          <label title={t('nest.marginTip')}>{t('nest.margin')}</label>
          <NumField value={o.margin} min={0} step={0.5} onCommit={(v) => set({ margin: Math.max(0, Math.min(100, v)) })} />
          <label title={t('nest.rotateTip')}>{t('nest.rotate')}</label>
          <select value={o.rotateStep} disabled={!!run} onChange={(e) => set({ rotateStep: +e.target.value })}>
            {STEPS.map((s) => (
              <option key={s} value={s}>
                {s === 0 ? t('nest.rotateNone') : t('nest.rotateStep', { s })}
              </option>
            ))}
          </select>
          <label>{t('nest.time')}</label>
          <select value={o.timeMs} disabled={!!run} onChange={(e) => set({ timeMs: +e.target.value })}>
            {TIMES.map((x) => (
              <option key={x.ms} value={x.ms}>
                {t(x.key)}
              </option>
            ))}
          </select>
        </div>
        <label className="chk" title={t('nest.splitTip')}>
          <input type="checkbox" checked={o.split} disabled={!!run} onChange={(e) => set({ split: e.target.checked })} /> {t('nest.split')}
        </label>
        <label className="chk" title={t('nest.avoidTip')}>
          <input type="checkbox" checked={o.avoidOthers} disabled={!!run} onChange={(e) => set({ avoidOthers: e.target.checked })} /> {t('nest.avoid')}
        </label>
        <label className="chk" title={t('nest.sharedTip')}>
          <input type="checkbox" checked={!!o.sharedEdges} disabled={!!run} onChange={(e) => set({ sharedEdges: e.target.checked })} /> {t('nest.shared')}
        </label>
        <label className="chk" title={t('nest.fillTip')}>
          <input type="checkbox" checked={o.fill} disabled={!!run} onChange={(e) => set({ fill: e.target.checked })} /> {t('nest.fill')}
        </label>
        {run && (
          <div className="muted nest-progress">
            {best ? t('nest.running', { s: Math.max(0, Math.ceil((o.timeMs - (now - run.started)) / 1000)), tries: run.tries }) : t('nest.firstTime', { s: Math.round((now - run.started) / 1000) })}
            <br />
            {best
              ? o.fill
                ? t('nest.bestFill', { n: best.placements.length })
                : t('nest.best', { n: best.placements.length, total })
              : run.total
                ? t('nest.firstParts', { done: run.done, total: run.total })
                : t('nest.first')}
            {best?.bounds && ` · ${(best.bounds.maxX - best.bounds.minX).toFixed(0)} × ${(best.bounds.maxY - best.bounds.minY).toFixed(0)} mm`}
          </div>
        )}
        {err && <div className="air-warn">⚠ {err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {run ? (
            <>
              <button onClick={() => finish(false)}>{t('common.cancel')}</button>
              <button className="go" disabled={!best} onClick={() => finish(true)} title={t('nest.stopTip')}>
                ■ {t('nest.stop')}
              </button>
            </>
          ) : (
            <>
              <button onClick={p.onClose}>{t('common.cancel')}</button>
              <button className="go nest-start" onClick={start}>
                {t('nest.start')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
