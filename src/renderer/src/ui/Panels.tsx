import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Anchor, FinishPos, Item, Layer, MachineProfile, OriginMode, Pt } from '../core/types';
import type { TraceOptions } from '../core/trace';
import { shapePaths } from '../core/shapes';
import { useGrbl, type PortInfo } from '../machine/useGrbl';
import { errorText, t } from '../i18n';
import { NumField } from './DesignBars';

type G = ReturnType<typeof useGrbl>;

// ---------- Machine connection + console ----------
export function ConnectionPanel({ g, machine, setMachine, locked }: { g: G; machine: MachineProfile; setMachine: (m: MachineProfile) => void; locked: boolean }) {
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [port, setPort] = useState('');
  const refresh = async () => {
    const l = await window.laser.listPorts();
    setPorts(l);
    if (!port && l.length) setPort(l[0].path);
  };
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <section className="panel">
      <h3>{t('conn.title')}</h3>
      <div className="row">
        <select value={port} onChange={(e) => setPort(e.target.value)} disabled={g.connected}>
          {ports.length === 0 && <option value="">{t('conn.noPorts')}</option>}
          {ports.map((p) => (
            <option key={p.path} value={p.path}>
              {p.path} {p.friendlyName || p.manufacturer}
            </option>
          ))}
        </select>
        <button onClick={refresh} disabled={g.connected} title={t('conn.rescan')}>
          ⟳
        </button>
      </div>
      <div className="row">
        <select value={machine.baud} onChange={(e) => setMachine({ ...machine, baud: +e.target.value })} disabled={g.connected}>
          {[115200, 250000, 57600, 9600].map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        {g.connected ? (
          <button onClick={g.disconnect} disabled={locked}>
            {t('conn.disconnect')}
          </button>
        ) : (
          <button className="go" disabled={!port} onClick={() => g.connect(port, machine.baud).catch((e) => alert(portOpenError(errorText(e))))}>
            {t('conn.connect')}
          </button>
        )}
      </div>
    </section>
  );
}

/** Machine messages and a command line (locked while a job runs). */
export function ConsolePanel({ g, locked }: { g: G; locked: boolean }) {
  const [cmd, setCmd] = useState('');
  return (
    <section className="panel console-panel">
      <div className="console">
        {g.log
          .slice(-80)
          .reverse()
          .map((l, i) => (
            <div key={i} className={l.startsWith('error') || l.startsWith('ALARM') ? 'err' : l.startsWith('>') ? 'out' : ''}>
              {l}
            </div>
          ))}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (cmd.trim()) g.send(cmd.trim());
          setCmd('');
        }}
      >
        {/* Locked while a job runs: manual commands must never be mixed into a job */}
        <input value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder={locked ? t('job.busy') : t('conn.cmdPlaceholder')} disabled={!g.connected || locked} />
        <button disabled={!g.connected || locked}>{t('conn.send')}</button>
      </form>
    </section>
  );
}

// ---------- Jogging, origin, homing ----------
/** Warn when the positioning beam has been on this long (s) */
const FIRE_WARN_S = 30;
/** Fire's maximum on-time can be set within these limits (s); it cannot be switched off */
export const FIRE_MAX_RANGE = { min: 10, max: 300 };
export const clampFireMax = (s: number) => Math.min(FIRE_MAX_RANGE.max, Math.max(FIRE_MAX_RANGE.min, Math.round(s) || 60));
export interface SavedPos {
  name: string;
  x: number;
  y: number;
}

export function JogPanel({
  g,
  jog,
  disabled,
  sMax,
  firePower,
  fireMaxS,
  step,
  setStep,
  feed,
  setFeed,
  goTo,
  positions,
  setPositions,
  pickOnCanvas,
  picking,
  jogHold,
  jogCancel,
}: {
  g: G;
  jog: (dx: number, dy: number) => void;
  /** Held button: jog towards the bed edge until released */
  jogHold: (dx: number, dy: number) => void;
  jogCancel: () => void;
  disabled: boolean;
  sMax: number;
  firePower: number;
  /** Fire switches itself off after this many seconds (0 = never) */
  fireMaxS: number;
  step: number;
  setStep: (s: number) => void;
  feed: number;
  setFeed: (f: number) => void;
  /** Move the head to a work position (checked against the bed) */
  goTo: (x: number, y: number) => void;
  positions: SavedPos[];
  setPositions: (p: SavedPos[]) => void;
  /** Arm the "click on the bed to move the laser there" tool */
  pickOnCanvas: () => void;
  picking: boolean;
}) {
  const [gx, setGx] = useState(0);
  const [gy, setGy] = useState(0);
  // Fire: a low-power beam to see where the laser points. It stays on until clicked again
  // (the main process still switches it off before a job, on STOP and on disconnect).
  // After FIRE_WARN_S seconds a warning reminds not to leave it on one spot.
  const [fireSince, setFireSince] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => window.laser.onFire(({ on }) => setFireSince(on ? Date.now() : null)), []);
  useEffect(() => {
    if (fireSince === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [fireSince]);
  const firing = fireSince !== null;
  const fireSecs = firing ? Math.floor((now - fireSince) / 1000) : 0;
  const fire = async () => {
    if (firing) return window.laser.fire(false);
    setNow(Date.now());
    await window.laser.fire(true, Math.round((sMax * firePower) / 100), fireMaxS).catch((e: Error) => g.push(`⚠ ${errorText(e)}`));
  };


  // Click = one step; hold (over 0.4 s) = keep moving until the button is released
  const holdRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; moving: boolean }>({ timer: null, moving: false });
  const release = () => {
    const h = holdRef.current;
    if (h.timer) clearTimeout(h.timer);
    h.timer = null;
    if (h.moving) jogCancel();
    h.moving = false;
  };
  const hold = (dx: number, dy: number) => ({
    disabled,
    title: t('jog.holdTip'),
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.button !== 0) return;
      release();
      const h = holdRef.current;
      h.timer = setTimeout(() => {
        h.timer = null;
        h.moving = true;
        jogHold(dx, dy);
      }, 400);
    },
    onPointerUp: () => {
      const h = holdRef.current;
      if (h.timer) {
        // Released before the hold started: a normal step
        release();
        jog(dx, dy);
      } else release();
    },
    onPointerLeave: release,
    onPointerCancel: release,
  });
  useEffect(() => release, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="panel">
      <h3>{t('jog.title')}</h3>
      <div className="jog">
        <span />
        <button {...hold(0, 1)}>▲ Y+</button>
        <span />
        <button {...hold(-1, 0)}>◀ X−</button>
        <button disabled={disabled} onClick={() => g.send('G90 G0 X0 Y0')} title={t('jog.home')}>⌂</button>
        <button {...hold(1, 0)}>X+ ▶</button>
        <span />
        <button {...hold(0, -1)}>▼ Y−</button>
        <span />
      </div>
      <div className="muted small">{t('jog.keysHint')}</div>
      <div className="row">
        <label>{t('jog.step')}</label>
        {[0.1, 1, 10, 50].map((s) => (
          <button key={s} className={s === step ? 'sel' : ''} onClick={() => setStep(s)}>
            {s}
          </button>
        ))}
      </div>
      <div className="row">
        <label>{t('jog.speed')}</label>
        <input type="number" value={feed} onChange={(e) => setFeed(Math.max(1, +e.target.value || 1))} />
      </div>
      <h4>{t('mv.goto')}</h4>
      <div className="row wrap goto-row">
        <label>X</label>
        <NumField value={gx} step={1} onCommit={setGx} />
        <label>Y</label>
        <NumField value={gy} step={1} onCommit={setGy} />
        <button className="go" disabled={disabled} onClick={() => goTo(gx, gy)}>
          {t('mv.go')}
        </button>
      </div>
      <div className="row wrap">
        <button disabled={disabled} className={picking ? 'sel' : ''} onClick={pickOnCanvas} title={t('mv.clickTip')}>
          ⌖ {t('mv.click')}
        </button>
        <button disabled={!g.connected} onClick={() => (setGx(+g.status.wpos.x.toFixed(2)), setGy(+g.status.wpos.y.toFixed(2)))} title={t('mv.fromHeadTip')}>
          ⇩ {t('mv.fromHead')}
        </button>
      </div>
      <h4>{t('mv.saved')}</h4>
      {positions.length === 0 && <div className="muted small">{t('mv.savedEmpty')}</div>}
      {positions.map((q, i) => (
        <div className="row saved-pos" key={i}>
          <input value={q.name} onChange={(e) => setPositions(positions.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))} />
          <span className="muted">
            {q.x.toFixed(1)}, {q.y.toFixed(1)}
          </span>
          <button className="tiny" disabled={disabled} onClick={() => goTo(q.x, q.y)} title={t('mv.go')}>
            ➜
          </button>
          <button className="tiny" onClick={() => setPositions(positions.filter((_, k) => k !== i))} title={t('mv.remove')}>
            ✕
          </button>
        </div>
      ))}
      <div className="row wrap">
        <button disabled={!g.connected} onClick={() => setPositions([...positions, { name: t('mv.posName', { n: positions.length + 1 }), x: +g.status.wpos.x.toFixed(2), y: +g.status.wpos.y.toFixed(2) }])}>
          + {t('mv.saveHead')}
        </button>
        <button onClick={() => setPositions([...positions, { name: t('mv.posName', { n: positions.length + 1 }), x: gx, y: gy }])}>+ {t('mv.saveXY')}</button>
      </div>
      <div className="row wrap">
        <button disabled={disabled} onClick={() => g.send('G10 L20 P1 X0 Y0')} title={t('jog.setOriginTip')}>
          📍 {t('jog.setOrigin')}
        </button>
        <button disabled={disabled} onClick={() => g.send('$H')} title={t('jog.homingTip')}>
          {t('jog.homing')}
        </button>
        <button disabled={!g.connected} onClick={() => g.send('$X')} title={t('jog.unlockTip')}>
          {t('jog.unlock')}
        </button>
        <button disabled={disabled} className={firing ? 'firing' : ''} onClick={fire} title={t('jog.fireTip')}>
          {firing ? `🔴 ${t('jog.fireOff')} · ${fireSecs}s` : `🔆 ${t('jog.fire', { power: firePower })}`}
        </button>
      </div>
      {firing && fireSecs >= Math.min(FIRE_WARN_S, fireMaxS / 2) && (
        <div className="fire-warn">
          {t('jog.fireLong', { s: fireSecs })}
          {` ${t('jog.fireAutoOff', { s: Math.max(0, fireMaxS - fireSecs) })}`}
        </div>
      )}
      <div className="row wrap" title={t('jog.airTip')}>
        <label>{t('jog.airTest')}</label>
        <button disabled={disabled} onClick={() => g.send('M8')}>{t('jog.airOn')}</button>
        <button disabled={disabled} onClick={() => g.send('M9')}>{t('jog.airOff')}</button>
        {g.connected && <AirBadge air={g.status.air} />}
      </div>
    </section>
  );
}

/** Air pump state as the controller reports it (not what the app last asked for). */
export function AirBadge({ air }: { air?: boolean }) {
  return (
    <span className={`air-badge ${air ? 'on' : air === false ? 'off' : ''}`} title={t('air.tip')}>
      💨 {t(air ? 'air.on' : air === false ? 'air.off' : 'air.unknown')}
    </span>
  );
}

// ---------- Job origin, framing, machine profile ----------
export interface RepeatOptions {
  count: number;
  /** Seconds to wait between runs (when not asking) */
  delay: number;
  /** Ask before each next run (e.g. to put in a new piece) */
  ask: boolean;
}
export const DEFAULT_REPEAT: RepeatOptions = { count: 1, delay: 0, ask: true };
const ANCHORS: Anchor[] = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];

export function JobPanel(p: {
  originMode: OriginMode;
  setOriginMode: (m: OriginMode) => void;
  anchor: Anchor;
  setAnchor: (a: Anchor) => void;
  userOrigin: Pt;
  setUserOrigin: (p: Pt) => void;
  /** Head position (work coordinates) while connected */
  headPos: Pt | null;
  finish: FinishPos;
  setFinish: (f: FinishPos) => void;
  runSelected: boolean;
  setRunSelected: (v: boolean) => void;
  selCount: number;
  machine: MachineProfile;
  openSettings: () => void;
  onPreview: () => void;
  openOptimize: () => void;
  openGrbl: () => void;
  /** Run the job several times (count), waiting `delay` s or asking between runs */
  repeat: RepeatOptions;
  setRepeat: (r: RepeatOptions) => void;
  /** Jobs finished so far (kept between sessions) */
  jobCount: number;
  resetJobCount: () => void;
  frameLoop: boolean;
  setFrameLoop: (v: boolean) => void;
}) {
  const m = p.machine;
  return (
    <section className="panel">
      <h3>{t('jobp.title')}</h3>
      <div className="row">
        <label>{t('jobp.startFrom')}</label>
        <select value={p.originMode} onChange={(e) => p.setOriginMode(e.target.value as OriginMode)} title={t('jobp.startFromTip')}>
          <option value="absolute">{t('jobp.absolute')}</option>
          <option value="current">{t('jobp.current')}</option>
          <option value="user">{t('jobp.user')}</option>
        </select>
      </div>
      {p.originMode === 'user' && (
        <div className="row wrap user-origin">
          <label>X</label>
          <NumField value={p.userOrigin.x} step={1} onCommit={(v) => p.setUserOrigin({ ...p.userOrigin, x: v })} />
          <label>Y</label>
          <NumField value={p.userOrigin.y} step={1} onCommit={(v) => p.setUserOrigin({ ...p.userOrigin, y: v })} />
          <button disabled={!p.headPos} onClick={() => p.headPos && p.setUserOrigin({ x: +p.headPos.x.toFixed(2), y: +p.headPos.y.toFixed(2) })} title={t('jobp.userSetTip')}>
            ⌖ {t('jobp.userSet')}
          </button>
        </div>
      )}
      {p.originMode !== 'absolute' && (
        <div className="row">
          <label>{t('jobp.anchor')}</label>
          <div className="anchors">
            {ANCHORS.map((a) => (
              <button key={a} className={a === p.anchor ? 'sel' : ''} onClick={() => p.setAnchor(a)} />
            ))}
          </div>
        </div>
      )}
      <div className="row">
        <label>{t('jobp.finish')}</label>
        <select value={p.finish} onChange={(e) => p.setFinish(e.target.value as FinishPos)} title={t('jobp.finishTip')}>
          <option value="start">{t('jobp.finishStart')}</option>
          <option value="zero">{t('jobp.finishZero')}</option>
          <option value="stay">{t('jobp.finishStay')}</option>
        </select>
      </div>
      <div className="row repeat-row" title={t('rep.tip')}>
        <label>{t('rep.count')}</label>
        <NumField value={p.repeat.count} min={1} step={1} onCommit={(v) => p.setRepeat({ ...p.repeat, count: Math.max(1, Math.min(999, Math.round(v))) })} />
        {p.repeat.count > 1 && (
          <label className="chk">
            <input type="checkbox" checked={p.repeat.ask} onChange={(e) => p.setRepeat({ ...p.repeat, ask: e.target.checked })} /> {t('rep.ask')}
          </label>
        )}
      </div>
      {p.repeat.count > 1 && !p.repeat.ask && (
        <div className="row repeat-row">
          <label>{t('rep.delay')}</label>
          <NumField value={p.repeat.delay} min={0} step={5} onCommit={(v) => p.setRepeat({ ...p.repeat, delay: Math.max(0, Math.min(3600, v)) })} />
          <span className="muted">s</span>
        </div>
      )}
      <div className="row">
        <span className="muted" title={t('rep.counterTip')}>
          {t('rep.counter', { n: p.jobCount })}
        </span>
        <button className="tiny" style={{ float: 'none' }} onClick={p.resetJobCount} disabled={!p.jobCount}>
          {t('rep.reset')}
        </button>
      </div>
      <label className="chk row" title={t('frame.loopTip')}>
        <input type="checkbox" checked={p.frameLoop} onChange={(e) => p.setFrameLoop(e.target.checked)} /> {t('frame.loop')}
      </label>
      <label className="chk row" title={t('jobp.runSelectedTip')}>
        <input type="checkbox" checked={p.runSelected} onChange={(e) => p.setRunSelected(e.target.checked)} /> {t('jobp.runSelected')}
        {p.runSelected && <span className="muted">{p.selCount ? t('jobp.runSelectedN', { n: p.selCount }) : t('jobp.runSelectedNone')}</span>}
      </label>
      <div className="row">
        <button onClick={p.onPreview} title="Alt+P">
          👁 {t('pv.open')}
        </button>
        <button onClick={p.openOptimize}>⇄ {t('opt.short')}</button>
      </div>
      <div className="row">
        <button onClick={p.openSettings}>⚙ {t('ms.open')}</button>
        <button onClick={p.openGrbl} title={t('gs.menu')}>
          $$
        </button>
        <span className="muted">{t('ms.summary', { w: m.bedW, h: m.bedH, s: m.sMax })}</span>
      </div>
    </section>
  );
}

/** Measured scan offset per speed (bidirectional engraving); used between the rows by interpolation. */
export function ScanOffsetTable({ machine: m, setMachine }: { machine: MachineProfile; setMachine: (m: MachineProfile) => void }) {
  const rows = m.scanOffsets ?? [];
  const save = (r: { speed: number; offset: number }[]) => setMachine({ ...m, scanOffsets: r });
  return (
    <div className="scan-offsets">
      <div className="row">
        <b title={t('scan.tip')}>{t('scan.title')}</b>
        <button className="tiny" title={t('scan.add')} onClick={() => save([...rows, { speed: rows.length ? rows[rows.length - 1].speed + 1000 : 3000, offset: 0 }])}>
          +
        </button>
      </div>
      {rows.length === 0 && <div className="muted">{t('scan.empty')}</div>}
      {rows.map((r, i) => (
        <div className="row" key={i}>
          <NumField value={r.speed} min={1} step={500} title={t('lp.speed')} onCommit={(v) => save(rows.map((x, k) => (k === i ? { ...x, speed: Math.max(1, Math.round(v)) } : x)))} />
          <span className="muted">mm/min →</span>
          <NumField value={r.offset} min={-1} step={0.01} title={t('scan.offset')} onCommit={(v) => save(rows.map((x, k) => (k === i ? { ...x, offset: Math.max(-1, Math.min(1, v)) } : x)))} />
          <span className="muted">mm</span>
          <button className="tiny" title={t('scan.remove')} onClick={() => save(rows.filter((_, k) => k !== i))}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------- Properties of the single selected object ----------
export function ItemPanel({
  item,
  layers,
  patch,
  onTrace,
  onSavePreset,
  onEditText,
  onEditNodes,
  onSaveScanOffset,
}: {
  item: Item;
  layers: Layer[];
  patch: (p: Partial<Item>) => void;
  onTrace: (o: TraceOptions) => void;
  onSavePreset: (it: Item) => void;
  onEditText: (it: Item) => void;
  onEditNodes: (it: Item) => void;
  /** Scan-offset test cell: store its offset for its speed in the machine table */
  onSaveScanOffset: (speed: number, offset: number) => void;
}) {
  const [th, setTh] = useState(128);
  const [smooth, setSmooth] = useState(0.8);
  /** Changing a shape parameter (corner radius, sides) regenerates the paths at the current size */
  const reshape = (spec: NonNullable<Item['shape']>) => {
    const paths = shapePaths(spec, item.w, item.h);
    if (paths) patch({ shape: spec, paths, srcW: item.w, srcH: item.h });
  };
  return (
    <section className="panel">
      <h3 title={item.name}>{t('item.title', { name: item.name })}</h3>
      <div className="row">
        <label>{t('item.name')}</label>
        <input value={item.name} onChange={(e) => patch({ name: e.target.value })} />
      </div>
      <div className="row">
        <label>{t('item.layer')}</label>
        <select value={item.layerId} onChange={(e) => patch({ layerId: e.target.value })}>
          {layers
            .filter((l) => (item.kind === 'bitmap') === (l.mode === 'image'))
            .map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
        </select>
      </div>
      <label className="chk row" title={t('lock.tip')}>
        <input type="checkbox" checked={!!item.locked} onChange={(e) => patch({ locked: e.target.checked || undefined })} /> 🔒 {t('lock.lock')}
      </label>
      <div className="row wrap">
        <button disabled={item.locked} onClick={() => patch({ w: item.srcW, h: item.srcH })}>{t('item.origSize')}</button>
        {item.text && (
          <button onClick={() => onEditText(item)} title={t('item.editTextTip')}>
            ✎ {t('item.editText')}
          </button>
        )}
        {item.kind === 'vector' && (
          <button onClick={() => onEditNodes(item)} title={t('item.editNodesTip')}>
            ⬚ {t('item.editNodes')}
          </button>
        )}
      </div>
      {item.shape?.type === 'rect' && (
        <div className="row">
          <label>{t('item.radius')}</label>
          <NumField value={item.shape.radius ?? 0} min={0} step={0.5} onCommit={(v) => reshape({ type: 'rect', radius: v })} />
        </div>
      )}
      {item.shape?.type === 'polygon' && (
        <div className="row">
          <label>{t('item.sides')}</label>
          <NumField value={item.shape.sides ?? 6} min={3} step={1} onCommit={(v) => reshape({ type: 'polygon', sides: Math.round(v) })} />
        </div>
      )}
      {item.shape?.type === 'star' && (
        <div className="grid4">
          <label>{t('item.points')}</label>
          <NumField value={item.shape.sides ?? 5} min={3} step={1} onCommit={(v) => reshape({ type: 'star', sides: Math.max(3, Math.min(64, Math.round(v))), inner: (item.shape as { inner?: number }).inner ?? 0.5 })} />
          <label title={t('item.innerTip')}>{t('item.inner')}</label>
          <NumField value={Math.round(((item.shape.inner ?? 0.5) * 100))} min={5} step={5} title={t('item.innerTip')} onCommit={(v) => reshape({ type: 'star', sides: (item.shape as { sides?: number }).sides ?? 5, inner: Math.max(0.05, Math.min(0.95, v / 100)) })} />
        </div>
      )}
      <div className="grid4">
        <label title={t('item.priorityTip')}>{t('item.priority')}</label>
        <NumField value={item.priority ?? 0} step={1} title={t('item.priorityTip')} onCommit={(v) => patch({ priority: Math.round(v) || undefined })} />
        <label title={t('item.powerScaleTip')}>{t('item.powerScale')}</label>
        <NumField value={item.powerScale ?? 100} min={0} step={5} title={t('item.powerScaleTip')} onCommit={(v) => patch({ powerScale: Math.max(0, Math.min(100, v)) === 100 ? undefined : Math.max(0, Math.min(100, v)) })} />
      </div>
      {item.kind === 'bitmap' && (
        <>
          <h4>{t('item.traceTitle')}</h4>
          <div className="row">
            <label>{t('item.threshold')}</label>
            <input type="range" min={1} max={254} value={th} onChange={(e) => setTh(+e.target.value)} />
            <span className="muted">{th}</span>
          </div>
          <div className="row">
            <label>{t('item.smooth')}</label>
            <input type="range" min={0} max={3} step={0.1} value={smooth} onChange={(e) => setSmooth(+e.target.value)} />
            <span className="muted">{smooth}</span>
          </div>
          <button onClick={() => onTrace({ threshold: th, minArea: 0.5, smooth })}>✎ {t('item.trace')}</button>
        </>
      )}
      {item.override?.scanOffset !== undefined && (
        <>
          <h4>{t('scan.title')}</h4>
          <div className="muted">{t('scan.cellHint', { speed: item.override.speed ?? 0, offset: item.override.scanOffset.toFixed(2) })}</div>
          <button className="go use-scan" onClick={() => onSaveScanOffset(item.override!.speed ?? 0, item.override!.scanOffset!)}>
            ⤴ {t('scan.useCell')}
          </button>
        </>
      )}
      {item.override && item.override.scanOffset === undefined && (
        <>
          <h4>{t('item.override')}</h4>
          <div className="muted">{t('item.overrideHint')}</div>
          <div className="grid4">
            <label>{t('lp.speed')}</label>
            <NumField value={item.override.speed ?? 0} min={1} step={10} onCommit={(v) => patch({ override: { ...item.override, speed: v } })} />
            <label>{t('lp.power')}</label>
            <NumField value={item.override.power ?? 0} min={0} step={1} onCommit={(v) => patch({ override: { ...item.override, power: Math.min(100, v) } })} />
          </div>
          <div className="row wrap">
            <button className="go" onClick={() => onSavePreset(item)}>
              ⤴ {t('item.saveToLib')}
            </button>
            <button onClick={() => patch({ override: undefined })}>{t('item.overrideClear')}</button>
          </div>
        </>
      )}
      <h4>{t('item.copiesTitle')}</h4>
      <div className="grid4">
        <label>{t('item.cols')}</label>
        <input type="number" min={1} value={item.copies.cols} onChange={(e) => patch({ copies: { ...item.copies, cols: Math.max(1, Math.floor(+e.target.value)) } })} />
        <label>{t('item.rows')}</label>
        <input type="number" min={1} value={item.copies.rows} onChange={(e) => patch({ copies: { ...item.copies, rows: Math.max(1, Math.floor(+e.target.value)) } })} />
        <label>{t('item.gapX')}</label>
        <input type="number" step={0.5} value={item.copies.gapX} onChange={(e) => patch({ copies: { ...item.copies, gapX: +e.target.value } })} />
        <label>{t('item.gapY')}</label>
        <input type="number" step={0.5} value={item.copies.gapY} onChange={(e) => patch({ copies: { ...item.copies, gapY: +e.target.value } })} />
      </div>
      <div className="muted">{t('item.total', { n: item.copies.cols * item.copies.rows })}</div>
    </section>
  );
}

/** The port could not be opened: the Windows error, and what to do about the common ones. */
export function portOpenError(msg: string): string {
  const base = t('conn.openFailed', { msg });
  // 31 = the USB-serial chip of the machine stopped answering (it needs a restart)
  if (/error code 31\b|GEN_FAILURE/i.test(msg)) return `${base}\n\n${t('conn.err31')}`;
  // 5 = access denied: another program (LightBurn, LaserGRBL, a second window) holds the port
  if (/Access denied|error code 5\b/i.test(msg)) return `${base}\n\n${t('conn.errBusy')}`;
  // 2 = the port is gone (cable unplugged, machine off)
  if (/File not found|cannot find|error code 2\b/i.test(msg)) return `${base}\n\n${t('conn.errGone')}`;
  return base;
}
