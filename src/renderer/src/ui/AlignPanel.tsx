import type { Bounds, MachineProfile, Pt } from '../core/types';
import { shiftToFit, type FitInfo, type Mark } from '../core/printAlign';
import { t, type Key } from '../i18n';
import { NumField } from './DesignBars';

/**
 * Print & Cut, step by step. It sits in the side column (not in a window over the app), so the
 * jog buttons and Fire below it stay in reach and nothing recorded is lost by clicking elsewhere.
 */
export function AlignPanel(p: {
  marks: Mark[];
  tooMany: boolean;
  /** 2–3 objects are selected and can serve as marks */
  canUseSelection: boolean;
  useSelection: () => void;
  rec: (Pt | null)[];
  /** The mark the laser is at or going to */
  current: number;
  canMove: boolean;
  /** Reading the head position after it has stopped */
  busy: boolean;
  goMark: (i: number) => void;
  /** The positioning beam: it switches itself off after a while, so it can be lit again without moving */
  beamOn: boolean;
  beam: (on: boolean) => void;
  record: () => void;
  restart: () => void;
  /** Marks the laser cannot reach with the board where it is, and how far to move it */
  out: { out: number[]; shift: Pt | null };
  info: FitInfo | null;
  /** All marks are recorded, but no fit exists (marks on one line) */
  noFit: boolean;
  /** Where the laser will move once aligned; null when nothing would run */
  area: Bounds | null;
  outside: boolean;
  machine: MachineProfile;
  setReach: (r: { bedW?: number; bedH?: number }) => void;
  apply: () => void;
  done: boolean;
  close: () => void;
}) {
  const name = (m: Mark, i: number) => (m.corner ? t(`pc.${m.corner}` as Key) : t('pc.mark', { n: i + 1 }));
  const pct = (s: number) => `${s >= 1 ? '+' : ''}${((s - 1) * 100).toFixed(2)}`;
  const last = p.rec.filter(Boolean).length === p.marks.length - 1 && !p.rec[p.current];
  const n = (v: number) => v.toFixed(1);
  const sign = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
  const shift = p.area && p.outside ? shiftToFit(p.area, p.machine.bedW, p.machine.bedH) : null;
  return (
    <section className="panel align-panel">
      <h3>⌖ {t('pc.head')}</h3>
      {p.done ? (
        <>
          <div className="cf-result">✓ {t('pc.done')}</div>
          <div className="row">
            <button onClick={p.restart}>{t('pc.again')}</button>
            <span className="spacer" />
            <button className="go" onClick={p.close}>
              {t('common.close')}
            </button>
          </div>
        </>
      ) : (
        <>
          {p.tooMany && <p className="warn-text">{t('pc.tooMany')}</p>}
          {!p.marks.length && !p.tooMany && <p className="warn-text">{t('pc.noMarks')}</p>}
          {p.marks.length > 0 && <p className="muted small">{t('pc.help')}</p>}
          {p.marks.map((m, i) => (
            <div key={i} className={`row align-mark ${i === p.current ? 'cur' : ''}`}>
              <b>
                {p.rec[i] ? '✓' : `${i + 1}.`} {name(m, i)}
              </b>
              <span className="muted">{p.rec[i] ? `X ${p.rec[i]!.x.toFixed(2)}  Y ${p.rec[i]!.y.toFixed(2)}` : '—'}</span>
              <button disabled={!p.canMove || p.busy || p.out.out.includes(i) || (i > 0 && !p.rec.some(Boolean))} onClick={() => p.goMark(i)} title={t('pc.goTip')}>
                ➜ {t('pc.go')}
              </button>
            </div>
          ))}
          {p.marks.length > 0 && (
            <div className="row">
              <button className="go align-rec" disabled={!p.canMove || p.busy} onClick={p.record} title={t('pc.recordTip')}>
                ⌖ {t('pc.record', { name: name(p.marks[p.current], p.current) })}
                {!last && p.rec.some((r, i) => !r && i !== p.current) ? ` · ${t('pc.next')}` : ''}
              </button>
              <button disabled={!p.canMove || p.busy} className={p.beamOn ? 'firing' : ''} onClick={() => p.beam(!p.beamOn)} title={t('jog.fireTip')}>
                {p.beamOn ? `🔴 ${t('jog.fireOff')}` : `🔆 ${t('jog.fire', { power: p.machine.firePower ?? 3 })}`}
              </button>
            </div>
          )}
          {p.out.out.length > 0 && (
            <p className="warn-text">
              ⚠ {t('pc.markOut', { names: p.out.out.map((i) => name(p.marks[i], i)).join(', '), w: p.machine.bedW, h: p.machine.bedH })}{' '}
              {p.out.shift ? t('pc.markShift', { x: sign(p.out.shift.x), y: sign(p.out.shift.y) }) : t('pc.markNever')}
            </p>
          )}
          {p.marks.length === 2 && <p className="muted small">{t('pc.two')}</p>}
          {!p.marks.length && (
            <button disabled={!p.canUseSelection} onClick={p.useSelection}>
              {t('pc.useSel')}
            </button>
          )}
          {p.noFit && <p className="warn-text">{t('pc.noFit')}</p>}
          {p.info && (
            <div className="cf-result">
              {t('pc.result', { a: p.info.angle.toFixed(2), x: pct(p.info.scaleX), y: pct(p.info.scaleY), k: p.info.skew.toFixed(2) })}
              {p.area && <div>{t('pc.area', { x0: n(p.area.minX), x1: n(p.area.maxX), y0: n(p.area.minY), y1: n(p.area.maxY) })}</div>}
            </div>
          )}
          {p.info?.bad && <p className="warn-text">⚠ {t('pc.bad')}</p>}
          {p.info && !p.area && <p className="warn-text">⚠ {t('pc.empty')}</p>}
          {p.outside && (
            <p className="warn-text">
              ⚠ {t('pc.outside', { w: p.machine.bedW, h: p.machine.bedH })} {shift ? t('pc.shift', { x: sign(shift.x), y: sign(shift.y) }) : t('pc.tooBig')}
            </p>
          )}
          <div className="row" title={t('pc.reachTip')}>
            <label>{t('pc.reach')}</label>
            <NumField value={p.machine.bedW} min={10} step={1} title={t('pc.reachTip')} onCommit={(v) => p.setReach({ bedW: Math.max(10, v) })} />
            <span className="muted">×</span>
            <NumField value={p.machine.bedH} min={10} step={1} title={t('pc.reachTip')} onCommit={(v) => p.setReach({ bedH: Math.max(10, v) })} />
          </div>
          <div className="row">
            <button onClick={p.restart} disabled={!p.rec.some(Boolean)}>
              {t('pc.restart')}
            </button>
            <span className="spacer" />
            <button onClick={p.close}>{t('common.cancel')}</button>
            <button className="go" disabled={!p.info || p.info.bad || !p.area || p.outside} onClick={p.apply}>
              {t('pc.apply')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
