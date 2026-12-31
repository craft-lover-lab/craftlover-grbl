import { useEffect, useMemo, useRef, useState } from 'react';
import type { Anchor, Bounds, FinishPos, Item, JobOptions, Layer, MachineProfile, MaterialPreset, OriginMode, Pt } from '../core/types';
import { itemBounds, itemsBounds, uid } from '../core/geometry';
import { activeItems, frameGcode, gcodeBounds, generateJob, insideBed, jobBounds, startPoint } from '../core/gcode';
import { resumeGcode } from '../core/gcodeSim';
import { PreviewDialog } from './PreviewDialog';
import { checkMachineTravel } from '../core/limits';
import { executedTime, jobTiming, progressPlan, type ProgressPlan } from '../core/gcodeTime';
import { importSvg } from '../io/svg';
import { importPdf, importRaster } from '../io/image';
import { layoutLine, placeOnPath, textToPaths, type TextAlign, type TextOnPathOptions } from '../io/text';
import { parseProject, serializeProject } from '../io/project';
import { traceBitmap, type TraceOptions } from '../core/trace';
import { useGrbl, type GrblStatus, type UpdateState } from '../machine/useGrbl';
import { allTranslations, errorText, getLang, keyForLabel, LANGS, setLang, t, useLang, type Key, type Lang } from '../i18n';
import { Workspace, type NewItem, type Tool } from './Workspace';
import { TextDialog } from './TextDialog';
import { useHistory } from './useHistory';
import { MaterialLibrary } from './MaterialLibrary';
import { TestGridDialog } from './TestGridDialog';
import { migrateLegacyOrder } from '../core/layers';
import { booleanPaths, type BoolOp } from '../core/boolean';
import { itemWithPaths, worldPaths } from '../core/nodes';
import { breakApart, containedIds, dissolveGroups, groupByOutline, groupItems, makeGroup, openShapeIds, smallerIds, ungroupItem } from '../core/group';
import { builtinPresets, normalizePresets, presetFromLayer, presetToLayer } from '../core/materials';
import { buildTestGrid, type TestGridOptions } from '../core/testGrid';
import { cleanScanOffsets } from '../core/scanOffset';
import { applyNestResult, buildNestPlan, DEFAULT_NEST, type NestOptions, type NestPlan } from '../core/nestPlan';
import { nest, type NestResult } from '../core/nest';
import { NestDialog } from './NestDialog';
import { PALETTE, Palette, PropertyBar, TOOL_LAYERS, ToolBar, type PropertyActions } from './DesignBars';
import { circularArray, closePaths, filletPaths, gridArray, offsetPaths, removeDuplicates } from '../core/designTools';
import { FilletDialog, QrDialog, SmallerDialog, TextPathDialog, VarTextDialog, type QrSpec } from './DesignDialogs';
import { qrPaths } from '../core/qr';
import { CenterFinderDialog, comboOf, IntervalTestDialog, KeysDialog } from './LaserTools';
import { AlignPanel } from './AlignPanel';
import { findMarks, fitInfo, fitMarks, guessMark, marksFromObjects, marksOutOfReach, onlyCrosses, transformDesign, type LastMarks } from '../core/printAlign';
import { buildIntervalTest, rotaryOf, type IntervalTestOptions } from '../core/laserTools';
import { exportDxf, exportSvg, maskFromShapes } from '../io/exportVec';
import { rasterize } from '../core/raster';
import { advanceVars, DEFAULT_VARS, expandVars, hasVars, normalizeVars, type VarState } from '../core/varText';
import { CircularArrayDialog, ClosePathsDialog, GridArrayDialog, OffsetDialog, type CircularSpec, type GridSpec, type OffsetSpec } from './ToolDialogs';
import { clampFireMax } from './Panels';
import { AirBadge, ConnectionPanel, ConsolePanel, DEFAULT_REPEAT, ItemPanel, JobPanel, JogPanel, type RepeatOptions, type SavedPos } from './Panels';
import { importDxf } from '../io/dxf';
import { CutSettingsDialog, LayersTable } from './LayersTable';
import { MachineDialog, ShortcutsDialog } from './MachineDialog';
import { SetupWizard } from './SetupWizard';
import { UpdateDialog } from './UpdateDialog';
import { newMachineId, normalizeMachines } from '../core/machines';
import { ChecklistDialog, GrblSettingsDialog, MacroDialog, MacroPanel, normalizeMacros, OptimizeDialog, OverrideBar, type Macro } from './RunDialogs';
import { normalizeOptimize, userLines, type OptimizeOptions } from '../core/optimize';
import { checkGcodeFile, OVR } from '../core/grblSettings';
import { MenuBar, PopupMenu, TabArea, type MenuItem } from './Menus';
import { alignItems, cloneItems, distributeItems, flipItems, moveItems, rotateItems, scaleItems, selBounds } from './designOps';

const DEFAULT_MACHINE: MachineProfile = {
  name: 'Sculpfun S30',
  laser: '10W diode',
  bedW: 410,
  bedH: 400,
  sMax: 1000,
  baud: 115200,
  frameSpeed: 3000,
  // Frame with a faint, visible beam (toggle next to the Frame button to frame with the laser off)
  framePower: 1,
  frameBeam: true,
  // Positioning beam ("Fire"): bright enough to see on a 10 W diode, far below marking power
  firePower: 3,
  // Air assist via M8/M9 (standard GRBL 1.1 accepts it even when no pump is wired)
  airAssist: true,
  // Fire switches itself off after a minute (FIRE_MAX_RANGE)
  fireMaxS: 60,
  travelSpeed: 6000,
};

/** Saved machine profile, upgraded to the current fields. */
/** The project website and the donation page (both allowed by the main process) */
const SITE = 'https://clgrbl.craftlover.shop';
const KOFI = 'https://ko-fi.com/caftloverlab';

/** Files that can be dropped on the window */
const IMPORT_EXT = ['svg', 'dxf', 'png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp', 'pdf', 'eps', 'ai'];
const GCODE_EXT = ['gcode', 'nc', 'gc', 'ngc', 'tap'];

function initialMachine(): MachineProfile {
  let m = load('machine', DEFAULT_MACHINE);
  // v0.1 framed with the laser off (0 %) and had no toggle: switch to the visible beam once
  if (m.frameBeam === undefined) m = { ...m, frameBeam: true, framePower: m.framePower > 0 ? m.framePower : 1 };
  // Air assist used to be an opt-in machine option; it is on by default now
  if (m.airAssist === undefined) m = { ...m, airAssist: true };
  // After STOP the machine never moves on its own any more (the old option is dropped)
  delete (m as { returnAfterStop?: boolean }).returnAfterStop;
  m = { ...m, fireMaxS: clampFireMax(m.fireMaxS ?? 60) };
  if (!m.id) m = { ...m, id: newMachineId() };
  return m;
}
/** A fresh install: no machine was ever saved and the setup wizard was never finished or skipped */
function isFirstRun() {
  try {
    return localStorage.getItem('machine') === null && localStorage.getItem('setupDone') === null;
  } catch {
    return false;
  }
}

/** "1:05" / "1:02:03" */
const clock = (s: number) => {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const mm = String(Math.floor((t % 3600) / 60)).padStart(h ? 2 : 1, '0');
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

const baseLayer = { minPower: 0, passes: 1, lineInterval: 0.1, dither: 'floyd' as const, threshold: 128, overscan: 2.5, bidirectional: true, enabled: true };

/**
 * Default layers, named in the current language. Layers run top to bottom,
 * so engraving comes first and the outer cut last.
 */
const defaultLayers = (): Layer[] => [
  { ...baseLayer, id: 'image', name: t('layer.image'), color: '#333333', mode: 'image', speed: 3000, power: 50 },
  { ...baseLayer, id: 'fill', name: t('layer.fill'), color: '#18a058', mode: 'fill', speed: 6000, power: 40 },
  { ...baseLayer, id: 'score', name: t('layer.score'), color: '#2f7cf6', mode: 'line', speed: 3000, power: 30, air: true },
  { ...baseLayer, id: 'cut', name: t('layer.cut'), color: '#e5243b', mode: 'line', speed: 300, power: 100, air: true },
];

/** Saved layers; lists saved before layer ordering existed are migrated once. */
function initialLayers(): Layer[] {
  try {
    const v = localStorage.getItem('layers');
    if (!v) return defaultLayers();
    // Line (cut/score) layers saved before air assist existed get it switched on
    const ls: Layer[] = (JSON.parse(v) as Layer[]).map((l) => (l.air === undefined ? { ...l, air: l.mode === 'line' } : l));
    return localStorage.getItem('layerOrder') === '2' ? ls : migrateLegacyOrder(ls);
  } catch {
    return defaultLayers();
  }
}

type Doc = { items: Item[]; layers: Layer[] };
type Upd<T> = T | ((old: T) => T);
const apply = <T,>(u: Upd<T>, old: T): T => (typeof u === 'function' ? (u as (o: T) => T)(old) : u);

const COPIES_1 = { cols: 1, rows: 1, gapX: 5, gapY: 5 };

function load<T>(k: string, d: T): T {
  try {
    const v = localStorage.getItem(k);
    return v ? { ...d, ...JSON.parse(v) } : d;
  } catch {
    return d;
  }
}

/** Cursor position for the status bar, outside React state so moving the mouse does not re-render the app. */
const cursorBus = {
  pt: null as Pt | null,
  info: undefined as string | undefined,
  subs: new Set<() => void>(),
  set(pt: Pt | null, info?: string) {
    this.pt = pt;
    this.info = info;
    this.subs.forEach((f) => f());
  },
};
function CursorReadout() {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((n) => n + 1);
    cursorBus.subs.add(f);
    return () => void cursorBus.subs.delete(f);
  }, []);
  const p = cursorBus.pt;
  return (
    <span className="st-cursor" title={t('st.cursorTip')}>
      {p ? `X ${p.x.toFixed(2)}  Y ${p.y.toFixed(2)}` : 'X —  Y —'}
      {cursorBus.info && <b> · {cursorBus.info}</b>}
    </span>
  );
}

/** Side-column tab, remembered between sessions */
function useStoredTab(key: string, first: string): [string, (v: string) => void] {
  const [v, setV] = useState(() => {
    try {
      return localStorage.getItem(key) ?? first;
    } catch {
      return first;
    }
  });
  return [
    v,
    (x: string) => {
      setV(x);
      try {
        localStorage.setItem(key, x);
      } catch {
        /* ignore */
      }
    },
  ];
}

/** A small setting remembered between sessions (JSON in localStorage) */
function useStored<T>(key: string, first: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key);
      return s ? (JSON.parse(s) as T) : first;
    } catch {
      return first;
    }
  });
  return [
    v,
    (x: T) => {
      setV(x);
      try {
        localStorage.setItem(key, JSON.stringify(x));
      } catch {
        /* ignore */
      }
    },
  ];
}

/** Lines GRBL may already hold in its planner and serial buffer when a job is stopped */
const RESUME_BACKOFF = 20;

const fmtTime = (s: number) => {
  const m = Math.floor(s / 60);
  return m >= 60 ? t('time.hm', { h: Math.floor(m / 60), m: m % 60 }) : t('time.ms', { m, s: Math.round(s % 60) });
};

export function App() {
  const lang = useLang();
  const g = useGrbl();
  const [machine, setMachine] = useState<MachineProfile>(initialMachine);
  // Every machine the user has set up; the current one is kept in sync with `machine`
  const [machines, setMachines] = useState<MachineProfile[]>(() => {
    try {
      return normalizeMachines(JSON.parse(localStorage.getItem('machines') ?? '[]'), machine);
    } catch {
      return [machine];
    }
  });
  /** Setup wizard: 'first' on a fresh install, 'add' for another machine */
  const [setup, setSetup] = useState<'first' | 'add' | null>(() => (isFirstRun() ? 'first' : null));
  // Objects and layers share one undo/redo history (Ctrl+Z / Ctrl+Y)
  const hist = useHistory<Doc>({ items: [], layers: initialLayers() });
  const { items, layers } = hist.state;
  const setItems = (u: Upd<Item[]>) => hist.commit((d) => ({ ...d, items: apply(u, d.items) }));
  const setLayers = (u: Upd<Layer[]>) => hist.commit((d) => ({ ...d, layers: apply(u, d.layers) }));
  const liveItems = (fn: (a: Item[]) => Item[]) => hist.set((d) => ({ ...d, items: fn(d.items) }));
  // Material library (persisted by the main process)
  const [presets, setPresetsState] = useState<MaterialPreset[]>([]);
  const [libDlg, setLibDlg] = useState<{ target?: Layer; draft?: MaterialPreset } | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const [nestOpen, setNestOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  /** The group the user double-clicked into: its members are selected one by one */
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const setSelectedId = (id: string | null) => setSelectedIds(id ? [id] : []);
  const [tool, setTool] = useState<Tool>('select');
  const [sides, setSides] = useState(6);
  const [star, setStar] = useState(false);
  const [activeLayerId, setActiveLayerId] = useState('cut');
  const [textAt, setTextAt] = useState<Pt | null>(null);
  /** Text object being edited in the text dialog */
  const [textEdit, setTextEdit] = useState<Item | null>(null);
  const clipboard = useRef<Item[]>([]);
  const [originMode, setOriginMode] = useState<OriginMode>('absolute');
  const [anchor, setAnchor] = useState<Anchor>('bl');
  const [showPreview, setShowPreview] = useState(false);
  // Phase 2: where jobs start and end, what runs, moving the head
  const [userOrigin, setUserOrigin] = useStored<Pt>('userOrigin', { x: 0, y: 0 });
  const [finish, setFinish] = useStored<FinishPos>('finishPos', 'start');
  const [runSelected, setRunSelected] = useState(false);
  const [jogStep, setJogStep] = useStored('jogStep', 10);
  const [jogFeed, setJogFeed] = useStored('jogFeed', 3000);
  const [positions, setPositions] = useStored<SavedPos[]>('savedPositions', []);
  /** Preview window: the G-code shown, where the head starts, and the line to open at */
  /** `file`: a G-code file opened to run (its name), not the current design */
  const [previewDlg, setPreviewDlg] = useState<{ lines: string[]; start: Pt; initialLine?: number; file?: string; afterLoss?: boolean } | null>(null);
  /** The last G-code sent as a job (for "continue after STOP") */
  const lastRun = useRef<{ lines: string[]; start: Pt } | null>(null);
  // Phase-1 layout: side column tabs, dialogs, context menu
  const [topTab, setTopTab] = useStoredTab('tab.top', 'layers');
  const [bottomTab, setBottomTab] = useStoredTab('tab.bottom', 'laser');
  const [cutDlg, setCutDlg] = useState<string | null>(null);
  const [machineOpen, setMachineOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [gsOpen, setGsOpen] = useState(false);
  const [optOpen, setOptOpen] = useState(false);
  const [macroOpen, setMacroOpen] = useState(false);
  /** Snapshot tests only: settings / overrides to show without a machine */
  const [gsDemo, setGsDemo] = useState<Record<string, string> | undefined>();
  const [ovDemo, setOvDemo] = useState<GrblStatus['ov'] | undefined>();
  const [optimizeRaw, setOptimize] = useStored<OptimizeOptions>('optimize', normalizeOptimize(null));
  const optimize = normalizeOptimize(optimizeRaw);
  const [macrosRaw, setMacros] = useStored<Macro[]>('macros', []);
  const macros = normalizeMacros(macrosRaw);
  /** Checklist before a job: the question that waits for the user */
  const [askRun, setAskRun] = useState<{ message: string; items: string[]; resolve: (ok: boolean) => void } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const sideRef = useRef<HTMLElement>(null);
  const [split, setSplit] = useState(() => {
    const v = Number(localStorage.getItem('sideSplit'));
    return v >= 0.2 && v <= 0.85 ? v : 0.58;
  });
  useEffect(() => {
    try {
      localStorage.setItem('sideSplit', String(split));
    } catch {
      /* ignore */
    }
  }, [split]);
  /** Drag the bar between the two side areas */
  const startSplit = (e: React.MouseEvent) => {
    e.preventDefault();
    const r = sideRef.current!.getBoundingClientRect();
    const mv = (ev: MouseEvent) => setSplit(Math.min(0.85, Math.max(0.2, (ev.clientY - r.top) / r.height)));
    const up = () => {
      window.removeEventListener('mousemove', mv);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', mv);
    window.addEventListener('mouseup', up);
  };
  const [busy, setBusy] = useState('');

  useEffect(() => localStorage.setItem('machine', JSON.stringify(machine)), [machine]);
  useEffect(() => {
    setMachines((list) => (list.some((m) => m.id === machine.id) ? list.map((m) => (m.id === machine.id ? machine : m)) : [...list, machine]));
  }, [machine]);
  useEffect(() => localStorage.setItem('machines', JSON.stringify(machines)), [machines]);
  function switchMachine(id: string) {
    const m = machines.find((x) => x.id === id);
    if (!m || m.id === machine.id) return;
    if (running) return alert(t('job.busy'));
    setMachine(m);
    g.push(t('mach.switched', { name: m.name }));
  }
  function deleteMachine(id: string) {
    if (machines.length < 2) return;
    const m = machines.find((x) => x.id === id);
    if (!m || !confirm(t('mach.deleteConfirm', { name: m.name }))) return;
    if (id === machine.id) {
      if (running) return alert(t('job.busy'));
      setMachine(machines.find((x) => x.id !== id)!);
    }
    setMachines((list) => list.filter((x) => x.id !== id));
  }
  /** The wizard finished: a fresh install replaces the built-in default, otherwise a machine is added */
  function setupDone(p: MachineProfile | null) {
    const mode = setup;
    setSetup(null);
    try {
      localStorage.setItem('setupDone', '1');
    } catch {
      /* the wizard shows again next time */
    }
    if (!p) return;
    if (mode === 'first') {
      const m = { ...p, id: machine.id };
      setMachine(m);
      setMachines([m]);
    } else {
      setMachine({ ...p, id: newMachineId() });
    }
    g.push(t('mach.switched', { name: p.name }));
  }
  useEffect(() => {
    localStorage.setItem('layers', JSON.stringify(layers));
    localStorage.setItem('layerOrder', '2');
  }, [layers]);

  // Load the material library; seed it with the built-in starting points on first run
  useEffect(() => {
    window.laser
      ?.loadLibrary?.()
      .then((data) => {
        let list: MaterialPreset[];
        try {
          list = data == null ? builtinPresets() : normalizePresets(data);
        } catch {
          list = builtinPresets();
        }
        setPresetsState(list);
        if (data == null) window.laser.saveLibrary(list);
      })
      .catch(() => setPresetsState(builtinPresets()));
  }, []);
  const setPresets = (p: MaterialPreset[]) => {
    setPresetsState(p);
    window.laser.saveLibrary(p);
  };
  // Tell the main process which language to use for native dialogs
  useEffect(() => {
    window.laser?.setLang?.(lang);
    // Default layers whose names were never edited follow the UI language
    // (not an undoable edit, so it bypasses the history)
    hist.set((d) => ({
      ...d,
      layers: d.layers.map((l) => {
        const key = `layer.${l.id}` as Key;
        return ['cut', 'score', 'fill', 'image'].includes(l.id) && allTranslations(key).includes(l.name) ? { ...l, name: t(key) } : l;
      }),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  const selSet = new Set(selectedIds);
  const selItems = items.filter((i) => selSet.has(i.id));
  const selected = selItems.length === 1 ? selItems[0] : null;
  // Leaving an open group: once nothing of it is selected, its members are taken together again
  const inOpenGroup = !!openGroup && selItems.some((i) => i.groupId === openGroup);
  useEffect(() => {
    if (openGroup && !inOpenGroup) setOpenGroup(null);
  }, [openGroup, inOpenGroup]);
  /** Selected objects that may be changed (locked ones stay where they are) */
  const editSet = new Set(selItems.filter((i) => !i.locked).map((i) => i.id));
  const [toolDlg, setToolDlg] = useState<'offset' | 'grid' | 'circ' | 'close' | null>(null);
  /** Phase 7 dialogs */
  const [designDlg, setDesignDlg] = useState<'fillet' | 'smaller' | 'qr' | 'vars' | null>(null);
  /** Text on path: the text object and the path it follows, as they were when the dialog opened */
  const [textPath, setTextPath] = useState<{ text: Item; path: Item; applied: boolean } | null>(null);
  const [snapObjects, setSnapObjects] = useStored('snapObjects', true);
  const [wireframe, setWireframe] = useStored('wireframe', false);
  // ---------- Phase 10: repeat, job counter, continuous frame, recent projects ----------
  const [repeat, setRepeat] = useStored<RepeatOptions>('repeat', DEFAULT_REPEAT);
  const [jobCount, setJobCount] = useStored('jobCount', 0);
  const [frameLoop, setFrameLoop] = useStored('frameLoop', false);
  /** A continuous frame is going round (true until it is stopped) */
  const [framing, setFraming] = useState(false);
  const framingRef = useRef(false);
  const [recent, setRecent] = useState<{ name: string; path: string }[]>([]);
  const refreshRecent = () => window.laser?.recentProjects?.().then(setRecent).catch(() => {});
  useEffect(() => {
    refreshRecent();
  }, []);
  /** Runs still to go in a repeated job (0 = none) and which run is going */
  const repeatRef = useRef({ left: 0, n: 0, total: 0 });
  const [repeatInfo, setRepeatInfo] = useState<{ n: number; total: number; waitUntil: number } | null>(null);
  /** Custom keyboard shortcuts: menu command (its text key) → key combination */
  const [shortcuts, setShortcuts] = useStored<Record<string, string>>('shortcuts', {});
  const [laserDlg, setLaserDlg] = useState<'center' | 'interval' | 'keys' | null>(null);
  /** Default cut settings per colour: new layers of that colour start with them */
  const [colorDefaults, setColorDefaults] = useStored<Record<string, MaterialPreset>>('colorDefaults', {});
  const withColorDefault = (l: Layer, keepMode: boolean): Layer => {
    const d = colorDefaults[l.color.toLowerCase()];
    if (!d) return l;
    const s = presetToLayer(normalizePresets([d])[0] ?? d);
    return { ...l, ...s, mode: keepMode ? l.mode : s.mode ?? l.mode };
  };
  const [varsRaw, setVarsRaw] = useStored<VarState>('varText', DEFAULT_VARS);
  const vars = normalizeVars(varsRaw);
  const setVars = (v: VarState) => setVarsRaw(normalizeVars(v));
  const patchItem = (id: string, patch: Partial<Item>) => setItems((a) => a.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  // Typing into one layer field collapses into a single undo step
  const patchLayer = (id: string, patch: Partial<Layer>) =>
    hist.commitMerge(`layer:${id}:${Object.keys(patch).join(',')}`, (d) => ({ ...d, layers: d.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));
  const layerCounts = items.reduce<Record<string, number>>((m, i) => ((m[i.layerId] = (m[i.layerId] ?? 0) + 1), m), {});

  /** First palette color not used by any layer. */
  const freeColor = (ls: Layer[] = layers) => PALETTE.find((c) => !ls.some((l) => l.color.toLowerCase() === c)) ?? PALETTE[ls.length % PALETTE.length];

  function addLayer() {
    const l: Layer = withColorDefault({ ...baseLayer, id: uid(), name: t('layer.new', { n: layers.length + 1 }), color: freeColor(), mode: 'line', speed: 1000, power: 20, air: true }, false);
    setLayers((a) => [...a, l]);
  }

  function removeLayer(id: string) {
    const l = layers.find((x) => x.id === id);
    if (!l) return;
    if (layers.length <= 1) return alert(t('layers.lastOne'));
    if (layerCounts[id]) return alert(t('layers.inUse', { name: l.name, n: layerCounts[id] }));
    setLayers((a) => a.filter((x) => x.id !== id));
    if (activeLayerId === id) setActiveLayerId(layers.find((x) => x.id !== id)!.id);
  }

  /** Change every layer at once (layer table menu: only this layer, show all, …) */
  const setAllLayers = (fn: (l: Layer) => Partial<Layer>) => setLayers((a) => a.map((l) => ({ ...l, ...fn(l) })));
  const selectLayerObjects = (id: string) => {
    setSelectedIds(items.filter((i) => i.layerId === id).map((i) => i.id));
    setActiveLayerId(id);
  };
  const invertSelection = () => setSelectedIds(items.filter((i) => !selSet.has(i.id) && !layers.find((l) => l.id === i.layerId)?.hidden).map((i) => i.id));
  const zoom = (k: 'in' | 'out' | 'fit' | 'objects') => window.dispatchEvent(new CustomEvent('ws-zoom', { detail: k }));

  function moveLayer(from: number, to: number) {
    if (to < 0 || to >= layers.length || from === to) return;
    setLayers((a) => {
      const b = [...a];
      const [x] = b.splice(from, 1);
      b.splice(to, 0, x);
      return b;
    });
  }

  function applyPreset(layerId: string, pr: MaterialPreset) {
    setLayers((a) => a.map((l) => (l.id === layerId ? { ...l, ...presetToLayer(pr) } : l)));
  }

  /** "Save as material preset" from a test cell: the layer settings plus the cell's own speed/power. */
  function savePresetFromItem(it: Item) {
    const l = layers.find((x) => x.id === it.layerId);
    if (!l) return;
    const draft = presetFromLayer({ ...l, ...it.override }, { machine: machine.name, laser: machine.laser });
    // The test layer's name means nothing in the library; describe the operation by its mode instead
    draft.operation = t(`mode.${l.mode}` as Key).replace(/\s*\(.*\)$/, '');
    setLibDlg({ draft });
  }

  async function createTestGrid(o: TestGridOptions) {
    const fonts = await window.laser.listFonts().catch(() => []);
    const font = fonts.find((f) => /^arial$/i.test(f.name)) ?? fonts.find((f) => /arial|segoe ui|calibri/i.test(f.name)) ?? fonts[0];
    const used = [...layers];
    const cellsColor = freeColor(used);
    const labelsColor = freeColor([...used, { color: cellsColor } as Layer]);
    const r = await buildTestGrid(
      o,
      {
        cells: t('test.cellsLayer'),
        labels: t('test.labelsLayer'),
        cell: (sp, pw) => (o.mode === 'scan' ? t('test.scanCellName', { speed: sp, offset: pw.toFixed(2) }) : t('test.cellName', { speed: sp, power: pw })),
        speedAxis: t('test.speedAxis'),
        powerAxis: t('test.powerAxis'),
        offsetAxis: t('test.offsetAxis'),
      },
      { cells: cellsColor, labels: labelsColor },
      async (s, size) => (font ? textToPaths(s, font.file, size, 'left').catch(() => null) : null),
    );
    // Test layers run before everything else that is already on the bed
    hist.commit((d) => ({ items: [...d.items, ...r.items], layers: [...r.layers, ...d.layers] }));
    setSelectedIds(r.items.map((i) => i.id));
    setTestOpen(false);
    g.push(t('test.created', { cols: r.speeds.length, rows: r.powers.length }));
  }
  /** From a scan-offset test cell: remember this offset for this speed (replaces the same speed) */
  function saveScanOffset(speed: number, offset: number) {
    if (!(speed > 0)) return;
    setMachine((m) => ({ ...m, scanOffsets: cleanScanOffsets([...(m.scanOffsets ?? []).filter((r) => r.speed !== speed), { speed, offset }]) }));
    g.push(t('scan.saved', { speed, offset: offset.toFixed(2) }));
  }
  // ---------- Nesting ----------
  // Locked objects never move: they stay where they are as obstacles
  const nestPlan = (o: NestOptions) => buildNestPlan(items, new Set(selItems.filter((i) => !i.locked).map((i) => i.id)), o, { w: machine.bedW, h: machine.bedH });
  function applyNest(plan: NestPlan, r: NestResult) {
    const res = applyNestResult(items, plan, r);
    hist.commit((d) => ({ ...d, items: res.items }));
    setSelectedIds(res.ids);
    setNestOpen(false);
    g.push(res.unplaced ? t('nest.doneSome', { n: res.placed, u: res.unplaced }) : t('nest.done', { n: res.placed }));
    // Shared edges only save time when the overlapping line is cut once
    if (plan.input.sharedEdges && (r.shared ?? 0) > 0) {
      if (!optimize.removeOverlap) setOptimize({ ...optimize, removeOverlap: true });
      g.push(t('nest.sharedDone', { mm: Math.round(r.shared ?? 0) }));
    }
    return res;
  }
  const activeLayer = layers.find((l) => l.id === activeLayerId) ?? layers[0];

  // Drop selection entries whose objects no longer exist (e.g. after undo)
  useEffect(() => {
    const ids = new Set(items.map((i) => i.id));
    if (selectedIds.some((id) => !ids.has(id))) setSelectedIds((s) => s.filter((id) => ids.has(id)));
  }, [items, selectedIds]);

  const jobOpt: JobOptions = { originMode, anchor, currentPos: g.status.wpos, userOrigin, finish, optimize };
  /** What a job runs: everything, or only the selection ("Run selected only") */
  const jobItems = runSelected ? selItems : items;
  // A job is running, paused or finishing: manual control and new jobs are locked
  const running = g.jobActive;

  // ---------- After STOP: go back to where the job started ----------
  // After STOP the head stays where it stopped (a shifted part, a flame or a jam may be the
  // reason for stopping). Going back is a separate, confirmed action.
  const jobStart = useRef<Pt>({ x: 0, y: 0 });
  /** After STOP: where the "Return to start" button would take the head */
  const [returnOffer, setReturnOffer] = useState<Pt | null>(null);
  /** A job cut off by a lost connection: where it got to, so it can be continued after reconnecting */
  const [lostJob, setLostJob] = useState<{ acked: number; total: number } | null>(null);
  /**
   * A work origin (G54) saved in the controller by an earlier "Set origin here", found right after
   * the controller started up. Without homing, machine zero restarts wherever the head stood at
   * power-on, so the saved origin no longer matches and every position comes out shifted.
   */
  const [staleOrigin, setStaleOrigin] = useState<Pt | null>(null);
  const originChecked = useRef(false);
  useEffect(() => {
    if (!g.connected) {
      originChecked.current = false;
      setStaleOrigin(null);
      return;
    }
    // Only the first start-up after connecting: a later one (STOP) keeps the origin set this session
    if (!g.boots || originChecked.current) return;
    originChecked.current = true;
    const id = setTimeout(async () => {
      const w = { ...g.wco.current };
      if (Math.abs(w.x) < 0.01 && Math.abs(w.y) < 0.01) return;
      try {
        const st = await window.laser.readSettings();
        if (st['$22'] !== '1') setStaleOrigin(w);
      } catch {
        /* busy or no answer: say nothing */
      }
    }, 2500);
    return () => clearTimeout(id);
  }, [g.boots, g.connected]);
  const clearOrigin = () => {
    g.send('G10 L2 P1 X0 Y0');
    setStaleOrigin(null);
  };
  useEffect(() => {
    const p = g.progress;
    if (p?.state === 'aborted' && p.reason === 'stopped') setReturnOffer(jobStart.current);
    if (p?.state === 'aborted' && p.reason === 'disconnected' && p.acked > 0) setLostJob({ acked: p.acked, total: p.total });
    if (p?.state === 'running') setLostJob(null);
    if (p?.state === 'done') setJobCount(jobCount + 1);
    // A stopped or failed run ends the repeat
    if (p?.state === 'aborted' || p?.state === 'failed') {
      repeatRef.current.left = 0;
      setRepeatInfo(null);
    }
    if (p?.state === 'done' && repeatRef.current.left > 0) nextRepeat();
    // Variable text: the next piece gets the next serial number / CSV row
    if (p?.state === 'done' && vars.advance && items.some((i) => i.text && hasVars(i.text.text))) {
      const nv = advanceVars(vars);
      setVars(nv);
      g.push(t('vt.advanced', { serial: expandVars('{serial}', nv), row: nv.row + 1 }));
    }
    if (p?.state === 'running') setReturnOffer(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.progress?.state]);
  useEffect(() => {
    if (!g.connected) setReturnOffer(null);
    if (!g.connected) return;
    // After connecting (the board resets when the port opens, so wait for it): read the travel
    // speed from $110/$111, then home if the machine option says so
    let live = true;
    const id = setTimeout(async () => {
      try {
        const st = await window.laser.readSettings();
        if (live) syncTravel(st);
      } catch {
        /* checked again before every job */
      }
      if (!live || !machine.homeOnConnect) return;
      g.push(t('ms.homingNow'));
      g.send('$H');
    }, 2500);
    return () => {
      live = false;
      clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.connected]);
  /**
   * G0 runs at GRBL's maximum rate ($110 for X, $111 for Y). The time estimates use the slower
   * of the two, so they follow the machine whenever its settings are read.
   */
  function syncTravel(st: Record<string, string>) {
    const rate = Math.min(Number(st['$110']), Number(st['$111']));
    if (!Number.isFinite(rate) || rate < 100) return;
    setMachine((m) => {
      if (Math.abs(m.travelSpeed - rate) < 1) return m;
      g.push(t('ms.travelFromGrbl', { v: Math.round(rate) }));
      return { ...m, travelSpeed: Math.round(rate) };
    });
  }
  /** Manual return after STOP: only when the controller has finished stopping and is Idle */
  function returnToStart() {
    const pos = returnOffer;
    if (!pos) return;
    const st = g.status.state.split(':')[0];
    if (g.stopping || st !== 'Idle') return alert(st === 'Alarm' ? t('stop.locked') : t('stop.notIdle', { state: g.status.state }));
    if (!confirm(t('stop.returnConfirm', { x: pos.x.toFixed(1), y: pos.y.toFixed(1) }))) return;
    setReturnOffer(null);
    g.push(t('stop.returning', { x: pos.x.toFixed(1), y: pos.y.toFixed(1) }));
    g.send(['M5 S0', `G90 G0 X${pos.x.toFixed(3)} Y${pos.y.toFixed(3)}`]);
  }

  // ---------- Progress: time-weighted, with elapsed and remaining time ----------
  const [plan, setPlan] = useState<ProgressPlan | null>(null);
  const jobClock = useRef({ start: 0, pausedAt: 0, pausedTotal: 0, end: 0 });
  const [, setTick] = useState(0);
  useEffect(() => {
    const st = g.progress?.state;
    const c = jobClock.current;
    const now = Date.now();
    if (st === 'paused' && !c.pausedAt) c.pausedAt = now;
    if (st !== 'paused' && c.pausedAt) {
      c.pausedTotal += now - c.pausedAt;
      c.pausedAt = 0;
    }
    if ((st === 'done' || st === 'aborted' || st === 'failed') && c.start && !c.end) c.end = now;
  }, [g.progress?.state]);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [running]);
  const c = jobClock.current;
  const elapsedS = c.start ? ((c.end || c.pausedAt || Date.now()) - c.start - c.pausedTotal) / 1000 : 0;
  /** The queued line the head was on at the last status report (see executedTime) */
  const execLine = useRef(0);
  const timing = (() => {
    if (!plan || !g.progress) return null;
    if (g.progress.state === 'done') return jobTiming(plan, plan.cum.length - 1, elapsedS);
    const ex = executedTime(plan, g.progress.acked, g.connected ? g.status.wpos : null, execLine.current);
    execLine.current = ex.line;
    return jobTiming(plan, g.progress.acked, elapsedS, ex.done);
  })();

  const job = useMemo(() => {
    if (!showPreview || jobItems.length === 0) return null;
    try {
      return generateJob(jobItems, layers, machine, jobOpt);
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPreview, items, layers, machine, originMode, anchor, userOrigin, finish, runSelected, runSelected ? selectedIds : null, originMode === 'current' ? g.status.wpos : null]);

  // ---------- Import ----------
  async function importFiles(given?: { name: string; data: Uint8Array }[], alerts = false) {
    const files = given ?? (await window.laser.openFiles());
    for (const f of files) {
      const ext = f.name.split('.').pop()!.toLowerCase();
      setBusy(t('import.busy', { name: f.name }));
      try {
        const add = (it: Omit<Item, 'id' | 'x' | 'y' | 'copies'>) => {
          const id = uid();
          setItems((a) => {
            // Place new objects to the right of existing ones while they still fit on the bed
            const right = a.reduce((m, i) => Math.max(m, itemBounds(i).maxX), 0);
            const x = a.length && right + 5 + it.w <= machine.bedW ? right + 5 : 10;
            return [...a, { ...it, id, x, y: 10, copies: COPIES_1 }];
          });
          setSelectedId(id);
        };
        if (ext === 'svg') {
          addSvg(f.name, importSvg(new TextDecoder().decode(f.data)));
        } else if (ext === 'dxf') {
          const d = importDxf(new TextDecoder().decode(f.data));
          addSvg(f.name, d, 'DXF');
          const sk = Object.entries(d.skipped).map(([k, n]) => `${k} ×${n}`);
          if (sk.length) g.push(t('import.dxfSkipped', { name: f.name, list: sk.join(', ') }));
          if (d.unit !== 1) g.push(t('import.dxfUnits', { name: f.name, k: d.unit }));
        } else if (ext === 'pdf' || ext === 'ai' || ext === 'eps') {
          // EPS is converted to PDF by Ghostscript (vectors preserved), then read like a PDF
          const pdf = ext === 'eps' ? await window.laser.epsToPdf(f.data) : f.data;
          const pages = await importPdf(pdf);
          pages.forEach((pg, i) => {
            const base = pages.length > 1 ? t('import.page', { name: f.name, n: i + 1 }) : f.name;
            const v = pg.vector;
            if (v.skippedWhite) g.push(t('import.pdfWhite', { name: base, n: v.skippedWhite }));
            if (v.paths.length) add({ name: base, kind: 'vector', paths: v.paths, srcW: v.w, srcH: v.h, w: v.w, h: v.h, layerId: 'cut' });
            if (pg.raster) {
              const r = pg.raster;
              add({ name: t('import.imageCopy', { name: base }), kind: 'bitmap', bitmap: r.bitmap, srcW: r.w, srcH: r.h, w: r.w, h: r.h, layerId: 'image' });
              if (v.paths.length) g.push(t('import.pdfTextNote', { name: base }));
            }
          });
        } else {
          const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
          const r = await importRaster(f.data, mime);
          if (r.trimmed) g.push(t('import.trimmed', { name: f.name }));
          add({ name: f.name, kind: 'bitmap', bitmap: r.bitmap, srcW: r.w, srcH: r.h, w: r.w, h: r.h, layerId: 'image' });
        }
        g.push(t('import.done', { name: f.name }));
      } catch (e) {
        g.push(t('import.errorLog', { name: f.name, msg: errorText(e) }));
        if (!given || alerts) alert(t('import.errorAlert', { name: f.name, msg: errorText(e) }));
      }
    }
    setBusy('');
  }

  /**
   * One object per SVG color, each on the layer with that color. Missing layers are created
   * with the original color (stroke → line mode, fill-only → fill mode), so a design that uses
   * red for cuts and black for engraving lands on two layers ready to set up. One undo step.
   */
  function addSvg(fileName: string, svg: ReturnType<typeof importSvg>, kind = 'SVG') {
    const ids: string[] = [];
    let groupsFound = 0;
    hist.commit((d) => {
      const right = d.items.reduce((m, i) => Math.max(m, itemBounds(i).maxX), 0);
      const x0 = d.items.length && right + 5 + svg.w <= machine.bedW ? right + 5 : 10;
      const newLayers: Layer[] = [];
      const layerFor = (color: string, mode: 'line' | 'fill') => {
        const all = [...d.layers, ...newLayers];
        const hit = all.find((l) => l.color.toLowerCase() === color && l.mode !== 'image');
        if (hit) return hit.id;
        const l: Layer = {
          ...baseLayer,
          id: uid(),
          name: t('layer.svgColor', { kind, color }),
          color,
          mode,
          // Low, safe defaults: the user sets real values (or loads a preset) before running
          speed: mode === 'fill' ? 6000 : 1000,
          power: 20,
          air: mode === 'line',
        };
        newLayers.push(withColorDefault(l, true));
        return l.id;
      };
      const byColor: Item[] = svg.groups.map((gr) => {
        const id = uid();
        return {
          id,
          name: svg.groups.length > 1 ? `${fileName} · ${gr.color}` : fileName,
          kind: 'vector' as const,
          paths: gr.paths,
          srcW: gr.w,
          srcH: gr.h,
          w: gr.w,
          h: gr.h,
          x: x0 + gr.x,
          y: 10 + gr.y,
          layerId: layerFor(gr.color, gr.mode),
          copies: COPIES_1,
        };
      });
      // Each outline with the engraving inside it becomes a group (one object per layer in it)
      const grouped = groupByOutline(byColor);
      groupsFound = grouped.groups;
      const newItems = grouped.items;
      ids.push(...newItems.map((i) => i.id));
      // Engraving runs before cutting (a part cut free may shift): new fill layers go in front of
      // the first cut/score layer, new cut/score layers at the end
      const fills = newLayers.filter((l) => l.mode === 'fill');
      const lines = newLayers.filter((l) => l.mode !== 'fill');
      const firstLine = d.layers.findIndex((l) => l.mode === 'line');
      const at = firstLine < 0 ? d.layers.length : firstLine;
      const layers = [...d.layers.slice(0, at), ...fills, ...d.layers.slice(at), ...lines];
      return { items: [...d.items, ...newItems], layers };
    });
    setSelectedIds(ids);
    if (groupsFound) g.push(t('imp.grouped', { n: groupsFound }));
  }

  // ---------- Editing ----------
  function addItem(it: Omit<Item, 'id' | 'x' | 'y' | 'copies'>, at?: { x: number; y: number }) {
    const id = uid();
    setItems((a) => [...a, { ...it, id, x: at?.x ?? 10, y: at?.y ?? 10, copies: COPIES_1 }]);
    setSelectedId(id);
    return id;
  }

  function createDrawn(it: NewItem) {
    const id = uid();
    setItems((a) => [...a, { ...it, id, copies: COPIES_1 }]);
    setSelectedId(id);
  }

  function applyTransform(angle: number, fx = false, fy = false) {
    if (!editSet.size) return;
    if (fx || fy) setItems((a) => flipItems(a, editSet, fx, fy));
    else {
      const b = selBounds(selItems.filter((i) => editSet.has(i.id)));
      setItems((a) => rotateItems(a, editSet, angle, { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }));
    }
  }

  /** Palette click: move the selection to that color's layer (creating the layer if needed). */
  function pickColor(color: string) {
    let layer = layers.find((l) => l.color.toLowerCase() === color);
    if (!layer) {
      layer = withColorDefault({ ...baseLayer, id: uid(), name: t('layer.new', { n: layers.length + 1 }), color, mode: 'line', speed: 1000, power: 20, air: true }, false);
      const nl = layer;
      setLayers((a) => [...a, nl]);
    }
    const target = layer;
    if (!selItems.length) {
      setActiveLayerId(target.id);
      return;
    }
    const bad = selItems.filter((i) => (i.kind === 'bitmap') !== (target.mode === 'image'));
    if (bad.length) g.push(t(target.mode === 'image' ? 'palette.skipVector' : 'palette.skipImage', { name: target.name, n: bad.length }));
    setItems((a) => a.map((i) => (selSet.has(i.id) && (i.kind === 'bitmap') === (target.mode === 'image') ? { ...i, layerId: target.id } : i)));
    setActiveLayerId(target.id);
  }

  const propActions: PropertyActions = {
    moveTo: (dx, dy) => setItems((a) => moveItems(a, editSet, dx, dy)),
    resize: (sx, sy, fix) => setItems((a) => scaleItems(a, editSet, fix, sx, sy)),
    rotate: (deg) => applyTransform(deg),
    flip: (h, v) => applyTransform(0, h, v),
    align: (m, toBed) => setItems((a) => alignItems(a, editSet, m, toBed ? { minX: 0, minY: 0, maxX: machine.bedW, maxY: machine.bedH } : undefined)),
    distribute: (axis) => setItems((a) => distributeItems(a, editSet, axis)),
    boolean: (op) => booleanSelected(op),
    group: () => groupSelected(),
    ungroup: () => ungroupSelected(),
    nest: () => (selItems.length ? setNestOpen(true) : g.push(t('nest.selectFirst'))),
    offset: () => (selVectors().length ? setToolDlg('offset') : g.push(t('ofs.selectFirst'))),
    gridArray: () => selItems.length && setToolDlg('grid'),
    circularArray: () => selItems.length && setToolDlg('circ'),
    closePaths: () => (selVectors().length ? setToolDlg('close') : g.push(t('ofs.selectFirst'))),
    removeDuplicates: () => removeDuplicatesSelected(),
    toggleLock: () => toggleLock(),
  };

  // ---------- Phase 3 design tools ----------
  const selVectors = () => selItems.filter((i) => i.kind === 'vector' && i.paths?.length);

  /** Offset: new objects at a distance around the selected shapes, on the same layer */
  function offsetSelected(s: OffsetSpec) {
    const made: Item[] = [];
    for (const it of selVectors()) {
      const paths = offsetPaths(worldPaths(it), s.dist, s.join, s.dir);
      if (paths.length) made.push(itemWithPaths({ ...it, id: uid(), name: t('ofs.name', { name: it.name }), override: undefined, locked: undefined }, paths));
    }
    setToolDlg(null);
    if (!made.length) return alert(t('ofs.empty'));
    const gone = s.deleteOriginal ? new Set(selVectors().filter((i) => !i.locked).map((i) => i.id)) : new Set<string>();
    setItems((a) => [...a.filter((i) => !gone.has(i.id)), ...made]);
    setSelectedIds(made.map((i) => i.id));
  }

  function gridArraySelected(s: GridSpec) {
    const b = selBounds(selItems);
    const made = gridArray(selItems, { w: b.maxX - b.minX, h: b.maxY - b.minY }, s.cols, s.rows, s.gapX, s.gapY).map((i) => ({ ...i, locked: undefined }));
    setToolDlg(null);
    if (!made.length) return;
    setItems((a) => [...a, ...made]);
    setSelectedIds([...selectedIds, ...made.map((i) => i.id)]);
    g.push(t('arr.done', { n: made.length }));
  }

  function circularArraySelected(s: CircularSpec) {
    const made = circularArray(selItems, s.count, s.sweep, { x: s.cx, y: s.cy }, s.rotate, (its, angle, c) =>
      rotateItems(its, new Set(its.map((i) => i.id)), angle, c),
    ).map((i) => ({ ...i, locked: undefined }));
    setToolDlg(null);
    if (!made.length) return;
    setItems((a) => [...a, ...made]);
    setSelectedIds([...selectedIds, ...made.map((i) => i.id)]);
    g.push(t('arr.done', { n: made.length }));
  }

  function closePathsSelected(tol: number) {
    let joined = 0;
    let closed = 0;
    const upd = new Map<string, Item>();
    for (const it of selVectors()) {
      const r = closePaths(worldPaths(it), tol);
      if (!r.joined && !r.closed) continue;
      joined += r.joined;
      closed += r.closed;
      upd.set(it.id, itemWithPaths(it, r.paths));
    }
    setToolDlg(null);
    if (upd.size) setItems((a) => a.map((i) => upd.get(i.id) ?? i));
    g.push(t('cp.done', { joined, closed }));
  }

  function removeDuplicatesSelected() {
    // Within the selection, or across every object when nothing is selected
    const scope = selItems.length ? selItems : items;
    const r = removeDuplicates(scope);
    if (!r.removedPaths) return g.push(t('dup.none'));
    const byId = new Map(r.items.map((i) => [i.id, i]));
    const inScope = new Set(scope.map((i) => i.id));
    setItems((a) => a.flatMap((i) => (inScope.has(i.id) ? (byId.has(i.id) ? [byId.get(i.id)!] : []) : [i])));
    g.push(t('dup.done', { n: r.removedPaths, m: r.removedItems.length }));
  }

  function toggleLock() {
    if (!selItems.length) return;
    const lock = !selItems.every((i) => i.locked);
    setItems((a) => a.map((i) => (selSet.has(i.id) ? { ...i, locked: lock || undefined } : i)));
    g.push(t(lock ? 'lock.locked' : 'lock.unlocked', { n: selItems.length }));
  }

  /** Palette T1/T2: tool layers that are drawn but never run */
  function pickToolLayer(id: string) {
    const spec = TOOL_LAYERS.find((x) => x.id === id)!;
    let layer = layers.find((l) => l.id === id);
    if (!layer) {
      layer = { ...baseLayer, id, name: t('layer.tool', { id }), color: spec.color, mode: 'line', speed: 1000, power: 0, enabled: false, toolLayer: true };
      const nl = layer;
      setLayers((a) => [...a, nl]);
    }
    if (selItems.length) {
      const vec = selItems.filter((i) => i.kind === 'vector');
      setItems((a) => a.map((i) => (selSet.has(i.id) && i.kind === 'vector' ? { ...i, layerId: id } : i)));
      if (vec.length < selItems.length) g.push(t('palette.skipImage', { name: layer.name, n: selItems.length - vec.length }));
    }
    setActiveLayerId(id);
  }

  /**
   * Ungroup: every selected vector object is split into its separate shapes (an outline keeps
   * the holes inside it), each its own object on the same layer, at the same place.
   */
  function ungroupSelected() {
    // Objects in a group: dissolve the group (the objects stay as they are)
    if (dissolveGroups(items, selSet)) {
      setItems((a) => dissolveGroups(a, selSet) ?? a);
      setOpenGroup(null);
      return g.push(t('group.dissolved'));
    }
    const split = new Map<string, Item[]>();
    for (const it of selItems) {
      const parts = ungroupItem(it);
      if (parts.length) split.set(it.id, parts);
    }
    if (!split.size) return g.push(t('group.nothingToUngroup'));
    const n = [...split.values()].reduce((s, p) => s + p.length, 0);
    if (n > 3000 && !confirm(t('group.manyParts', { n }))) return;
    setItems((a) => a.flatMap((i) => split.get(i.id) ?? [i]));
    setSelectedIds([...selItems.filter((i) => !split.has(i.id)).map((i) => i.id), ...[...split.values()].flat().map((i) => i.id)]);
    g.push(t('group.ungrouped', { n }));
  }

  /** Group the selected objects: they are selected and moved together, each keeps its layer. */
  function groupSelected() {
    if (!makeGroup(items, selSet)) return;
    setItems((a) => makeGroup(a, selSet) ?? a);
    setOpenGroup(null);
  }

  /**
   * Combine the selected vector objects into one shape per layer (each layer keeps its own
   * settings), e.g. window-select one bookmark → its engraving and its outline become two
   * objects instead of hundreds of small ones.
   */
  function combineSelected() {
    const vec = items.filter((i) => selSet.has(i.id) && i.kind === 'vector');
    const byLayer = new Map<string, Item[]>();
    for (const i of vec) byLayer.set(i.layerId, [...(byLayer.get(i.layerId) ?? []), i]);
    const groups = new Map<string, Item>(); // first member id → group
    const gone = new Set<string>();
    for (const list of byLayer.values()) {
      if (list.length < 2) continue;
      const grp = groupItems(list, t('group.name', { n: list.length }));
      if (!grp) continue;
      groups.set(list[0].id, grp);
      list.forEach((i) => gone.add(i.id));
    }
    if (!groups.size) return;
    setItems((a) => a.flatMap((i) => (groups.has(i.id) ? [groups.get(i.id)!] : gone.has(i.id) ? [] : [i])));
    setSelectedIds([...selItems.filter((i) => !gone.has(i.id)).map((i) => i.id), ...[...groups.values()].map((g2) => g2.id)]);
  }

  /**
   * Weld / subtract / intersect the selected vector objects into one new object on the
   * first object's layer. "First" is the first one clicked (or the oldest when box-selected);
   * subtract removes all the others from it.
   */
  function booleanSelected(op: BoolOp) {
    const vec = selectedIds.map((id) => items.find((i) => i.id === id)).filter((i): i is Item => !!i && i.kind === 'vector');
    if (vec.length < 2) return;
    const r = booleanPaths(op, vec.map(worldPaths));
    if (!r.paths.length) return alert(t('bool.empty'));
    // Open lines have no area and would be lost with the originals: ask first
    if (r.openIgnored && !confirm(t('bool.openConfirm', { n: r.openIgnored }))) return;
    const base = vec[0];
    const res = itemWithPaths({ ...base, id: uid(), name: t(`bool.name.${op}` as Key, { name: base.name }), override: undefined }, r.paths);
    const gone = new Set(vec.map((i) => i.id));
    setItems((a) => {
      // The result takes the place of the first object in the drawing order
      const at = a.findIndex((i) => i.id === base.id);
      const out = a.filter((i) => !gone.has(i.id));
      out.splice(Math.min(at, out.length), 0, res);
      return out;
    });
    setSelectedIds([res.id]);
  }

  /** Double-click / "Edit": text opens the text dialog, other vectors switch to node editing. */
  function editItem(it: Item) {
    if (it.text) setTextEdit(it);
    else if (it.kind === 'vector') {
      setSelectedIds([it.id]);
      setTool('node');
    }
  }

  function deleteSelected() {
    if (!selItems.length) return;
    const locked = selItems.length - editSet.size;
    if (locked) g.push(t('lock.notDeleted', { n: locked }));
    if (!editSet.size) return;
    setItems((a) => a.filter((i) => !editSet.has(i.id)));
    setSelectedIds(selectedIds.filter((id) => !editSet.has(id)));
  }

  function copySelected() {
    clipboard.current = selItems;
  }

  function paste() {
    if (!clipboard.current.length) return;
    const c = cloneItems(clipboard.current, 5, -5);
    clipboard.current = c;
    setItems((a) => [...a, ...c]);
    setSelectedIds(c.map((i) => i.id));
  }

  function duplicateSelected() {
    if (!selItems.length) return;
    const b = selBounds(selItems);
    const c = cloneItems(selItems, b.maxX - b.minX + 5, 0);
    setItems((a) => [...a, ...c]);
    setSelectedIds(c.map((i) => i.id));
  }

  function traceSelected(opt: TraceOptions) {
    if (!selected?.bitmap) return;
    const paths = traceBitmap(selected.bitmap, selected.w, selected.h, opt);
    if (!paths.length) return alert(t('trace.none'));
    addItem(
      { name: t('trace.name', { name: selected.name }), kind: 'vector', paths, srcW: selected.w, srcH: selected.h, w: selected.w, h: selected.h, layerId: 'cut' },
      selected,
    );
    g.push(t('trace.done', { n: paths.length, name: selected.name }));
  }

  /** The words a text object shows: its template with {serial}, {date}, {csv:…} filled in */
  const shownText = (template: string, v: VarState = vars) => {
    if (!hasVars(template)) return template;
    const s = expandVars(template, v, new Date(), getLang());
    return s.trim() ? s : template;
  };
  const renderText = (spec: { text: string; font: string; size: number; align: TextAlign; weld?: boolean }, v: VarState = vars) =>
    textToPaths(shownText(spec.text, v), spec.font, spec.size, spec.align, 1.2, { weld: spec.weld });

  async function addText(spec: { text: string; font: string; size: number; align: TextAlign; layerId: string; weld?: boolean }, at?: Pt) {
    const r = await renderText(spec);
    const name = t('text.itemName', { text: spec.text.split('\n')[0].slice(0, 20) });
    const text = { text: spec.text, font: spec.font, size: spec.size, align: spec.align, weld: spec.weld };
    addItem({ name, kind: 'vector', text, paths: r.paths, srcW: r.w, srcH: r.h, w: r.w, h: r.h, layerId: spec.layerId }, at);
  }

  /**
   * Regenerate a text object from new settings. Any stretching the user applied is kept
   * (same scale factors), and the object stays anchored by its alignment: left text keeps
   * its left edge, right text its right edge, centered text its center.
   */
  async function updateText(it: Item, spec: { text: string; font: string; size: number; align: TextAlign; layerId: string; weld?: boolean }) {
    patchItem(it.id, await textPatch(it, spec));
  }

  /** New geometry for a text object (keeps the user's stretching and the alignment anchor) */
  async function textPatch(it: Item, spec: { text: string; font: string; size: number; align: TextAlign; layerId: string; weld?: boolean }, v: VarState = vars): Promise<Partial<Item>> {
    const r = await renderText(spec, v);
    const sx = it.srcW > 0 ? it.w / it.srcW : 1;
    const sy = it.srcH > 0 ? it.h / it.srcH : 1;
    const w = r.w * sx;
    const h = r.h * sy;
    const x = spec.align === 'left' ? it.x : spec.align === 'right' ? it.x + it.w - w : it.x + (it.w - w) / 2;
    const y = it.y + (it.h - h) / 2;
    const nameOf = (s: string) => t('text.itemName', { text: s.split('\n')[0].slice(0, 20) });
    // Names the user typed are kept; generated ones follow the new text
    const autoName = !it.text || it.name === nameOf(it.text.text);
    const text = { text: spec.text, font: spec.font, size: spec.size, align: spec.align, weld: spec.weld };
    return { text, paths: r.paths, srcW: r.w, srcH: r.h, w, h, x, y, layerId: spec.layerId, ...(autoName ? { name: nameOf(spec.text) } : {}) };
  }

  /** Redraw every text object with variables (after the serial number or CSV row changed) */
  async function refreshVarTexts(v: VarState) {
    const its = hist.state.items.filter((i) => i.text && hasVars(i.text.text));
    if (!its.length) return;
    const patches = new Map<string, Partial<Item>>();
    for (const it of its) {
      try {
        patches.set(it.id, await textPatch(it, { ...it.text!, layerId: it.layerId }, v));
      } catch {
        /* a value the font cannot draw: keep the old look */
      }
    }
    liveItems((a) => a.map((i) => (patches.has(i.id) ? { ...i, ...patches.get(i.id) } : i)));
  }
  const varsKey = `${vars.serial}|${vars.digits}|${vars.row}|${vars.csv?.name ?? ''}|${vars.csv?.rows.length ?? 0}`;
  useEffect(() => {
    refreshVarTexts(vars);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [varsKey]);

  // ---------- Phase 9: laser tools ----------
  function createIntervalTest(o: IntervalTestOptions) {
    const cellsColor = freeColor(layers);
    const labelsColor = freeColor([...layers, { color: cellsColor } as Layer]);
    const r = buildIntervalTest(o, { cells: t('it.cellsLayer'), labels: t('it.labelsLayer'), cell: (iv) => t('it.cellName', { iv }) }, { cells: cellsColor, labels: labelsColor });
    hist.commit((d) => ({ items: [...d.items, ...r.items], layers: [...r.layers, ...d.layers] }));
    setSelectedIds(r.items.map((i) => i.id));
    setLaserDlg(null);
  }
  // ---------- Print & Cut: align the design to a printed sheet ----------
  const [align, setAlign] = useState<{ rec: (Pt | null)[]; current: number; done?: boolean; busy?: boolean } | null>(null);
  /** Objects chosen by hand as marks (designs without registration crosses) */
  const [alignIds, setAlignIds] = useState<string[] | null>(null);
  const [lastMarks, setLastMarks] = useStored<LastMarks | null>('alignLast', null);
  const alignOpen = !!align;
  const found = useMemo(() => {
    if (!alignOpen) return { marks: [] };
    return alignIds ? { marks: marksFromObjects(items.filter((i) => alignIds.includes(i.id))) } : findMarks(items, layers);
  }, [alignOpen, alignIds, items, layers]);
  const NO_ALIGN = { rec: [null, null, null], current: 0 };
  function openAlign() {
    setAlign(NO_ALIGN);
    setAlignIds(null);
    setTopTab('align');
    setBottomTab('move');
  }
  function closeAlign() {
    setAlign(null);
    setTopTab('layers');
    if (beamOn) beam(false);
  }
  // Another sheet, another machine zero or a lost connection: what was recorded is no longer true
  const markKey = found.marks.map((m) => `${m.at.x.toFixed(2)},${m.at.y.toFixed(2)}`).join('|');
  useEffect(() => {
    setAlign((a) => (a && !a.done ? NO_ALIGN : a));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markKey, g.connected, g.boots, g.wco.current.x, g.wco.current.y]);
  const alignRec = align ? align.rec.slice(0, found.marks.length) : [];
  const alignFull = !!align && !align.done && found.marks.length >= 2 && alignRec.every(Boolean);
  /** The design bent onto the print, and where the laser would move then */
  const aligned = useMemo(() => {
    if (!alignFull) return null;
    const design = found.marks.map((m) => m.at);
    const laser = alignRec as Pt[];
    const m = fitMarks(design, laser);
    if (!m) return null;
    const info = fitInfo(m, design, laser);
    const its = transformDesign(items, m);
    // The marks themselves are not cut
    const off = !alignIds && 'layerId' in found && found.layerId && onlyCrosses(items, found.layerId) ? found.layerId : null;
    const lays = off ? layers.map((l) => (l.id === off ? { ...l, enabled: false } : l)) : layers;
    const run = activeItems(its, lays);
    let area: Bounds | null = null;
    if (run.length && !info.bad) {
      try {
        area = generateJob(its, lays, machine, { originMode: 'absolute', anchor: 'bl', currentPos: { x: 0, y: 0 }, finish: 'zero', optimize }).motion;
      } catch {
        area = itemsBounds(run);
      }
    }
    return { info, items: its, layers: lays, area, outside: !!area && !insideBed(area, machine) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alignFull, align?.rec, found, items, layers, machine]);
  const headRef = useRef({ pos: g.status.wpos, connected: g.connected });
  headRef.current = { pos: g.status.wpos, connected: g.connected };
  const [beamOn, setBeamOn] = useState(false);
  useEffect(() => window.laser?.onFire?.(({ on }) => setBeamOn(on)), []);
  const beam = (on: boolean) =>
    window.laser.fire(on, Math.round((machine.sMax * (machine.firePower ?? 3)) / 100), clampFireMax(machine.fireMaxS ?? 60)).catch((e: Error) => g.push(`⚠ ${errorText(e)}`));
  const unreachable = (rec: (Pt | null)[]) =>
    marksOutOfReach(
      found.marks.map((m) => m.at),
      rec,
      lastMarks,
      machine.bedW,
      machine.bedH,
    );
  const alignOut = align && !align.done ? unreachable(alignRec) : { out: [], shift: null };
  /** Move to where mark `i` should be and switch the positioning beam on there */
  async function goMark(i: number, rec = alignRec) {
    if (!canMove) return;
    setAlign((a) => a && { ...a, current: i });
    // Out of reach: the panel says how far to move the board, and the head stays where it is
    if (unreachable(rec).out.includes(i)) return void beam(false);
    const to = guessMark(i, found.marks.map((m) => m.at), rec, lastMarks, { w: machine.bedW, h: machine.bedH });
    // A guess can fall just outside the bed: go to the edge, the user steps from there
    const x = Math.min(machine.bedW, Math.max(0, to.x));
    const y = Math.min(machine.bedH, Math.max(0, to.y));
    await g.send(['M5 S0', `G90 G0 X${x.toFixed(3)} Y${y.toFixed(3)}`]);
    // A rapid move (G0) switches the beam off in laser mode: Fire comes after it
    await beam(true);
  }
  async function recordMark() {
    if (!align || align.busy || !canMove) return;
    const i = align.current;
    setAlign({ ...align, busy: true });
    let at: Pt | null = null;
    try {
      // The last step may still be moving: read the position once the head has stopped
      const st = await window.laser.waitIdle();
      await new Promise((r) => setTimeout(r, 80));
      if (st.startsWith('Idle') && headRef.current.connected) at = { ...headRef.current.pos };
    } catch (e) {
      g.push(`⚠ ${errorText(e)}`);
    }
    if (!at) return setAlign((a) => a && { ...a, busy: false });
    const rec = align.rec.map((q, k) => (k === i ? at : q));
    const next = found.marks.findIndex((_, k) => !rec[k]);
    setAlign((a) => a && { ...a, rec, current: next < 0 ? i : next, busy: false });
    if (next >= 0) return goMark(next, rec.slice(0, found.marks.length));
    beam(false);
    setLastMarks({ design: found.marks.map((m) => m.at), laser: rec.slice(0, found.marks.length) as Pt[] });
  }
  function applyAlign() {
    if (!aligned?.area || aligned.info.bad || aligned.outside) return;
    const { items: its, layers: lays, info } = aligned;
    setAlign({ ...NO_ALIGN, done: true });
    hist.commit(() => ({ items: its, layers: lays }));
    // The design now lies where the print is: any other start position would move it away again
    setOriginMode('absolute');
    g.push(t('pc.applied', { a: info.angle.toFixed(2), x: ((info.scaleX - 1) * 100).toFixed(2), y: ((info.scaleY - 1) * 100).toFixed(2), k: info.skew.toFixed(2) }));
  }
  // ---------- Updates: checked on start (if allowed) and from Help; downloaded and installed on request ----------
  const [upd, setUpd] = useState<UpdateState | null>(null);
  const [updOpen, setUpdOpen] = useState(false);
  const [updAuto, setUpdAuto] = useStored('updAuto', true);
  const [updSkip, setUpdSkip] = useStored('updSkip', '');
  const snapshotRun = useRef(false);
  useEffect(() => {
    if (!window.laser?.onUpdate) return;
    window.laser.updateState().then(setUpd, () => {});
    const off = window.laser.onUpdate(setUpd);
    const id = setTimeout(() => {
      if (updAuto && !snapshotRun.current) window.laser.checkUpdate().catch(() => {});
    }, 8000);
    return () => {
      off();
      clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function checkUpdate() {
    setUpdOpen(true);
    window.laser.checkUpdate().catch(() => {});
  }
  async function installUpdate() {
    if (dirty && !confirm(t('up.unsaved'))) return;
    try {
      await window.laser.installUpdate();
    } catch (e) {
      alert(errorText(e).includes('JOB_RUNNING') ? t('up.busy') : errorText(e));
    }
  }
  /** The user guide on the website, in the current language */
  const openGuide = () => window.laser.openUrl(`${SITE}/${lang === 'vi' ? 'vi/' : ''}guide/`);
  const openKofi = () => window.laser.openUrl(KOFI);
  /** Toolbar badge: a new version (not skipped), being downloaded, or ready to install */
  const updBadge = !!upd && (upd.status === 'downloading' || upd.status === 'ready' || (upd.status === 'available' && upd.version !== updSkip));
  /** Every menu command that has a stable text key, for custom shortcuts */
  const menuCommands = () => {
    const out = new Map<string, { key: string; label: string; item: MenuItem }>();
    const walk = (list: MenuItem[]) =>
      list.forEach((m) => {
        if (m.sub) walk(m.sub);
        if (!m.label || !m.action) return;
        const key = keyForLabel(m.label);
        if (key && !out.has(key)) out.set(key, { key, label: m.label, item: m });
      });
    menus.forEach((m) => walk(m.items()));
    return [...out.values()];
  };

  // ---------- Phase 8: images and export ----------
  function saveColorDefault(l: Layer) {
    const key = l.color.toLowerCase();
    setColorDefaults({ ...colorDefaults, [key]: presetFromLayer(l, { machine: '', laser: '' }) });
    g.push(t('cd.saved', { color: key }));
  }
  /** Mask the selected image with the selected shape(s): only the inside is engraved */
  function maskSelected() {
    const img = selItems.find((i) => i.kind === 'bitmap');
    const shapes = selItems.filter((i) => i.kind === 'vector' && i.paths);
    if (!img || !shapes.length) return alert(t('mask.need'));
    const m = maskFromShapes(img, shapes.flatMap(worldPaths));
    if (!m) return alert(t('mask.noClosed'));
    setItems((a) => a.map((i) => (i.id === img.id ? { ...i, mask: { id: uid(), paths: m } } : i)));
    setSelectedIds([img.id]);
    g.push(t('mask.done'));
  }
  function unmaskSelected() {
    const ids = new Set(selItems.filter((i) => i.mask).map((i) => i.id));
    if (!ids.size) return;
    setItems((a) => a.map((i) => (ids.has(i.id) ? { ...i, mask: undefined } : i)));
  }
  async function exportVector(kind: 'svg' | 'dxf') {
    const its = runSelected && selItems.length ? selItems : items;
    if (!its.length) return;
    const base = (projectName ?? 'design').replace(/\.[^.]+$/, '');
    if (kind === 'svg') return window.laser.saveText(`${base}.svg`, exportSvg(its, layers, machine.bedW, machine.bedH), 'svg');
    const r = exportDxf(its, layers);
    if (r.images) g.push(t('exp.dxfImages', { n: r.images }));
    return window.laser.saveText(`${base}.dxf`, r.text, 'dxf');
  }
  /** The selected image as it will be engraved (after adjustments and dithering), as a PNG */
  async function saveProcessedImage() {
    const it = selItems.find((i) => i.kind === 'bitmap');
    const layer = it && layers.find((l) => l.id === it.layerId);
    if (!it || !layer) return alert(t('img.selectImage'));
    const r = rasterize(it, layer);
    const c = document.createElement('canvas');
    c.width = r.cols;
    c.height = r.rows;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(r.cols, r.rows);
    for (let j = 0, i = 0; j < r.data.length; j++, i += 4) {
      const v = Math.round(255 * (1 - r.data[j]));
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'));
    if (!blob) return;
    await window.laser.saveBinary(`${it.name.replace(/\.[^.]+$/, '')}-${layer.dither}.png`, new Uint8Array(await blob.arrayBuffer()), 'png');
  }

  // ---------- Phase 7 design tools ----------
  function filletSelected(r: number) {
    const targets = selItems.filter((i) => i.kind === 'vector' && i.paths && !i.locked);
    if (!targets.length) return g.push(t('fil.none'));
    const ids = new Set(targets.map((i) => i.id));
    setItems((a) => a.map((i) => (ids.has(i.id) ? itemWithPaths(i, filletPaths(worldPaths(i), r)) : i)));
  }
  function breakApartSelected() {
    const split = new Map<string, Item[]>();
    for (const it of selItems) {
      if (it.locked) continue;
      const parts = breakApart(it);
      if (parts.length) split.set(it.id, parts);
    }
    if (!split.size) return g.push(t('brk.nothing'));
    const n = [...split.values()].reduce((s, p) => s + p.length, 0);
    if (n > 3000 && !confirm(t('group.manyParts', { n }))) return;
    setItems((a) => a.flatMap((i) => split.get(i.id) ?? [i]));
    setSelectedIds([...selItems.filter((i) => !split.has(i.id)).map((i) => i.id), ...[...split.values()].flat().map((i) => i.id)]);
    g.push(t('brk.done', { n }));
  }
  const visibleItems = () => items.filter((i) => !layers.find((l) => l.id === i.layerId)?.hidden);
  function selectFound(ids: string[]) {
    setSelectedIds(ids);
    g.push(t('sel.found', { n: ids.length }));
  }
  /** Paste the copied objects exactly where they were */
  function pasteInPlace() {
    if (!clipboard.current.length) return;
    const c = cloneItems(clipboard.current, 0, 0);
    setItems((a) => [...a, ...c]);
    setSelectedIds(c.map((i) => i.id));
  }
  /** Move the selection so its anchor point lands on the same anchor of the bed (or on the laser head) */
  function moveSelectionTo(a: Anchor | 'laser') {
    const movable = selItems.filter((i) => !i.locked);
    if (!movable.length) return;
    const b = selBounds(movable);
    let dx: number;
    let dy: number;
    if (a === 'laser') {
      dx = g.status.wpos.x - (b.minX + b.maxX) / 2;
      dy = g.status.wpos.y - (b.minY + b.maxY) / 2;
    } else {
      const fx = a.includes('l') ? 0 : a.includes('r') ? 1 : 0.5;
      const fy = a.startsWith('t') ? 1 : a.startsWith('b') ? 0 : 0.5;
      dx = fx * machine.bedW - (b.minX + fx * (b.maxX - b.minX));
      dy = fy * machine.bedH - (b.minY + fy * (b.maxY - b.minY));
    }
    setItems((all) => moveItems(all, new Set(movable.map((i) => i.id)), dx, dy));
  }
  function addQr(s: QrSpec) {
    try {
      const paths = qrPaths(shownText(s.text), s.size, s.level, s.invert);
      const name = t('qr.itemName', { text: s.text.slice(0, 24) });
      addItem({ name, kind: 'vector', paths, srcW: s.size, srcH: s.size, w: s.size, h: s.size, layerId: s.layerId });
      setDesignDlg(null);
    } catch (e) {
      alert(t('qr.failed', { msg: errorText(e) }));
    }
  }
  function openTextPath() {
    const text = selItems.find((i) => i.text);
    const path = selItems.find((i) => i !== text && i.kind === 'vector' && i.paths?.length);
    if (selItems.length !== 2 || !text || !path) return alert(t('tp.needTwo'));
    setTextPath({ text, path, applied: false });
  }
  async function applyTextPath(o: TextOnPathOptions) {
    const tp = textPath;
    if (!tp?.text.text) return;
    const src = tp.text.text;
    const wp = worldPaths(tp.path);
    const longest = wp.reduce((best, pl) => (pl.length > best.length ? pl : best), wp[0] ?? []);
    try {
      const glyphs = await layoutLine(shownText(src.text).replace(/\r?\n/g, ' '), src.font, src.size);
      const paths = placeOnPath(glyphs, longest, o);
      if (!paths.length) return;
      const next = itemWithPaths({ ...tp.text, name: t('tp.itemName', { text: src.text.slice(0, 20) }) }, paths);
      const upd = (a: Item[]) => a.map((i) => (i.id === tp.text.id ? next : i));
      if (tp.applied) liveItems(upd);
      else {
        setItems(upd);
        setTextPath({ ...tp, applied: true });
      }
    } catch (e) {
      alert(errorText(e));
    }
  }

  // ---------- Project files ----------
  // ---------- Project file, unsaved changes, autosave ----------
  const [projectName, setProjectName] = useState<string | null>(null);
  /** The document as last saved / opened; anything else counts as unsaved changes */
  const [savedDoc, setSavedDoc] = useState<Doc | null>(null);
  const dirty = hist.state !== savedDoc && (items.length > 0 || (savedDoc?.items.length ?? 0) > 0);

  useEffect(() => {
    document.title = `${dirty ? '• ' : ''}${projectName ?? t('project.untitled')} — ${t('app.name')}`;
  }, [dirty, projectName, lang]);

  async function saveProject(saveAs = false) {
    try {
      const doc = hist.state;
      const r = await window.laser.saveProject(serializeProject(doc.items, doc.layers), saveAs, t('project.defaultName'));
      if (!r) return;
      setProjectName(r.name);
      setSavedDoc(doc);
      window.laser.autosaveClear();
      g.push(t('project.saved', { name: r.name }));
      refreshRecent();
    } catch (e) {
      alert(errorText(e));
    }
  }

  /** New, empty project (the layers stay) */
  function newProject() {
    if (dirty && !confirm(t('project.discard'))) return;
    const doc = { items: [], layers };
    hist.reset(doc);
    setSavedDoc(doc);
    setProjectName(null);
    setSelectedId(null);
    window.laser.forgetProject?.();
    window.laser.autosaveClear();
  }

  // ---------- Drag and drop from Explorer ----------
  // Graphics are imported, a .lzr project is opened, a G-code file goes to the preview window
  const [dragOver, setDragOver] = useState(false);
  async function handleDrop(files: File[]) {
    const ext = (f: File) => f.name.split('.').pop()!.toLowerCase();
    const project = files.find((f) => ext(f) === 'lzr');
    const gcode = files.filter((f) => GCODE_EXT.includes(ext(f)));
    const graphics = files.filter((f) => IMPORT_EXT.includes(ext(f)));
    const other = files.filter((f) => f !== project && !gcode.includes(f) && !graphics.includes(f));
    if (other.length) g.push(t('drop.unsupported', { list: other.map((f) => f.name).join(', ') }));
    if (project) {
      const file = window.laser.pathOf(project);
      if (!(dirty && !confirm(t('project.discard'))) && file) {
        try {
          loadProjectText(await window.laser.openDroppedProject(file));
        } catch (e) {
          alert(t('project.openFailed', { msg: errorText(e) }));
        }
        refreshRecent();
      }
    }
    if (graphics.length) {
      const data = await Promise.all(graphics.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
      await importFiles(data, true);
    }
    if (gcode[0]) {
      if (running) g.push(`⚠ ${t('job.busy')}`);
      else if (gcode[0].size > 50 * 1024 * 1024) alert(t('drop.tooBig', { name: gcode[0].name }));
      else showGcodeFile({ name: gcode[0].name, text: await gcode[0].text() });
    }
  }
  const dropRef = useRef(handleDrop);
  dropRef.current = handleDrop;
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragOver(true);
    };
    const over = (e: DragEvent) => {
      // Without this the window would navigate to the dropped file
      e.preventDefault();
      if (hasFiles(e)) e.dataTransfer!.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragOver(false);
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragOver(false);
      if (hasFiles(e) && e.dataTransfer!.files.length) dropRef.current(Array.from(e.dataTransfer!.files));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  async function openRecent(file: string) {
    if (dirty && !confirm(t('project.discard'))) return;
    try {
      const f = await window.laser.openRecent(file);
      loadProjectText(f);
    } catch (e) {
      alert(t('project.openFailed', { msg: errorText(e) }));
    }
    refreshRecent();
  }

  async function openProject() {
    if (dirty && !confirm(t('project.discard'))) return;
    const f = await window.laser.openProject();
    if (!f) return;
    loadProjectText(f);
    refreshRecent();
  }
  function loadProjectText(f: { name: string; text: string }) {
    try {
      const p = parseProject(f.text);
      const doc = { items: p.items, layers: p.layers };
      hist.reset(doc);
      setSavedDoc(doc);
      setProjectName(f.name);
      setSelectedId(null);
      window.laser.autosaveClear();
      g.push(t('project.opened', { name: f.name }));
    } catch (e) {
      alert(t('project.openFailed', { msg: errorText(e) }));
    }
  }

  // Autosave 3 s after the last change while there are unsaved changes. The file survives a
  // crash or an unexpected close and is offered back on the next start.
  useEffect(() => {
    if (!window.laser?.autosaveWrite) return;
    if (!dirty) return;
    const doc = hist.state;
    const id = setTimeout(() => {
      window.laser.autosaveWrite(JSON.stringify({ project: projectName, saved: Date.now(), data: serializeProject(doc.items, doc.layers) })).catch(() => {});
    }, 3000);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hist.state, dirty]);

  // On start: offer to restore work that was never saved
  useEffect(() => {
    window.laser
      ?.autosaveRead?.()
      .then((a) => {
        if (!a) return;
        let restored = false;
        try {
          const wrap = JSON.parse(a.text) as { project: string | null; data: string };
          const p = parseProject(wrap.data);
          const time = new Date(a.time).toLocaleString(lang);
          if (p.items.length && confirm(t('autosave.restore', { time }))) {
            hist.reset({ items: p.items, layers: p.layers });
            // Restored work is unsaved by definition; keep the file name for reference only
            setSavedDoc(null);
            window.laser.forgetProject();
            setProjectName(null);
            g.push(t('autosave.restored', { time }));
            restored = true;
          }
        } catch {
          /* unreadable autosave: drop it */
        }
        if (!restored) window.laser.autosaveClear();
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- Keyboard shortcuts (design-app style) ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+S / Ctrl+Shift+S work everywhere, even while typing in a field
      if (e.ctrlKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveProject(e.shiftKey);
        return;
      }
      // Ctrl+Break stops the machine from anywhere, even while typing (Windows reports it as "Cancel")
      if (e.key === 'Cancel' || (e.ctrlKey && e.key === 'Pause')) {
        e.preventDefault();
        if (g.connected) window.laser.abort();
        return;
      }
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const k = e.key.toLowerCase();
      // Custom shortcuts go first
      const combo = comboOf(e);
      const bound = combo ? Object.keys(shortcuts).find((key) => shortcuts[key] === combo) : undefined;
      if (bound) {
        const cmd = menuCommands().find((c) => c.key === bound);
        if (cmd) {
          e.preventDefault();
          if (!cmd.item.disabled) cmd.item.action!();
          return;
        }
      }
      // Ctrl+Shift+1…9: run a macro
      const dm = e.ctrlKey && e.shiftKey && !e.altKey ? e.code.match(/^(?:Digit|Numpad)([1-9])$/) : null;
      if (dm) {
        e.preventDefault();
        const mac = macros[+dm[1] - 1];
        if (mac) runMacro(mac);
        return;
      }
      if (e.key === 'F1') {
        e.preventDefault();
        setKeysOpen(true);
        return;
      }
      // Pause / resume a running job
      if (e.key === 'Pause') {
        if (g.progress?.state === 'paused') window.laser.resume();
        else if (running) window.laser.pause();
        return;
      }
      if (e.altKey && k === 'p') {
        e.preventDefault();
        if (e.shiftKey) setShowPreview((v) => !v);
        else openPreview();
        return;
      }
      if (e.altKey && k === 'l') {
        e.preventDefault();
        pickGoto();
        return;
      }
      if (e.altKey && k === 'm') {
        e.preventDefault();
        setTool('measure');
        return;
      }
      if (e.altKey && k === 'o') {
        e.preventDefault();
        propActions.offset();
        return;
      }
      // Keyboard jog: numeric keypad (8/2/4/6 and the diagonals) or Alt + arrow keys
      const pad: Record<string, [number, number]> = { Numpad8: [0, 1], Numpad2: [0, -1], Numpad4: [-1, 0], Numpad6: [1, 0], Numpad7: [-1, 1], Numpad9: [1, 1], Numpad1: [-1, -1], Numpad3: [1, -1] };
      const arrows: Record<string, [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      const jd = !e.ctrlKey && (pad[e.code] ?? (e.altKey ? arrows[e.key] : undefined));
      if (jd && (g.connected || e.altKey)) {
        e.preventDefault();
        if (canMove) jog(jd[0], jd[1]);
        return;
      }
      if (e.ctrlKey && e.altKey && k === 'v') {
        e.preventDefault();
        pasteInPlace();
        return;
      }
      if (e.altKey && !e.ctrlKey && k === 'b') {
        e.preventDefault();
        breakApartSelected();
        return;
      }
      if (e.ctrlKey) {
        const fn: Record<string, () => void> = e.shiftKey
          ? {
              z: hist.redo,
              g: ungroupSelected,
              i: invertSelection,
              h: () => selItems.length && applyTransform(0, true, false),
              v: () => selItems.length && applyTransform(0, false, true),
            }
          : {
              z: hist.undo,
              y: hist.redo,
              c: copySelected,
              x: () => (copySelected(), deleteSelected()),
              v: paste,
              d: duplicateSelected,
              g: groupSelected,
              u: ungroupSelected,
              a: () => setSelectedIds(items.filter((i) => !layers.find((l) => l.id === i.layerId)?.hidden).map((i) => i.id)),
              n: newProject,
              o: openProject,
              i: () => importFiles(),
              // LightBurn-style tool keys (the single letters keep working too)
              l: () => setTool('line'),
              r: () => setTool('rect'),
              e: () => setTool('ellipse'),
              t: () => setTool('text'),
              '`': () => setTool('node'),
              k: () => setTool('trim'),
              '0': () => zoom('fit'),
              '=': () => zoom('in'),
              '+': () => zoom('in'),
              '-': () => zoom('out'),
            };
        if (fn[k]) {
          e.preventDefault();
          fn[k]();
        }
        return;
      }
      const tools: Record<string, Tool> = { v: 'select', n: 'node', l: 'line', r: 'rect', e: 'ellipse', p: 'polygon', t: 'text' };
      if (tools[k] && !e.altKey) return setTool(tools[k]);
      if (k === 'f' && !e.altKey) return zoom('objects');
      if (e.key === 'Escape') {
        setTool('select');
        setSelectedIds([]);
        return;
      }
      if (!selItems.length) return;
      const step = e.shiftKey ? 10 : 1;
      const mv: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      // In node editing, Delete removes the selected node (handled by the workspace)
      if (e.key === 'Delete' && tool !== 'node') deleteSelected();
      else if (mv[e.key]) {
        e.preventDefault();
        if (editSet.size) setItems((a) => moveItems(a, editSet, mv[e.key][0], mv[e.key][1]));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------- Test hooks used by the automated snapshot mode (LASER_ACTIONS) ----------
  (window as any).__laserAction = async (name: string, ...args: any[]) => {
    if (name === 'lang') setLang(args[0]);
    if (name === 'wait') await new Promise((r) => setTimeout(r, args[0]));
    if (name === 'machine') setMachine((m) => ({ ...m, ...args[0] }));
    if (name === 'scrollSide') document.querySelectorAll('.tab-body').forEach((el) => el.scrollTo(0, 1e6));
    if (name === 'tabs') {
      if (args[0]) setTopTab(args[0]);
      if (args[1]) setBottomTab(args[1]);
    }
    if (name === 'dialog') {
      if (args[0] === 'cut') setCutDlg(layers[args[1] ?? 0].id);
      if (args[0] === 'machine') setMachineOpen(true);
      if (args[0] === 'keys') setKeysOpen(true);
    }
    if (name === 'click') (document.querySelectorAll(args[0])[args[1] ?? 0] as HTMLElement | undefined)?.click();
    if (name === 'title') return document.title;
    if (name === 'openPreview') {
      const j = buildJob();
      setPreviewDlg({ lines: j.lines, start: startPoint(jobOpt), initialLine: args[0] !== undefined ? Math.round(j.lines.length * args[0]) : undefined });
    }
    if (name === 'toolDlg') setToolDlg(args[0]);
    if (name === 'p7') {
      // Phase 7 test hooks
      const [cmd, ...r] = args;
      if (cmd === 'text') await addText({ text: r[0], font: r[1], size: r[2], align: 'center', layerId: r[3] }, { x: r[4], y: r[5] });
      if (cmd === 'qr') addQr(r[0]);
      if (cmd === 'circle') {
        const [cx, cy, rad] = r;
        const pl = Array.from({ length: 121 }, (_, i) => ({ x: rad + rad * Math.cos((i * Math.PI) / 60), y: rad + rad * Math.sin((i * Math.PI) / 60) }));
        addItem({ name: 'circle', kind: 'vector', paths: [pl], srcW: 2 * rad, srcH: 2 * rad, w: 2 * rad, h: 2 * rad, layerId: r[3] }, { x: cx - rad, y: cy - rad });
      }
      if (cmd === 'rect') addItem({ name: 'rect', kind: 'vector', paths: [[{ x: 0, y: 0 }, { x: r[2], y: 0 }, { x: r[2], y: r[3] }, { x: 0, y: r[3] }, { x: 0, y: 0 }]], srcW: r[2], srcH: r[3], w: r[2], h: r[3], layerId: r[4] }, { x: r[0], y: r[1] });
      if (cmd === 'textpath') setTextPath({ text: items[r[0]], path: items[r[1]], applied: false });
      if (cmd === 'tpApply') await applyTextPath(r[0]);
      if (cmd === 'fillet') setItems((a) => a.map((i, k) => (k === r[0] ? itemWithPaths(i, filletPaths(worldPaths(i), r[1])) : i)));
      if (cmd === 'dlg') setDesignDlg(r[0]);
      if (cmd === 'vars') setVars({ ...vars, ...r[0] });
      if (cmd === 'textDlg') setTextAt({ x: 100, y: 100 });
      if (cmd === 'clear') setItems([]);
      if (cmd === 'mask') maskSelected();
      if (cmd === 'size') setItems((a) => a.map((i, k) => (k === r[0] ? { ...i, w: r[1], h: r[2] } : i)));
      if (cmd === 'procUrl') {
        // The processed (engraved) look of an image, as a PNG data URL
        const it = items[r[0]];
        const ras = rasterize(it, layers.find((l) => l.id === it.layerId)!);
        const c = document.createElement('canvas');
        c.width = ras.cols;
        c.height = ras.rows;
        const ctx = c.getContext('2d')!;
        const img = ctx.createImageData(ras.cols, ras.rows);
        for (let j = 0, i = 0; j < ras.data.length; j++, i += 4) {
          const v = Math.round(255 * (1 - ras.data[j]));
          img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
          img.data[i + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
        return c.toDataURL('image/png');
      }
      if (cmd === 'cutDlg') setCutDlg(r[0]);
      if (cmd === 'laserDlg') setLaserDlg(r[0]);
      if (cmd === 'repeat') setRepeat(r[0]);
      if (cmd === 'activeLayer') setActiveLayerId(layers[r[0]].id);
      if (cmd === 'jobCount') setJobCount(r[0]);
      if (cmd === 'recent') setRecent(r[0]);
      if (cmd === 'repeatInfo') setRepeatInfo(r[0]);
      if (cmd === 'framing') setFraming(!!r[0]);
      if (cmd === 'drop') {
        // Simulated drop: [{ name, text }], and whether to drop (or only drag over)
        const dt = new DataTransfer();
        for (const f of r[0] as { name: string; text: string }[]) dt.items.add(new File([f.text], f.name));
        window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt }));
        if (r[1]) window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, cancelable: true }));
      }
      if (cmd === 'machineDlg') setMachineOpen(true);
      if (cmd === 'setup') setSetup(r[0] ?? null);
      if (cmd === 'upd') (setUpd(r[0]), setUpdOpen(!!r[1]));
      if (cmd === 'updCheck') checkUpdate();
      if (cmd === 'updDownload') await window.laser.downloadUpdate();
      if (cmd === 'machines') setMachines((l) => [...l, ...(r[0] as MachineProfile[]).map((m) => ({ ...m, id: newMachineId() }))]);
      if (cmd === 'wire') setWireframe(!!r[0]);
      if (cmd === 'keys') setShortcuts(r[0]);
      if (cmd === 'scrollEl') document.querySelector(r[0])?.scrollTo(0, 1e6);
      if (cmd === 'intoView') document.querySelectorAll(r[0]).forEach((e) => e.scrollIntoView({ block: 'center' }));
      if (cmd === 'interval') createIntervalTest({ ...(await import('../core/laserTools')).DEFAULT_INTERVAL_TEST, ...(r[0] ?? {}) });
    }
    if (name === 'p6') {
      // Phase 6 dialogs: ['p6', 'opt' | 'macro' | 'gs' | 'check' | 'ov', data?]
      if (args[0] === 'opt') setOptOpen(true);
      if (args[0] === 'macros') setMacros(args[1]);
      if (args[0] === 'macro') setMacroOpen(true);
      if (args[0] === 'gs') setGsDemo(args[1]), setGsOpen(true);
      if (args[0] === 'check') setAskRun({ message: 'Start the job? (12 345 lines, ≈ 4 min)', items: args[1], resolve: () => {} });
      if (args[0] === 'ov') setOvDemo(args[1]);
    }
    if (name === 'act') (propActions as unknown as Record<string, () => void>)[args[0]]();
    if (name === 'toolLayer') pickToolLayer(args[0]);
    if (name === 'jobSet') {
      if (args[0]?.origin) setOriginMode(args[0].origin);
      if (args[0]?.userOrigin) setUserOrigin(args[0].userOrigin);
      if (args[0]?.runSelected !== undefined) setRunSelected(args[0].runSelected);
      if (args[0]?.tool) setTool(args[0].tool);
    }
    if (name === 'press') (document.querySelectorAll(args[0])[args[1] ?? 0] as HTMLElement | undefined)?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    if (name === 'select') setSelectedId(items[args[0]]?.id ?? null);
    if (name === 'preview') setShowPreview(!!args[0]);
    if (name === 'rotate') applyTransform(args[0], args[1], args[2]);
    if (name === 'trace') traceSelected({ threshold: 128, minArea: 0.5, smooth: 0.8 });
    if (name === 'text') await addText({ text: args[0], font: args[1], size: args[2], align: 'center', layerId: 'fill' });
    if (name === 'move') setItems((a) => a.map((i, k) => (k === args[0] ? { ...i, x: args[1], y: args[2] } : i)));
    if (name === 'tool') setTool(args[0]);
    if (name === 'mouse') {
      // args[0]: list of [eventType, x_mm, y_mm, {shiftKey, detail, ...}]
      const cvEl = document.querySelector('.workspace canvas')!;
      for (const [type, x, y, opt] of args[0] as [string, number, number, any][]) {
        const [cx, cy] = (window as any).__wsClient(x, y);
        cvEl.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: cx, clientY: cy, button: 0, ...(opt ?? {}) }));
        await new Promise((r) => setTimeout(r, 40));
      }
    }
    if (name === 'key') window.dispatchEvent(new KeyboardEvent('keydown', { key: args[0], ctrlKey: !!args[1], shiftKey: !!args[2] }));
    if (name === 'selectAll') setSelectedIds(items.map((i) => i.id));
    if (name === 'create') createDrawn(args[0]);
    if (name === 'color') pickColor(args[0]);
    if (name === 'align') propActions.align(args[0], !!args[1]);
    if (name === 'undo') hist.undo();
    if (name === 'redo') hist.redo();
    if (name === 'test') await createTestGrid({ ...(await import('../core/testGrid')).DEFAULT_TEST, ...(args[0] ?? {}) });
    if (name === 'nest') {
      const plan = nestPlan({ ...DEFAULT_NEST, ...(args[0] ?? {}) });
      if ('error' in plan) return plan.error;
      const t0 = Date.now();
      const r = nest(plan.input, args[0]?.timeMs ?? 500);
      const res = applyNest(plan, r);
      return `parts=${plan.clusters.length} placed=${res.placed} unplaced=${res.unplaced} ms=${Date.now() - t0} box=${r.bounds ? `${(r.bounds.maxX - r.bounds.minX).toFixed(1)}x${(r.bounds.maxY - r.bounds.minY).toFixed(1)}` : '-'}`;
    }
    if (name === 'layers') return layers.map((l, i) => `${i + 1}. ${l.name} (${l.mode}) ${l.speed}/${l.power}%`).join('\n');
    if (name === 'moveLayer') moveLayer(args[0], args[1]);
    if (name === 'patchLayer') patchLayer(layers[args[0]].id, args[1]);
    if (name === 'presets') return presets.length;
    if (name === 'applyPreset') applyPreset(layers[args[0]].id, presets.find((x) => x.material === args[1] && x.operation === args[2])!);
    if (name === 'openLib') setLibDlg({ target: layers[args[0]] });
    if (name === 'openTest') setTestOpen(true);
    if (name === 'savePreset') savePresetFromItem(items[args[0]]);
    if (name === 'roundtrip') {
      const p = parseProject(serializeProject(items, layers));
      hist.reset({ items: p.items, layers: p.layers });
      return p.items.length;
    }
    if (name === 'boolean') booleanSelected(args[0]);
    if (name === 'selectIds') setSelectedIds(args[0].map((k: number) => items[k].id));
    if (name === 'editText') {
      const it = items[args[0]];
      await updateText(it, { ...it.text!, layerId: it.layerId, ...args[1] });
    }
    if (name === 'fonts') return (await window.laser.listFonts()).slice(0, 3);
    return items
      .map((i) => `${i.name} | ${i.kind} ${i.w.toFixed(1)}x${i.h.toFixed(1)} @${i.x.toFixed(1)},${i.y.toFixed(1)} paths=${i.paths?.length ?? 0} layer=${layers.find((l) => l.id === i.layerId)?.name}`)
      .join('\n');
  };
  (window as any).__laserImport = (files: { name: string; b64: string }[], preview = true) => {
    // Snapshot runs start from an empty profile: never cover them with the first-run wizard
    setSetup(null);
    snapshotRun.current = true;
    setShowPreview(preview);
    return importFiles(files.map((f) => ({ name: f.name, data: Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)) })));
  };
  (window as any).__laserGcode = () => generateJob(items, layers, machine, jobOpt).lines.join('\n');
  (window as any).__laserSetCopies = (cols: number, rows: number) => setItems((a) => a.map((i, k) => (k === 0 ? { ...i, copies: { ...i.copies, cols, rows } } : i)));

  // ---------- Running jobs ----------
  /** 0.1 mm steps, finer for small overshoots (so "-0.0" never shows) */
  const mm = (v: number) => (Math.abs(v) < 0.1 && Math.abs(v) > 1e-9 ? v.toFixed(3) : v.toFixed(1));
  const outOfBedText = (b: Bounds) =>
    t('job.outOfBed', { x0: mm(b.minX), y0: mm(b.minY), x1: mm(b.maxX), y1: mm(b.maxY), w: machine.bedW, h: machine.bedH });

  function buildJob() {
    if (runSelected && !selItems.length) throw new Error(t('job.noSelection'));
    if (activeItems(jobItems, layers).length === 0) throw new Error(t('job.empty'));
    return generateJob(jobItems, layers, machine, jobOpt);
  }

  /**
   * Make sure the controller is really ready before anything moves, and that the real
   * toolpath (overscan and travel included) stays within reach. Problems block the run —
   * there is no "continue anyway".
   *
   * - Homed in this session (and homing enabled): check MACHINE coordinates against $130/$131.
   * - Not homed: machine zero is arbitrary, so only the work-coordinate bed check is possible;
   *   it is enforced, but the user is told that physical limits are not verified.
   */
  async function machineReady(kind: 'job' | 'frame' | 'file', motion: Bounds | null): Promise<{ ok: boolean; unverified: boolean }> {
    let r: Awaited<ReturnType<typeof window.laser.checkMachine>>;
    try {
      r = await window.laser.checkMachine();
    } catch (e) {
      alert(t('check.failed', { msg: errorText(e) }));
      return { ok: false, unverified: true };
    }
    syncTravel(r.settings);
    const problems: string[] = [];
    const state = r.state.split(':')[0];
    if (r.jobActive) problems.push(t('job.busy'));
    if (state !== 'Idle') problems.push(state === 'Alarm' ? t('check.alarm') : t('check.notIdle', { state: r.state || '?' }));
    if (kind !== 'frame' && r.settings['$32'] !== '1') problems.push(t('check.laserMode', { value: r.settings['$32'] ?? '?' }));
    if (kind === 'job') {
      const smax = Number(r.settings['$30']);
      if (!Number.isFinite(smax) || smax !== machine.sMax) problems.push(t('check.sMax', { grbl: r.settings['$30'] ?? '?', app: machine.sMax }));
    }
    const tx = Number(r.settings['$130']);
    const ty = Number(r.settings['$131']);
    const verified = !!motion && r.homed && r.settings['$22'] === '1' && tx > 0 && ty > 0;
    // No motion: a file with relative moves, its travel cannot be worked out beforehand
    if (!motion) {
      /* the caller warns */
    } else if (verified) {
      const p = checkMachineTravel(motion, g.wco.current, g.status.mpos, { x: tx, y: ty });
      if (p) problems.push(t('check.travel', { axis: p.axis, lo: p.lo.toFixed(1), hi: p.hi.toFixed(1), min: p.min.toFixed(1), max: p.max.toFixed(1) }));
    } else if (!insideBed(motion, machine)) problems.push(outOfBedText(motion));
    if (problems.length) {
      alert(`${t('check.title')}\n\n• ${problems.join('\n• ')}`);
      return { ok: false, unverified: !verified };
    }
    return { ok: true, unverified: !verified };
  }

  async function exportGcode() {
    try {
      const j = buildJob();
      // A file can be run elsewhere, so this stays a warning rather than a block
      if (!insideBed(j.motion, machine) && !confirm(`${outOfBedText(j.motion)} ${t('job.saveAnyway')}`)) return;
      await window.laser.saveText('job.gcode', j.lines.join('\n') + '\n');
    } catch (e) {
      alert(errorText(e));
    }
  }

  const buildJobRef = useRef(buildJob);
  buildJobRef.current = buildJob;
  /** Repeated job: start the next run after the delay, or once the user says the next piece is ready */
  function nextRepeat() {
    const r = repeatRef.current;
    const go = async () => {
      if (r.left <= 0) return;
      if (repeat.ask && !confirm(t('rep.next', { n: r.n + 1, total: r.total }))) {
        r.left = 0;
        setRepeatInfo(null);
        g.push(t('rep.cancelled'));
        return;
      }
      r.left--;
      r.n++;
      setRepeatInfo({ n: r.n, total: r.total, waitUntil: 0 });
      try {
        // Rebuilt, so variable text has its next serial number
        const j = buildJobRef.current();
        g.push(t('rep.running', { n: r.n, total: r.total }));
        const start = startPoint(jobOpt);
        await sendJob(j.lines, start, start);
      } catch (e) {
        r.left = 0;
        setRepeatInfo(null);
        alert(errorText(e));
      }
    };
    const wait = repeat.ask ? 300 : Math.max(0.3, repeat.delay) * 1000;
    setRepeatInfo({ n: r.n, total: r.total, waitUntil: Date.now() + wait });
    setTimeout(go, wait);
  }
  function cancelRepeat() {
    repeatRef.current.left = 0;
    setRepeatInfo(null);
    g.push(t('rep.cancelled'));
  }

  async function startJob() {
    try {
      const j = buildJob();
      const ready = await machineReady('job', j.motion);
      if (!ready.ok) return;
      let note = ready.unverified ? `\n\n${t('job.unverifiedTravel')}` : '';
      // Layers that want air assist while the machine option is off: the pump will not be switched
      if (!machine.airAssist) {
        const used = new Set(activeItems(items, layers).map((i) => i.layerId));
        const airLayers = layers.filter((l) => l.enabled && l.air && used.has(l.id)).map((l) => l.name);
        if (airLayers.length) note += `\n\n⚠ ${t('job.airNotEnabled', { layers: airLayers.join(', ') })}`;
      }
      if (runSelected) note += `\n\n${t('job.selectedOnly', { n: selItems.length })}`;
      const times = Math.max(1, Math.round(repeat.count));
      if (times > 1) note += `\n\n${t('rep.confirm', { n: times })}`;
      if (!(await confirmRun(t('job.confirmStart', { n: j.lines.length, time: fmtTime(j.seconds) }) + note))) return;
      repeatRef.current = { left: times - 1, n: 1, total: times };
      setRepeatInfo(times > 1 ? { n: 1, total: times, waitUntil: 0 } : null);
      const start = startPoint(jobOpt);
      await sendJob(j.lines, start, start);
    } catch (e) {
      alert(errorText(e));
    }
  }

  /**
   * The last question before a job starts: a plain confirm, or the machine's checklist
   * (every item must be ticked) when it has one.
   */
  function confirmRun(message: string): Promise<boolean> {
    const list = (machine.checklist ?? []).map((l) => l.trim()).filter(Boolean);
    if (!list.length) return Promise.resolve(confirm(message));
    return new Promise((resolve) => setAskRun({ message, items: list, resolve }));
  }

  /** File → Run G-code file: check it, then show it in the preview window to run */
  async function openGcodeFile() {
    try {
      const f = await window.laser.openText('gcode');
      if (f) showGcodeFile(f);
    } catch (e) {
      alert(errorText(e));
    }
  }
  /** Check a G-code file, then show it in the preview window to run */
  function showGcodeFile(f: { name: string; text: string }) {
    try {
      const c = checkGcodeFile(f.text);
      if (!c.lines.length) return alert(t('rf.empty'));
      if (c.inches) return alert(t('rf.inches'));
      if (c.dollar.length) return alert(t('rf.dollar', { lines: c.dollar.slice(0, 5).join(', ') + (c.dollar.length > 5 ? '…' : '') }));
      setPreviewDlg({ lines: c.lines, start: g.connected ? { ...g.status.wpos } : { x: 0, y: 0 }, initialLine: 0, file: f.name });
    } catch (e) {
      alert(errorText(e));
    }
  }

  /** Run a G-code file as it is (the design's origin and settings do not apply) */
  async function runFile(name: string, lines: string[]) {
    try {
      const c = checkGcodeFile(lines.join('\n'));
      const b = gcodeBounds(lines);
      const motion = c.relative || !Number.isFinite(b.minX + b.minY + b.maxX + b.maxY) ? null : b;
      const ready = await machineReady('file', motion);
      if (!ready.ok) return;
      let note = !motion ? `\n\n⚠ ${t('rf.relative')}` : ready.unverified ? `\n\n${t('job.unverifiedTravel')}` : '';
      if (!(await confirmRun(t('rf.confirm', { name, n: c.lines.length }) + note))) return;
      setPreviewDlg(null);
      const here = { ...g.status.wpos };
      await sendJob(c.lines, here, here);
    } catch (e) {
      alert(errorText(e));
    }
  }

  /** Hand a job to the controller, with progress and "return to start" set up. */
  async function sendJob(lines: string[], start: Pt, returnTo: Pt) {
    // Overrides stay in GRBL until a reset: every job starts at 100 % speed and power
    await window.laser.realtime(OVR.feedReset);
    await window.laser.realtime(OVR.powerReset);
    setPlan(progressPlan(lines, machine.travelSpeed));
    execLine.current = 0;
    jobStart.current = returnTo;
    jobClock.current = { start: Date.now(), pausedAt: 0, pausedTotal: 0, end: 0 };
    lastRun.current = { lines, start };
    await window.laser.run(lines);
  }

  /** Preview window for the job as it would run now */
  function openPreview() {
    try {
      const j = buildJob();
      setPreviewDlg({ lines: j.lines, start: startPoint(jobOpt) });
    } catch (e) {
      alert(errorText(e));
    }
  }

  /** After STOP: the job that was stopped, opened a little before where it got to */
  function openResume() {
    const r = lastRun.current;
    if (!r) return;
    const acked = lostJob?.acked ?? g.progress?.acked ?? 0;
    setPreviewDlg({ lines: r.lines, start: r.start, initialLine: Math.max(0, acked - RESUME_BACKOFF), afterLoss: !!lostJob });
  }

  /** "Start from here" in the preview window */
  async function runFrom(lines: string[], start: Pt, from: number, total: number, afterLoss = false) {
    try {
      const r = resumeGcode(lines, from, start);
      const ready = await machineReady('job', gcodeBounds(r.lines));
      if (!ready.ok) return;
      // After a lost connection the controller has restarted: its position may no longer match the part
      const note = (ready.unverified ? `\n\n${t('job.unverifiedTravel')}` : '') + (afterLoss ? `\n\n${t('lost.checkPosition')}` : '');
      if (!(await confirmRun(t('pv.runFromConfirm', { n: from + 1, total, x: r.from.x.toFixed(1), y: r.from.y.toFixed(1) }) + note))) return;
      setPreviewDlg(null);
      g.push(t('pv.resuming', { n: from + 1, total }));
      // The resumed job keeps the original job's start as the place to return to after STOP
      await sendJob(r.lines, { ...g.status.wpos }, start);
    } catch (e) {
      alert(errorText(e));
    }
  }

  async function runFrame(hull = false) {
    if (framingRef.current) return stopFrame();
    if (runSelected && !selItems.length) return alert(t('job.noSelection'));
    const lines = frameGcode(activeItems(jobItems, layers), { ...machine, framePower: machine.frameBeam ? machine.framePower : 0 }, jobOpt, hull);
    if (!lines.length) return alert(t('frame.empty'));
    if (!(await machineReady('frame', gcodeBounds(lines))).ok) return;
    if (!frameLoop) return void (await g.send(lines));
    // Continuous frame: the same lap again and again (while the material is lined up), until stopped
    framingRef.current = true;
    setFraming(true);
    g.push(t('frame.loopOn'));
    try {
      while (framingRef.current) {
        await g.send(lines);
        const st = await window.laser.waitIdle();
        if (!st.startsWith('Idle')) break;
      }
    } catch {
      /* disconnected or stopped */
    }
    framingRef.current = false;
    setFraming(false);
  }
  /** The lap that is going finishes, then the frame stops */
  function stopFrame() {
    if (!framingRef.current) return;
    framingRef.current = false;
    g.push(t('frame.loopOff'));
  }
  useEffect(() => {
    if (!g.connected) framingRef.current = false;
  }, [g.connected]);

  const canMove = g.connected && !running && !g.stopping;
  /** Send a macro's G-code (refused while a job runs, like every manual command) */
  function runMacro(m: Macro) {
    const lines = userLines(m.gcode);
    if (!lines.length || !canMove) return;
    g.send(lines);
  }
  const jog = (dx: number, dy: number) => {
    // While aligning, the marks lie near the edge: a big step must not run into the frame
    const p = g.status.wpos;
    if (align && ((dx > 0 && p.x + dx * jogStep > machine.bedW) || (dy > 0 && p.y + dy * jogStep > machine.bedH))) return g.push(t('jog.atEdge'));
    g.send(`$J=G91 G21 X${(dx * jogStep).toFixed(3)} Y${(dy * jogStep).toFixed(3)} F${jogFeed}`);
  };
  /** Held jog button: move towards the bed edge; releasing the button cancels the jog (0x85) */
  function jogHold(dx: number, dy: number) {
    if (!canMove) return;
    const p = g.status.wpos;
    const dist = (d: number, at: number, max: number) => (d > 0 ? Math.max(0, max - at) : d < 0 ? -Math.max(0, at) : 0);
    const mx = dist(dx, p.x, machine.bedW);
    const my = dist(dy, p.y, machine.bedH);
    if (Math.abs(mx) < 0.1 && Math.abs(my) < 0.1) return g.push(t('jog.atEdge'));
    g.send(`$J=G91 G21 X${mx.toFixed(3)} Y${my.toFixed(3)} F${jogFeed}`);
  }
  const jogCancel = () => window.laser.realtime(0x85);
  /** Move the head to a work position on the bed (laser off) */
  function goTo(x: number, y: number) {
    if (!canMove) return;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > machine.bedW || y > machine.bedH)
      return alert(t('mv.outOfBed', { x: x.toFixed(1), y: y.toFixed(1), w: machine.bedW, h: machine.bedH }));
    g.send(`G90 G0 X${x.toFixed(3)} Y${y.toFixed(3)}`);
  }
  const pickGoto = () => {
    if (!canMove) return g.push(t('mv.notReady'));
    setTool('goto');
  };

  // ---------- Menus ----------
  const hasSel = selItems.length > 0;
  const paused = g.progress?.state === 'paused';
  const visibleIds = () => items.filter((i) => !layers.find((l) => l.id === i.layerId)?.hidden).map((i) => i.id);
  const layerMoveItems = (): MenuItem[] =>
    layers.map((l) => ({ label: l.name, swatch: l.color, checked: hasSel && selItems.every((i) => i.layerId === l.id), action: () => pickColor(l.color.toLowerCase()) }));
  const centerOnBed = () => {
    const b = selBounds(selItems.filter((i) => editSet.has(i.id)));
    if (editSet.size) setItems((a) => moveItems(a, editSet, machine.bedW / 2 - (b.minX + b.maxX) / 2, machine.bedH / 2 - (b.minY + b.maxY) / 2));
  };
  const menus: { label: string; items: () => MenuItem[] }[] = [
    {
      label: t('menu.file'),
      items: () => [
        { label: t('menu.new'), shortcut: 'Ctrl+N', action: newProject },
        { label: t('menu.open'), shortcut: 'Ctrl+O', action: openProject },
        {
          label: t('recent.title'),
          disabled: !recent.length,
          sub: [
            ...recent.map((r, i) => ({ label: `${i + 1}. ${r.name}`, action: () => openRecent(r.path) })),
            { sep: true },
            { label: t('recent.clear'), action: () => window.laser.clearRecent().then(refreshRecent) },
          ],
        },
        { label: t('menu.save'), shortcut: 'Ctrl+S', action: () => saveProject(false), disabled: !items.length },
        { label: t('menu.saveAs'), shortcut: 'Ctrl+Shift+S', action: () => saveProject(true), disabled: !items.length },
        { sep: true },
        { label: t('menu.import'), shortcut: 'Ctrl+I', action: () => importFiles() },
        { label: t('menu.exportGcode'), action: exportGcode, disabled: !items.length },
        { label: t('rf.menu'), action: openGcodeFile, disabled: running },
        { label: t('exp.svg'), action: () => exportVector('svg'), disabled: !items.length },
        { label: t('exp.dxf'), action: () => exportVector('dxf'), disabled: !items.length },
        { label: t('img.save'), action: saveProcessedImage, disabled: !selItems.some((i) => i.kind === 'bitmap') },
        { sep: true },
        { label: t('menu.library'), action: () => setLibDlg({}) },
        { label: t('menu.testGrid'), action: () => setTestOpen(true) },
        { label: t('it.title'), action: () => setLaserDlg('interval') },
      ],
    },
    {
      label: t('menu.edit'),
      items: () => [
        { label: t('menu.undo'), shortcut: 'Ctrl+Z', action: hist.undo, disabled: !hist.canUndo },
        { label: t('menu.redo'), shortcut: 'Ctrl+Shift+Z', action: hist.redo, disabled: !hist.canRedo },
        { sep: true },
        { label: t('menu.cut'), shortcut: 'Ctrl+X', action: () => (copySelected(), deleteSelected()), disabled: !hasSel },
        { label: t('menu.copy'), shortcut: 'Ctrl+C', action: copySelected, disabled: !hasSel },
        { label: t('menu.paste'), shortcut: 'Ctrl+V', action: paste },
        { label: t('menu.pasteInPlace'), shortcut: 'Ctrl+Alt+V', action: pasteInPlace },
        { label: t('menu.duplicate'), shortcut: 'Ctrl+D', action: duplicateSelected, disabled: !hasSel },
        { label: t('menu.delete'), shortcut: 'Del', action: deleteSelected, disabled: !hasSel },
        { sep: true },
        { label: t('menu.selectAll'), shortcut: 'Ctrl+A', action: () => setSelectedIds(visibleIds()) },
        { label: t('sel.open'), action: () => selectFound(openShapeIds(visibleItems())), disabled: !items.length },
        { label: t('sel.contained'), action: () => selectFound(containedIds(visibleItems(), selItems)), disabled: !hasSel },
        { label: t('sel.smaller'), action: () => setDesignDlg('smaller'), disabled: !items.length },
        { label: t('menu.invert'), shortcut: 'Ctrl+Shift+I', action: invertSelection },
        { label: t('menu.selectLayer', { name: activeLayer?.name ?? '' }), action: () => activeLayer && selectLayerObjects(activeLayer.id) },
        { sep: true },
        { label: t('menu.editObject'), action: () => selected && editItem(selected), disabled: !selected || selected.kind !== 'vector' },
        { label: t('menu.properties'), action: () => setTopTab('object'), disabled: !selected },
      ],
    },
    {
      label: t('menu.arrange'),
      items: () => [
        { label: t('menu.group'), shortcut: 'Ctrl+G', action: groupSelected, disabled: selItems.length < 2 },
        { label: t('menu.ungroup'), shortcut: 'Ctrl+U', action: ungroupSelected, disabled: !hasSel },
        { label: t('menu.combine'), action: combineSelected, disabled: selItems.length < 2 },
        { label: t('brk.menu'), shortcut: 'Alt+B', action: breakApartSelected, disabled: !hasSel },
        { sep: true },
        { label: t('prop.flipH'), shortcut: 'Ctrl+Shift+H', action: () => applyTransform(0, true, false), disabled: !hasSel },
        { label: t('prop.flipV'), shortcut: 'Ctrl+Shift+V', action: () => applyTransform(0, false, true), disabled: !hasSel },
        { label: t('prop.rotCCW'), action: () => applyTransform(90), disabled: !hasSel },
        { label: t('prop.rotCW'), action: () => applyTransform(-90), disabled: !hasSel },
        { sep: true },
        {
          label: t('menu.align'),
          disabled: !hasSel,
          sub: (['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'] as const).map((m) => ({
            label: t(selItems.length > 1 ? (`align.${m}` as Key) : (`align.${m}Bed` as Key)),
            action: () => propActions.align(m, selItems.length < 2),
          })),
        },
        { label: t('menu.distribute'), disabled: selItems.length < 3, sub: [{ label: t('dist.x'), action: () => propActions.distribute('x') }, { label: t('dist.y'), action: () => propActions.distribute('y') }] },
        { label: t('menu.centerBed'), action: centerOnBed, disabled: !hasSel },
        {
          label: t('mt.menu'),
          disabled: !hasSel,
          sub: [
            ...(['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'] as Anchor[]).map((a) => ({ label: t(`mt.${a}` as Key), action: () => moveSelectionTo(a) })),
            { sep: true } as MenuItem,
            { label: t('mt.laser'), action: () => moveSelectionTo('laser'), disabled: !g.connected },
          ],
        },
        { label: t('mt.laserTo'), action: () => selB && goTo(+((selB.minX + selB.maxX) / 2).toFixed(2), +((selB.minY + selB.maxY) / 2).toFixed(2)), disabled: !hasSel || !canMove },
        { sep: true },
        { label: t('menu.union'), action: () => booleanSelected('union'), disabled: selItems.length < 2 },
        { label: t('menu.subtract'), action: () => booleanSelected('subtract'), disabled: selItems.length < 2 },
        { label: t('menu.intersect'), action: () => booleanSelected('intersect'), disabled: selItems.length < 2 },
        { sep: true },
        { label: t('menu.nest'), action: () => propActions.nest(), disabled: !hasSel },
        { sep: true },
        { label: t('ofs.title'), shortcut: 'Alt+O', action: propActions.offset, disabled: !hasSel },
        { label: t('arr.gridTitle'), action: propActions.gridArray, disabled: !hasSel },
        { label: t('arr.circTitle'), action: propActions.circularArray, disabled: !hasSel },
        { label: t('cp.title'), action: propActions.closePaths, disabled: !hasSel },
        { label: t('dup.title'), action: removeDuplicatesSelected, disabled: !items.length },
        { sep: true },
        { label: hasSel && selItems.every((i) => i.locked) ? t('lock.unlock') : t('lock.lock'), action: toggleLock, disabled: !hasSel },
      ],
    },
    {
      label: t('menu.tools'),
      items: () => [
        { label: t('tool.select'), shortcut: 'V · Esc', checked: tool === 'select', action: () => setTool('select') },
        { label: t('tool.node'), shortcut: 'N · Ctrl+`', checked: tool === 'node', action: () => setTool('node') },
        { label: t('tool.line'), shortcut: 'L · Ctrl+L', checked: tool === 'line', action: () => setTool('line') },
        { label: t('tool.rect'), shortcut: 'R · Ctrl+R', checked: tool === 'rect', action: () => setTool('rect') },
        { label: t('tool.ellipse'), shortcut: 'E · Ctrl+E', checked: tool === 'ellipse', action: () => setTool('ellipse') },
        { label: t('tool.polygon'), shortcut: 'P', checked: tool === 'polygon', action: () => setTool('polygon') },
        { label: t('tool.text'), shortcut: 'T · Ctrl+T', checked: tool === 'text', action: () => setTool('text') },
        { label: t('tool.star'), checked: tool === 'polygon' && star, action: () => (setStar(true), setTool('polygon')) },
        { label: t('tool.trim'), shortcut: 'Ctrl+K', checked: tool === 'trim', action: () => setTool('trim') },
        { label: t('tool.measure'), shortcut: 'Alt+M', checked: tool === 'measure', action: () => setTool('measure') },
        { sep: true },
        { label: t('fil.title'), action: () => setDesignDlg('fillet'), disabled: !hasSel },
        { label: t('tp.title'), action: openTextPath, disabled: selItems.length !== 2 },
        { label: t('qr.title'), action: () => setDesignDlg('qr') },
        { sep: true },
        { label: t('mask.menu'), action: maskSelected, disabled: !(selItems.some((i) => i.kind === 'bitmap') && selItems.some((i) => i.kind === 'vector')) },
        { label: t('mask.remove'), action: unmaskSelected, disabled: !selItems.some((i) => i.mask) },
        { label: t('vt.title'), action: () => setDesignDlg('vars') },
      ],
    },
    {
      label: t('menu.view'),
      items: () => [
        { label: t('pv.open'), shortcut: 'Alt+P', action: openPreview, disabled: !items.length },
        { label: t('tb.preview'), shortcut: 'Alt+Shift+P', checked: showPreview, action: () => setShowPreview((v) => !v) },
        { sep: true },
        { label: t('zoom.in'), shortcut: 'Ctrl+=', action: () => zoom('in') },
        { label: t('zoom.out'), shortcut: 'Ctrl+−', action: () => zoom('out') },
        { label: t('ws.fitTip'), shortcut: 'Ctrl+0', action: () => zoom('fit') },
        { label: t('zoom.objects'), shortcut: 'F', action: () => zoom('objects') },
        { sep: true },
        { label: t('snap.objects'), checked: snapObjects, action: () => setSnapObjects(!snapObjects) },
        { label: t('view.wireframe'), checked: wireframe, action: () => setWireframe(!wireframe) },
        { sep: true },
        { label: t('side.layers'), checked: topTab === 'layers', action: () => setTopTab('layers') },
        { label: t('side.object'), checked: topTab === 'object', action: () => setTopTab('object') },
        { label: t('side.laser'), checked: bottomTab === 'laser', action: () => setBottomTab('laser') },
        { label: t('side.move'), checked: bottomTab === 'move', action: () => setBottomTab('move') },
        { label: t('side.console'), checked: bottomTab === 'console', action: () => setBottomTab('console') },
      ],
    },
    {
      label: t('menu.laser'),
      items: () => [
        { label: g.connected ? t('conn.disconnect') : t('menu.connect'), action: () => (g.connected ? g.disconnect() : setBottomTab('laser')), disabled: running },
        { sep: true },
        { label: t('tb.frame'), action: () => runFrame(false), disabled: !g.connected || running || !items.length },
        { label: t('tb.frameHull'), action: () => runFrame(true), disabled: !g.connected || running || !items.length },
        { label: t('pv.open'), shortcut: 'Alt+P', action: openPreview, disabled: !items.length },
        { label: t('tb.start'), action: startJob, disabled: !g.connected || running || !items.length },
        { label: t('jobp.runSelected'), checked: runSelected, action: () => setRunSelected(!runSelected) },
        { label: paused ? t('tb.resume') : t('tb.pause'), shortcut: 'Pause', action: () => (paused ? window.laser.resume() : window.laser.pause()), disabled: !running },
        { label: t('tb.stop'), shortcut: 'Ctrl+Break', action: () => window.laser.abort(), disabled: !g.connected },
        { label: t('stop.resumeBtn'), action: openResume, disabled: !lastRun.current || running },
        { sep: true },
        { label: t('jog.homing'), action: () => g.send('$H'), disabled: !canMove },
        { label: t('jog.unlock'), action: () => g.send('$X'), disabled: !g.connected },
        { label: t('menu.goOrigin'), action: () => g.send('G90 G0 X0 Y0'), disabled: !canMove },
        { label: t('mv.click'), shortcut: 'Alt+L', action: pickGoto, disabled: !canMove },
        { label: t('mv.goto'), action: () => setBottomTab('move') },
        { label: t('jobp.userSet'), action: () => (setUserOrigin({ x: +g.status.wpos.x.toFixed(2), y: +g.status.wpos.y.toFixed(2) }), setOriginMode('user')), disabled: !g.connected },
        { sep: true },
        { label: t('mac.title'), sub: [...macros.map((m, i) => ({ label: m.name || t('mac.newName', { n: i + 1 }), shortcut: i < 9 ? t('mac.shortcut', { n: i + 1 }) : undefined, action: () => runMacro(m), disabled: !canMove })), ...(macros.length ? [{ sep: true } as MenuItem] : []), { label: t('mac.edit'), action: () => setMacroOpen(true) }] },
        { label: t('opt.menu'), action: () => setOptOpen(true) },
        { label: t('gs.menu'), action: () => setGsOpen(true) },
        { label: t('ms.open'), action: () => setMachineOpen(true) },
        {
          label: t('mach.menu', { name: machine.name }),
          sub: [
            ...machines.map((m) => ({ label: `${m.id === machine.id ? '● ' : ''}${m.name} · ${m.laser}`, action: () => switchMachine(m.id!), disabled: running })),
            { sep: true } as MenuItem,
            { label: t('mach.add'), action: () => setSetup('add'), disabled: running },
          ],
        },
        { sep: true },
        { label: t('cf.title'), action: () => setLaserDlg('center') },
        { label: t('pc.title'), action: openAlign },
      ],
    },
    {
      label: t('menu.help'),
      items: () => [
        { label: t('keys.title'), shortcut: 'F1', action: () => setKeysOpen(true) },
        { label: t('keys.custom'), action: () => setLaserDlg('keys') },
        { label: t('help.guide'), action: openGuide },
        { label: t('upd.check'), action: checkUpdate },
        { sep: true },
        { label: t('help.kofi'), action: openKofi },
        { label: t('menu.about'), action: () => alert(`${t('app.name')} ${upd?.current ?? ''}\n${t('menu.aboutText')}\n${SITE}`) },
      ],
    },
  ];

  /** Right-click on the canvas */
  const canvasMenu = (): MenuItem[] =>
    hasSel
      ? [
          { label: t('menu.cut'), shortcut: 'Ctrl+X', action: () => (copySelected(), deleteSelected()) },
          { label: t('menu.copy'), shortcut: 'Ctrl+C', action: copySelected },
          { label: t('menu.paste'), shortcut: 'Ctrl+V', action: paste },
          { label: t('menu.duplicate'), shortcut: 'Ctrl+D', action: duplicateSelected },
          { label: t('menu.delete'), shortcut: 'Del', action: deleteSelected },
          { sep: true },
          ...(selected && selected.kind === 'vector' ? [{ label: t('menu.editObject'), action: () => editItem(selected) }] : []),
          { label: t('menu.properties'), action: () => setTopTab('object'), disabled: !selected },
          { label: t('menu.moveToLayer'), sub: layerMoveItems() },
          { sep: true },
          { label: t('menu.group'), shortcut: 'Ctrl+G', action: groupSelected, disabled: selItems.length < 2 },
          { label: t('menu.ungroup'), shortcut: 'Ctrl+U', action: ungroupSelected },
          { label: t('menu.combine'), action: combineSelected, disabled: selItems.length < 2 },
          { label: t('prop.flipH'), shortcut: 'Ctrl+Shift+H', action: () => applyTransform(0, true, false) },
          { label: t('prop.flipV'), shortcut: 'Ctrl+Shift+V', action: () => applyTransform(0, false, true) },
          { label: t('menu.centerBed'), action: centerOnBed },
          { label: t('menu.nest'), action: () => propActions.nest() },
          { label: t('ofs.title'), shortcut: 'Alt+O', action: propActions.offset },
          { label: selItems.every((i) => i.locked) ? t('lock.unlock') : t('lock.lock'), action: toggleLock },
          { sep: true },
          { label: t('zoom.objects'), shortcut: 'F', action: () => zoom('objects') },
        ]
      : [
          { label: t('menu.paste'), shortcut: 'Ctrl+V', action: paste },
          { label: t('menu.selectAll'), shortcut: 'Ctrl+A', action: () => setSelectedIds(visibleIds()), disabled: !items.length },
          { sep: true },
          { label: t('ws.fitTip'), shortcut: 'Ctrl+0', action: () => zoom('fit') },
          { label: t('zoom.objects'), shortcut: 'F', action: () => zoom('objects'), disabled: !items.length },
          { label: t('tb.preview'), shortcut: 'Alt+Shift+P', checked: showPreview, action: () => setShowPreview((v) => !v) },
          { label: t('pv.open'), shortcut: 'Alt+P', action: openPreview, disabled: !items.length },
          ...(canMove ? [{ sep: true } as MenuItem, { label: t('mv.click'), shortcut: 'Alt+L', action: pickGoto }] : []),
        ];

  const shortcutGroups: { title: string; rows: [string, string][] }[] = [
    {
      title: t('menu.file'),
      rows: [
        ['Ctrl+N', t('menu.new')],
        ['Ctrl+O', t('menu.open')],
        ['Ctrl+S', t('menu.save')],
        ['Ctrl+Shift+S', t('menu.saveAs')],
        ['Ctrl+I', t('menu.import')],
      ],
    },
    {
      title: t('menu.edit'),
      rows: [
        ['Ctrl+Z', t('menu.undo')],
        ['Ctrl+Shift+Z · Ctrl+Y', t('menu.redo')],
        ['Ctrl+X / C / V', `${t('menu.cut')} / ${t('menu.copy')} / ${t('menu.paste')}`],
        ['Ctrl+D', t('menu.duplicate')],
        ['Del', t('menu.delete')],
        ['Ctrl+A', t('menu.selectAll')],
        ['Ctrl+Shift+I', t('menu.invert')],
        [t('keys.arrows'), t('keys.nudge')],
      ],
    },
    {
      title: t('menu.arrange'),
      rows: [
        ['Ctrl+G', t('menu.group')],
        ['Ctrl+U · Ctrl+Shift+G', t('menu.ungroup')],
        ['Ctrl+Shift+H', t('prop.flipH')],
        ['Ctrl+Shift+V', t('prop.flipV')],
      ],
    },
    {
      title: t('menu.tools'),
      rows: [
        ['V · Esc', t('tool.select')],
        ['N · Ctrl+`', t('tool.node')],
        ['L · Ctrl+L', t('tool.line')],
        ['R · Ctrl+R', t('tool.rect')],
        ['E · Ctrl+E', t('tool.ellipse')],
        ['P', t('tool.polygon')],
        ['T · Ctrl+T', t('tool.text')],
        ['Ctrl+K', t('tool.trim')],
        ['Ctrl+Alt+V', t('menu.pasteInPlace')],
        ['Alt+B', t('brk.menu')],
        ['Alt+M', t('tool.measure')],
        ['Alt+O', t('ofs.title')],
      ],
    },
    {
      title: t('menu.view'),
      rows: [
        ['Alt+P', t('pv.open')],
        ['Alt+Shift+P', t('tb.preview')],
        ['Ctrl+= / Ctrl+−', `${t('zoom.in')} / ${t('zoom.out')}`],
        ['Ctrl+0', t('ws.fitTip')],
        ['F', t('zoom.objects')],
        [t('keys.wheel'), t('keys.zoomCursor')],
        [t('keys.pan'), t('keys.panWhat')],
        [t('keys.rightClick'), t('keys.rightClickWhat')],
      ],
    },
    {
      title: t('menu.laser'),
      rows: [
        ['Pause', `${t('tb.pause')} / ${t('tb.resume')}`],
        ['Ctrl+Break', t('tb.stop')],
        [t('keys.numpad'), t('keys.jog')],
        ['Alt+←↑→↓', t('keys.jog')],
        ['Alt+L', t('mv.click')],
        ['Ctrl+Shift+1…9', t('mac.title')],
        ['F1', t('keys.title')],
      ],
    },
  ];

  const customRows = Object.entries(shortcuts).map(([key, combo]) => [combo, t(key as Key)] as [string, string]);
  if (customRows.length) shortcutGroups.push({ title: t('keys.customGroup'), rows: customRows });

  const selB = hasSel ? selBounds(selItems) : null;

  return (
    <div className="app">
      {dragOver && (
        <div className="drop-overlay">
          <div>{t('drop.hint')}</div>
        </div>
      )}
      <MenuBar
        menus={menus}
        right={
          <>
            {updBadge && (
              <button className={`upd-badge ${upd!.status}`} onClick={() => setUpdOpen(true)} title={t('up.title')}>
                {upd!.status === 'ready' ? `↻ ${t('up.badgeReady')}` : upd!.status === 'downloading' ? `⤓ ${Math.round(upd!.percent ?? 0)}%` : `⬆ ${t('up.badge', { v: upd!.version ?? '' })}`}
              </button>
            )}
            <button className="kofi-btn" onClick={openKofi} title={t('help.kofiTip')}>
              ☕ {t('help.kofiShort')}
            </button>
            <span className="brand">⚡ {t('app.name')}</span>
            <select className="lang" value={lang} title={t('lang.label')} onChange={(e) => setLang(e.target.value as Lang)}>
              {LANGS.map((l) => (
                <option key={l.id} value={l.id}>
                  🌐 {l.name}
                </option>
              ))}
            </select>
          </>
        }
      />
      <header className="toolbar">
        <button onClick={newProject} title={`${t('menu.new')} (Ctrl+N)`}>
          🗋
        </button>
        <button onClick={openProject} title={`${t('tb.openTip')} (Ctrl+O)`}>
          📁 <span className="lbl">{t('tb.open')}</span>
        </button>
        <button onClick={() => saveProject(false)} disabled={!items.length} title={`${t('tb.saveTip')} (Ctrl+S)`}>
          💾 <span className="lbl">{t('tb.save')}</span>
        </button>
        <button onClick={() => importFiles()} title={`${t('tb.importTip')} (Ctrl+I)`}>
          📥 {t('tb.import')}
        </button>
        <button onClick={() => setLibDlg({})} title={t('tb.libraryTip')}>
          📚 <span className="lbl">{t('tb.library')}</span>
        </button>
        <button onClick={() => setTestOpen(true)} title={t('tb.testTip')}>
          🧪 <span className="lbl">{t('tb.test')}</span>
        </button>
        <span className="sep" />
        <button onClick={hist.undo} disabled={!hist.canUndo} title={`${t('tb.undo')} (Ctrl+Z)`}>↶</button>
        <button onClick={hist.redo} disabled={!hist.canRedo} title={`${t('tb.redo')} (Ctrl+Shift+Z)`}>↷</button>
        <button onClick={duplicateSelected} disabled={!selItems.length} title={`${t('tb.duplicate')} (Ctrl+D)`}>⧉</button>
        <button onClick={deleteSelected} disabled={!selItems.length} title={`${t('tb.delete')} (Del)`}>🗑</button>
        <span className="sep" />
        <label className="chk" title="Alt+P">
          <input type="checkbox" checked={showPreview} onChange={(e) => setShowPreview(e.target.checked)} /> {t('tb.preview')}
        </label>
        {job && <span className="muted">{t('tb.estimate', { time: fmtTime(job.seconds), n: job.lines.length })}</span>}
        <span className="spacer" />
        <button onClick={() => setMachineOpen(true)} title={t('ms.open')}>
          ⚙
        </button>
        <button onClick={exportGcode} disabled={!items.length} title={t('tb.export')}>
          ⤓ <span className="lbl">{t('tb.export')}</span>
        </button>
        <button onClick={openPreview} disabled={!items.length} title={`${t('pv.openTip')} (Alt+P)`}>
          👁 <span className="lbl">{t('pv.short')}</span>
        </button>
        <button className="warn" onClick={() => runFrame(false)} disabled={!g.connected || running || !items.length} title={t('tb.frameTip')}>
          ⬚ {t('tb.frame')}
        </button>
        <button className="warn" onClick={() => runFrame(true)} disabled={!g.connected || running || !items.length} title={t('tb.frameHullTip')}>
          ⬠
        </button>
        <button
          className={`beam-toggle ${machine.frameBeam ? 'on' : ''}`}
          onClick={() => setMachine({ ...machine, frameBeam: !machine.frameBeam, framePower: machine.framePower > 0 ? machine.framePower : 1 })}
          title={machine.frameBeam ? t('tb.frameBeamOn', { power: machine.framePower }) : t('tb.frameBeamOff')}
        >
          {machine.frameBeam ? '🔆' : '🌑'}
        </button>
        {framing && (
          <button className="warn" onClick={stopFrame} title={t('frame.stopTip')}>
            ⏹ {t('frame.stop')}
          </button>
        )}
        <button className="go" onClick={startJob} disabled={!g.connected || running || !items.length || framing}>
          ▶ {t('tb.start')}
        </button>
        {repeatInfo && (
          <span className="repeat-badge" title={t('rep.badgeTip')}>
            ↻ {repeatInfo.n}/{repeatInfo.total}
            <button className="tiny" style={{ float: 'none' }} onClick={cancelRepeat} title={t('rep.cancelTip')}>
              ✕
            </button>
          </span>
        )}
        {running && !paused && (
          <button onClick={() => window.laser.pause()} title="Pause">
            ⏸ {t('tb.pause')}
          </button>
        )}
        {paused && (
          <button onClick={() => window.laser.resume()} title="Pause">
            ⏵ {t('tb.resume')}
          </button>
        )}
        <button className="stop" onClick={() => window.laser.abort()} disabled={!g.connected}>
          ■ {g.stopping ? t('tb.stopping') : t('tb.stop')}
        </button>
        {staleOrigin && !running && g.connected && Math.abs(g.wco.current.x - staleOrigin.x) < 0.01 && Math.abs(g.wco.current.y - staleOrigin.y) < 0.01 && (
          <span className="return-offer" title={t('origin.staleTip', { x: staleOrigin.x.toFixed(1), y: staleOrigin.y.toFixed(1) })}>
            <span className="muted">⚠ {t('origin.stale', { x: staleOrigin.x.toFixed(1), y: staleOrigin.y.toFixed(1) })}</span>
            <button onClick={clearOrigin} disabled={g.stopping} title={t('origin.staleTip', { x: staleOrigin.x.toFixed(1), y: staleOrigin.y.toFixed(1) })}>
              {t('origin.clear')}
            </button>
            <button className="tiny" onClick={() => setStaleOrigin(null)} title={t('stop.dismiss')}>
              ✕
            </button>
          </span>
        )}
        {lostJob && !returnOffer && !running && g.connected && (
          <span className="return-offer" title={t('lost.tip')}>
            <span className="muted">⚠ {t('lost.banner', { p: Math.round((lostJob.acked / Math.max(1, lostJob.total)) * 100) })}</span>
            <button onClick={openResume} disabled={g.stopping || !lastRun.current} title={t('lost.tip')}>
              ⏭ {t('stop.resumeBtn')}
            </button>
            <button className="tiny" onClick={() => setLostJob(null)} title={t('stop.dismiss')}>
              ✕
            </button>
          </span>
        )}
        {returnOffer && !running && g.connected && (
          <span className="return-offer">
            <button onClick={returnToStart} disabled={g.stopping} title={t('stop.returnTip')}>
              ⌂ {t('stop.returnBtn')}
            </button>
            <button onClick={openResume} disabled={g.stopping || !lastRun.current} title={t('stop.resumeTip')}>
              ⏭ {t('stop.resumeBtn')}
            </button>
            <button className="tiny" onClick={() => setReturnOffer(null)} title={t('stop.dismiss')}>
              ✕
            </button>
          </span>
        )}
      </header>

      <main className="main">
        <ToolBar tool={tool} setTool={setTool} sides={sides} setSides={setSides} star={star} setStar={setStar} />
        <div className="design">
          <PropertyBar sel={selItems} b={selB} act={propActions} />
          <Workspace
            bedW={machine.bedW}
            bedH={machine.bedH}
            items={items}
            layers={layers}
            selectedIds={selectedIds}
            tool={tool}
            polygonSides={sides}
            polygonStar={star ? 0.5 : undefined}
            snapObjects={snapObjects}
            wireframe={wireframe}
            activeLayer={activeLayer}
            onSelect={setSelectedIds}
            openGroup={openGroup}
            onOpenGroup={setOpenGroup}
            onBeginEdit={hist.checkpoint}
            onLive={liveItems}
            onCommit={setItems}
            onCreate={createDrawn}
            onTextAt={(pt) => setTextAt(pt)}
            onToolDone={() => setTool('select')}
            onEditItem={editItem}
            onContextMenu={(x, y) => setCtxMenu({ x, y })}
            onCursor={(pt, info) => cursorBus.set(pt, info)}
            laserPos={g.connected ? g.status.wpos : null}
            userOrigin={originMode === 'user' ? userOrigin : null}
            onGoto={(pt) => goTo(+pt.x.toFixed(2), +pt.y.toFixed(2))}
            jobFrame={(originMode !== 'absolute' || runSelected) && activeItems(jobItems, layers).length ? jobBounds(activeItems(jobItems, layers), jobOpt) : null}
            preview={job?.preview ?? null}
          />
          <Palette layers={layers} activeId={activeLayerId} onPick={pickColor} onTool={pickToolLayer} />
        </div>
        <aside className="side" ref={sideRef}>
          <div className="side-top" style={{ flex: `0 0 ${split * 100}%` }}>
            <TabArea
              id="top"
              active={topTab}
              onActive={setTopTab}
              tabs={[
                ...(align
                  ? [
                      {
                        id: 'align',
                        label: `⌖ ${t('pc.tab')}`,
                        content: (
                          <AlignPanel
                            marks={found.marks}
                            tooMany={'tooMany' in found && !!found.tooMany}
                            canUseSelection={selItems.length === 2 || selItems.length === 3}
                            useSelection={() => setAlignIds(selItems.map((i) => i.id))}
                            rec={alignRec}
                            current={Math.min(align.current, Math.max(0, found.marks.length - 1))}
                            canMove={canMove}
                            busy={!!align.busy}
                            goMark={goMark}
                            beamOn={beamOn}
                            beam={beam}
                            record={recordMark}
                            restart={() => (setAlignIds(null), setAlign(NO_ALIGN))}
                            out={alignOut}
                            info={aligned?.info ?? null}
                            noFit={alignFull && !aligned}
                            area={aligned?.area ?? null}
                            outside={!!aligned?.outside}
                            machine={machine}
                            setReach={(r) => setMachine({ ...machine, ...r })}
                            apply={applyAlign}
                            done={!!align.done}
                            close={closeAlign}
                          />
                        ),
                      },
                    ]
                  : []),
                {
                  id: 'layers',
                  label: t('side.layers'),
                  content: (
                    <LayersTable
                      layers={layers}
                      counts={layerCounts}
                      activeId={activeLayerId}
                      setActive={setActiveLayerId}
                      patch={patchLayer}
                      setAll={setAllLayers}
                      reset={() => setLayers((cur) => [...defaultLayers(), ...cur.filter((l) => !['cut', 'score', 'fill', 'image'].includes(l.id))])}
                      add={addLayer}
                      remove={removeLayer}
                      move={moveLayer}
                      openSettings={(id) => setCutDlg(id)}
                      selectObjects={selectLayerObjects}
                      airAssist={!!machine.airAssist}
                    />
                  ),
                },
                {
                  id: 'object',
                  label: (
                    <>
                      {t('side.object')}
                      {hasSel && <span className="tab-count">{selItems.length}</span>}
                    </>
                  ),
                  content: selected ? (
                    <ItemPanel
                      item={selected}
                      layers={layers}
                      patch={(p) => patchItem(selected.id, p)}
                      onTrace={traceSelected}
                      onSavePreset={savePresetFromItem}
                      onEditText={editItem}
                      onEditNodes={(it) => (setSelectedIds([it.id]), setTool('node'))}
                      onSaveScanOffset={saveScanOffset}
                    />
                  ) : (
                    <div className="panel muted">{selItems.length > 1 ? t('side.multi', { n: selItems.length }) : t('side.noObject')}</div>
                  ),
                },
              ]}
            />
          </div>
          <div className="side-split" onMouseDown={startSplit} title={t('side.splitTip')} />
          <div className="side-bottom">
            <TabArea
              id="bottom"
              active={bottomTab}
              onActive={setBottomTab}
              tabs={[
                {
                  id: 'laser',
                  label: (
                    <>
                      <span className={`dot ${g.connected ? 'on' : ''}`} /> {t('side.laser')}
                    </>
                  ),
                  content: (
                    <>
                      <ConnectionPanel g={g} machine={machine} setMachine={setMachine} locked={running} />
                      <JobPanel
                        originMode={originMode}
                        setOriginMode={setOriginMode}
                        anchor={anchor}
                        setAnchor={setAnchor}
                        userOrigin={userOrigin}
                        setUserOrigin={setUserOrigin}
                        headPos={g.connected ? g.status.wpos : null}
                        finish={finish}
                        setFinish={setFinish}
                        runSelected={runSelected}
                        setRunSelected={setRunSelected}
                        selCount={selItems.length}
                        machine={machine}
                        openSettings={() => setMachineOpen(true)}
                        onPreview={openPreview}
                        openOptimize={() => setOptOpen(true)}
                        openGrbl={() => setGsOpen(true)}
                        repeat={repeat}
                        setRepeat={setRepeat}
                        jobCount={jobCount}
                        resetJobCount={() => confirm(t('rep.resetConfirm')) && setJobCount(0)}
                        frameLoop={frameLoop}
                        setFrameLoop={setFrameLoop}
                      />
                    </>
                  ),
                },
                {
                  id: 'move',
                  label: t('side.move'),
                  content: (
                    <>
                    {!align && (
                      <div className="panel">
                        <button onClick={openAlign}>⌖ {t('pc.title')}</button>
                      </div>
                    )}
                    <JogPanel
                      g={g}
                      jog={jog}
                      disabled={!canMove}
                      sMax={machine.sMax}
                      firePower={machine.firePower ?? 3}
                      fireMaxS={clampFireMax(machine.fireMaxS ?? 60)}
                      step={jogStep}
                      setStep={setJogStep}
                      feed={jogFeed}
                      setFeed={setJogFeed}
                      goTo={goTo}
                      positions={positions}
                      setPositions={setPositions}
                      pickOnCanvas={pickGoto}
                      picking={tool === 'goto'}
                      jogHold={jogHold}
                      jogCancel={jogCancel}
                    />
                    <MacroPanel macros={macros} disabled={!canMove} run={runMacro} edit={() => setMacroOpen(true)} />
                    </>
                  ),
                },
                { id: 'console', label: t('side.console'), content: <ConsolePanel g={g} locked={running} /> },
              ]}
            />
          </div>
        </aside>
      </main>

      {ctxMenu && <PopupMenu items={canvasMenu()} x={ctxMenu.x} y={ctxMenu.y} onClose={() => setCtxMenu(null)} />}

      {cutDlg && (
        <CutSettingsDialog
          layers={layers}
          initial={cutDlg}
          patch={patchLayer}
          airAssist={!!machine.airAssist}
          fromLib={(l) => setLibDlg({ target: l })}
          toLib={(l) => setLibDlg({ draft: presetFromLayer(l, { machine: machine.name, laser: machine.laser }) })}
          saveColorDefault={saveColorDefault}
          hasColorDefault={(c) => !!colorDefaults[c.toLowerCase()]}
          items={items}
          onClose={() => setCutDlg(null)}
        />
      )}
      {gsOpen && <GrblSettingsDialog demo={gsDemo} connected={g.connected} busy={running || g.stopping} send={(l) => g.send(l)} onClose={() => setGsOpen(false)} />}
      {optOpen && <OptimizeDialog value={optimize} onChange={setOptimize} onClose={() => setOptOpen(false)} />}
      {macroOpen && <MacroDialog macros={macros} onChange={setMacros} onClose={() => setMacroOpen(false)} />}
      {askRun && (
        <ChecklistDialog
          message={askRun.message}
          items={askRun.items}
          onOk={() => (askRun.resolve(true), setAskRun(null))}
          onCancel={() => (askRun.resolve(false), setAskRun(null))}
        />
      )}
      {machineOpen && (
        <MachineDialog
          machine={machine}
          setMachine={setMachine}
          onClose={() => setMachineOpen(false)}
          send={(l) => g.send(l)}
          canMove={canMove}
          machines={machines}
          onSwitch={switchMachine}
          onDelete={deleteMachine}
          onAdd={() => (setMachineOpen(false), setSetup('add'))}
          connected={g.connected}
          locked={running || g.stopping}
        />
      )}
      {updOpen && upd && (
        <UpdateDialog
          s={upd}
          busy={running || g.stopping}
          auto={updAuto}
          setAuto={setUpdAuto}
          onCheck={checkUpdate}
          onDownload={() => window.laser.downloadUpdate()}
          onInstall={installUpdate}
          onSkip={() => (setUpdSkip(upd.version ?? ''), setUpdOpen(false))}
          onClose={() => setUpdOpen(false)}
        />
      )}
      {setup && <SetupWizard mode={setup} g={g} locked={running || g.stopping} onDone={setupDone} />}
      {laserDlg === 'center' && (
        <CenterFinderDialog
          laserPos={g.connected ? g.status.wpos : null}
          goTo={(p) => goTo(+p.x.toFixed(2), +p.y.toFixed(2))}
          setOrigin={(p) => (setUserOrigin({ x: +p.x.toFixed(2), y: +p.y.toFixed(2) }), setOriginMode('user'), g.push(t('cf.originSet', { x: p.x.toFixed(2), y: p.y.toFixed(2) })))}
          onClose={() => setLaserDlg(null)}
        />
      )}
      {laserDlg === 'interval' && <IntervalTestDialog onCreate={createIntervalTest} onClose={() => setLaserDlg(null)} />}
      {laserDlg === 'keys' && <KeysDialog commands={menuCommands()} bindings={shortcuts} setBindings={setShortcuts} onClose={() => setLaserDlg(null)} />}
      {keysOpen && <ShortcutsDialog groups={shortcutGroups} onClose={() => setKeysOpen(false)} />}
      {toolDlg === 'offset' && <OffsetDialog onOk={offsetSelected} onClose={() => setToolDlg(null)} />}
      {toolDlg === 'grid' && selB && <GridArrayDialog size={{ w: selB.maxX - selB.minX, h: selB.maxY - selB.minY }} onOk={gridArraySelected} onClose={() => setToolDlg(null)} />}
      {toolDlg === 'circ' && selB && <CircularArrayDialog center={{ x: (selB.minX + selB.maxX) / 2, y: (selB.minY + selB.maxY) / 2 }} onOk={circularArraySelected} onClose={() => setToolDlg(null)} />}
      {designDlg === 'fillet' && <FilletDialog onOk={(r) => (filletSelected(r), setDesignDlg(null))} onClose={() => setDesignDlg(null)} />}
      {designDlg === 'smaller' && <SmallerDialog onOk={(v) => (selectFound(smallerIds(visibleItems(), v)), setDesignDlg(null))} onClose={() => setDesignDlg(null)} />}
      {designDlg === 'qr' && <QrDialog layers={layers} onOk={addQr} onClose={() => setDesignDlg(null)} />}
      {designDlg === 'vars' && <VarTextDialog vars={vars} setVars={setVars} onClose={() => setDesignDlg(null)} />}
      {textPath && <TextPathDialog onApply={applyTextPath} onClose={() => setTextPath(null)} />}
      {toolDlg === 'close' && <ClosePathsDialog onOk={closePathsSelected} onClose={() => setToolDlg(null)} />}
      {previewDlg && (
        <PreviewDialog
          lines={previewDlg.lines}
          start={previewDlg.start}
          initialLine={previewDlg.initialLine}
          travelSpeed={machine.travelSpeed}
          sMax={machine.sMax}
          bedW={machine.bedW}
          bedH={machine.bedH}
          canRun={canMove}
          file={previewDlg.file}
          onRunFile={previewDlg.file ? () => runFile(previewDlg.file!, previewDlg.lines) : undefined}
          onRunFrom={(line, sim) => runFrom(previewDlg.lines, previewDlg.start, line, sim.lines.length, previewDlg.afterLoss)}
          onClose={() => setPreviewDlg(null)}
        />
      )}

      {textAt && (
        <TextDialog
          layers={layers}
          defaultLayerId={activeLayer.mode !== 'image' ? activeLayer.id : undefined}
          onClose={() => setTextAt(null)}
          onOk={async (spec) => {
            try {
              await addText(spec, textAt);
              setTextAt(null);
              setTool('select');
            } catch (e) {
              alert(errorText(e));
            }
          }}
        />
      )}

      {textEdit?.text && (
        <TextDialog
          layers={layers}
          initial={{ ...textEdit.text, layerId: textEdit.layerId }}
          onClose={() => setTextEdit(null)}
          onOk={async (spec) => {
            try {
              await updateText(textEdit, spec);
              setTextEdit(null);
            } catch (e) {
              alert(errorText(e));
            }
          }}
        />
      )}

      {libDlg && (
        <MaterialLibrary
          presets={presets}
          setPresets={setPresets}
          machine={{ name: machine.name, laser: machine.laser }}
          target={libDlg.target}
          onApply={libDlg.target ? (pr) => applyPreset(libDlg.target!.id, pr) : undefined}
          draft={libDlg.draft}
          onClose={() => setLibDlg(null)}
          log={g.push}
        />
      )}

      {testOpen && <TestGridDialog onClose={() => setTestOpen(false)} onCreate={createTestGrid} />}
      {nestOpen && <NestDialog hasRect={selItems.some((i) => i.shape?.type === 'rect')} onClose={() => setNestOpen(false)} plan={nestPlan} apply={applyNest} />}

      <footer className="status">
        <CursorReadout />
        <span className="st-sel">
          {selB
            ? t('st.selection', { n: selItems.length, w: (selB.maxX - selB.minX).toFixed(2), h: (selB.maxY - selB.minY).toFixed(2), x: selB.minX.toFixed(2), y: selB.minY.toFixed(2) })
            : t('st.noSelection', { n: items.length })}
        </span>
        {g.progress && g.progress.total > 0 && (
          <span className={`job-progress job-${g.progress.state}`} title={t('prog.tip', { done: g.progress.acked, total: g.progress.total })}>
            <b>{t(`job.state.${g.progress.state}` as Key)}</b>
            <span className="bar">
              <span style={{ width: `${Math.round((timing?.frac ?? g.progress.acked / g.progress.total) * 100)}%` }} />
            </span>
            <b>{Math.round((timing?.frac ?? g.progress.acked / g.progress.total) * 100)}%</b>
            {c.start > 0 && <span>{t('prog.elapsed', { t: clock(elapsedS) })}</span>}
            {running && timing && <span>{t('prog.remaining', { t: clock(timing.remainingS) })}</span>}
            {g.progress.errors > 0 && <span>{t('status.errors', { n: g.progress.errors })}</span>}
          </span>
        )}
        {busy && <span>{busy}</span>}
        {ovDemo && <OverrideBar ov={ovDemo} disabled={false} />}
        {g.connected && (running || (g.status.ov && (g.status.ov.feed !== 100 || g.status.ov.power !== 100))) && <OverrideBar ov={g.status.ov} disabled={g.stopping} />}
        <span className="spacer" />
        <span className="st-machine" title={t('st.machineTip')}>
          <span className={`dot ${g.connected ? 'on' : ''}`} /> {g.connected ? g.status.state : t('status.disconnected')}
          {g.connected && ` · X ${g.status.wpos.x.toFixed(2)}  Y ${g.status.wpos.y.toFixed(2)}`}
        </span>
        {rotaryOf(machine).enabled && (
          <span className="rotary-badge" title={t('rot.badgeTip')}>
            ⟳ {t('rot.badge')}
          </span>
        )}
        {g.connected && <AirBadge air={g.status.air} />}
        <span className="muted">{g.version}</span>
      </footer>
    </div>
  );
}
