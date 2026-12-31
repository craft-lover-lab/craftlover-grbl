import { useState } from 'react';
import type { MachineProfile, Pt } from '../core/types';
import { circleFrom3, DEFAULT_INTERVAL_TEST, intervalValues, rotaryOf, rotaryScale, rotaryTestLines, type IntervalTestOptions, type RotarySettings } from '../core/laserTools';
import { t } from '../i18n';
import { NumField } from './DesignBars';
import { Dialog } from './ToolDialogs';

const title = (s: string) => s.replace(/…$/, '');

// ---------- Rotary (in the machine settings) ----------
export function RotarySection({ machine: m, setMachine, send, canMove }: { machine: MachineProfile; setMachine: (m: MachineProfile) => void; send?: (lines: string[]) => void; canMove: boolean }) {
  const r = rotaryOf(m);
  const set = (p: Partial<RotarySettings>) => setMachine({ ...m, rotary: { ...r, ...p } });
  const [testDia, setTestDia] = useState(r.objectDia);
  const k = rotaryScale({ ...r, enabled: true });
  return (
    <>
      <h4 title={t('rot.tip')}>{t('rot.title')}</h4>
      <p className="muted small">{t('rot.tip')}</p>
      <div className="grid2">
        <label>{t('rot.enabled')}</label>
        <input type="checkbox" checked={r.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <label>{t('rot.type')}</label>
        <select value={r.type} onChange={(e) => set({ type: e.target.value as RotarySettings['type'] })}>
          <option value="roller">{t('rot.roller')}</option>
          <option value="chuck">{t('rot.chuck')}</option>
        </select>
        <label title={t('rot.mmPerRotTip')}>{t('rot.mmPerRot')}</label>
        <NumField value={r.mmPerRotation} min={0.1} step={1} title={t('rot.mmPerRotTip')} onCommit={(v) => set({ mmPerRotation: Math.max(0.1, v) })} />
        {r.type === 'roller' ? (
          <>
            <label>{t('rot.rollerDia')}</label>
            <NumField value={r.rollerDia} min={1} step={1} onCommit={(v) => set({ rollerDia: Math.max(1, v) })} />
          </>
        ) : (
          <>
            <label>{t('rot.objectDia')}</label>
            <NumField value={r.objectDia} min={1} step={1} onCommit={(v) => set({ objectDia: Math.max(1, v) })} />
          </>
        )}
        <label title={t('rot.testTip')}>{t('rot.testDia')}</label>
        <div className="row">
          <NumField value={testDia} min={1} step={1} onCommit={(v) => setTestDia(Math.max(1, v))} />
          <button disabled={!send || !canMove || !k} onClick={() => send?.(rotaryTestLines(r, r.type === 'chuck' ? r.objectDia : testDia))} title={t('rot.testTip')}>
            ⟳ {t('rot.test')}
          </button>
        </div>
      </div>
      {k && <p className="muted small">{t('rot.scale', { k: k.toFixed(4) })}</p>}
    </>
  );
}

// ---------- Centre finder ----------
export function CenterFinderDialog({ laserPos, goTo, setOrigin, onClose }: { laserPos: Pt | null; goTo: (p: Pt) => void; setOrigin: (p: Pt) => void; onClose: () => void }) {
  const [pts, setPts] = useState<Pt[]>([
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ]);
  const set = (i: number, p: Pt) => setPts((a) => a.map((q, k) => (k === i ? p : q)));
  const c = circleFrom3(pts[0], pts[1], pts[2]);
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h3>⊙ {title(t('cf.title'))}</h3>
        <p className="muted small">{t('cf.help')}</p>
        {pts.map((p, i) => (
          <div key={i} className="row cf-row">
            <b>{i + 1}</b>
            <label>X</label>
            <NumField value={p.x} step={1} onCommit={(x) => set(i, { ...p, x })} />
            <label>Y</label>
            <NumField value={p.y} step={1} onCommit={(y) => set(i, { ...p, y })} />
            <button disabled={!laserPos} onClick={() => laserPos && set(i, { x: +laserPos.x.toFixed(2), y: +laserPos.y.toFixed(2) })}>
              ⌖ {t('cf.useLaser')}
            </button>
          </div>
        ))}
        <div className="cf-result">{c ? t('cf.result', { x: c.c.x.toFixed(2), y: c.c.y.toFixed(2), d: (2 * c.r).toFixed(2) }) : t('cf.none')}</div>
        <div className="row">
          <button disabled={!c || !laserPos} onClick={() => c && goTo(c.c)}>
            ➜ {t('cf.goto')}
          </button>
          <button disabled={!c} onClick={() => c && setOrigin(c.c)}>
            ⌂ {t('cf.origin')}
          </button>
          <span className="spacer" />
          <button className="go" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- Line interval test ----------
export function IntervalTestDialog({ onCreate, onClose }: { onCreate: (o: IntervalTestOptions) => void; onClose: () => void }) {
  const [o, setO] = useState<IntervalTestOptions>(() => {
    try {
      return { ...DEFAULT_INTERVAL_TEST, ...JSON.parse(localStorage.getItem('dlg.intervalTest') ?? '{}') };
    } catch {
      return DEFAULT_INTERVAL_TEST;
    }
  });
  const set = (p: Partial<IntervalTestOptions>) => setO({ ...o, ...p });
  return (
    <Dialog title={`▥ ${title(t('it.title'))}`} ok={t('common.add')} onOk={() => (localStorage.setItem('dlg.intervalTest', JSON.stringify(o)), onCreate(o))} onClose={onClose}>
      <p className="muted small">{t('it.help')}</p>
      <div className="grid4">
        <label>{t('it.from')}</label>
        <NumField value={o.from} min={0.02} step={0.01} onCommit={(v) => set({ from: Math.max(0.02, v) })} />
        <label>{t('it.to')}</label>
        <NumField value={o.to} min={0.02} step={0.01} onCommit={(v) => set({ to: Math.max(0.02, v) })} />
        <label>{t('it.steps')}</label>
        <NumField value={o.steps} min={2} step={1} onCommit={(v) => set({ steps: Math.max(2, Math.min(20, Math.round(v))) })} />
        <label>{t('it.cell')}</label>
        <NumField value={o.cell} min={3} step={1} onCommit={(v) => set({ cell: Math.max(3, v) })} />
        <label>{t('lp.speed')}</label>
        <NumField value={o.speed} min={1} step={100} onCommit={(v) => set({ speed: Math.max(1, v) })} />
        <label>{t('lp.power')}</label>
        <NumField value={o.power} min={0} step={1} onCommit={(v) => set({ power: Math.min(100, Math.max(0, v)) })} />
      </div>
      <p className="muted small mono">{intervalValues(o).join(' · ')} mm</p>
    </Dialog>
  );
}

// ---------- Custom shortcuts ----------
/** "Ctrl+Shift+K" from a key event; null for a lone modifier */
export function comboOf(e: { key: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey?: boolean }): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return null;
  const k = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', k].filter(Boolean).join('+');
}

export function KeysDialog({ commands, bindings, setBindings, onClose }: { commands: { key: string; label: string }[]; bindings: Record<string, string>; setBindings: (b: Record<string, string>) => void; onClose: () => void }) {
  const [filter, setFilter] = useState('');
  const list = commands.filter((c) => c.label.toLowerCase().includes(filter.toLowerCase()));
  const bind = (key: string, combo: string | null) => {
    const next = { ...bindings };
    // One command per key combination
    for (const k of Object.keys(next)) if (combo && next[k] === combo) delete next[k];
    if (combo) next[key] = combo;
    else delete next[key];
    setBindings(next);
  };
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal keys-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h3>⌨ {title(t('keys.custom'))}</h3>
        <p className="muted small">{t('keys.customHelp')}</p>
        <input placeholder={t('keys.filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <div className="keys-list">
          {list.map((c) => (
            <div key={c.key} className="keys-row">
              <span>{c.label}</span>
              <input
                className="keys-input"
                readOnly
                value={bindings[c.key] ?? ''}
                placeholder={t('keys.press')}
                onKeyDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.key === 'Escape') return (e.target as HTMLInputElement).blur();
                  if (e.key === 'Backspace' || e.key === 'Delete') return bind(c.key, null);
                  const combo = comboOf(e);
                  if (combo) bind(c.key, combo);
                }}
              />
              <button className="tiny" disabled={!bindings[c.key]} onClick={() => bind(c.key, null)} title={t('keys.clear')}>
                ✕
              </button>
            </div>
          ))}
        </div>
        <div className="row">
          <button onClick={() => setBindings({})} disabled={!Object.keys(bindings).length}>
            {t('keys.resetAll')}
          </button>
          <span className="spacer" />
          <button className="go" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
