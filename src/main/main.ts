import { app, BrowserWindow, ipcMain, dialog, Menu, net, powerSaveBlocker, shell } from 'electron';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GrblConnection } from './grbl';
import { listPorts, openSerial } from './serialTransport';
import { epsToPdf, listFonts, readFont, type FontEntry } from './system';
import { REPO, setupUpdater } from './updater';

let win: BrowserWindow | null = null;

/**
 * While a machine is connected the computer must not go to sleep: sleep cuts the USB
 * connection, and a job running at that moment is lost halfway.
 */
let sleepBlock: number | null = null;
function keepAwake(on: boolean) {
  if (on && sleepBlock === null) sleepBlock = powerSaveBlocker.start('prevent-app-suspension');
  if (!on && sleepBlock !== null) {
    powerSaveBlocker.stop(sleepBlock);
    sleepBlock = null;
  }
}

// LASER_PROFILE=<folder>: run with a separate settings profile (clean first-run state for tests/screenshots)
if (process.env.LASER_PROFILE) app.setPath('userData', path.resolve(process.env.LASER_PROFILE));
// Keep settings, the material library and autosave in the same folder for the installed app
// and development builds (Electron would otherwise name it after productName)
else app.setPath('userData', path.join(app.getPath('appData'), 'craftlover-grbl'));

const grbl = new GrblConnection(
  {
    onLine: (line) => win?.webContents.send('grbl:line', line),
    onProgress: (p) => win?.webContents.send('grbl:progress', p),
    onClose: () => {
      keepAwake(false);
      win?.webContents.send('grbl:closed');
    },
    onFire: (on) => win?.webContents.send('grbl:fire', { on }),
    onStopping: (on) => win?.webContents.send('grbl:stopping', { on }),
  },
  { open: openSerial },
);

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'CraftLover GRBL',
    backgroundColor: '#1b1d22',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Snapshot mode: keep painting even when the window is covered
      backgroundThrottling: !process.env.LASER_SNAPSHOT,
    },
  });
  win.setMenuBarVisibility(false);
  // The app draws its own menu bar. Electron's default menu would take Ctrl+R (reload),
  // Ctrl+Shift+I (dev tools) and the zoom keys away from the app's shortcuts: keep only F12.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Dev', submenu: [{ role: 'toggleDevTools', accelerator: 'F12' }] }]));
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) win.loadURL(devUrl);
  // LASER_CONFIRM=1 (snapshot tests only): answer every confirm() dialog with "yes"
  else win.loadFile(path.join(__dirname, '../renderer/index.html'), process.env.LASER_SNAPSHOT && process.env.LASER_CONFIRM ? { query: { autoconfirm: '1' } } : undefined);
  win.on('closed', () => (win = null));

  // Automated test: LASER_SNAPSHOT=path.png → capture a screenshot after loading, then quit
  const snap = process.env.LASER_SNAPSHOT;
  if (snap) {
    win.webContents.on('console-message', (e: any) => console.log('[renderer]', e.message ?? e));
    win.webContents.on('did-finish-load', () =>
      setTimeout(async () => {
        const demo = (process.env.LASER_DEMO ?? '').split(';').filter(Boolean);
        if (demo.length) {
          const files = await Promise.all(demo.map(async (p) => ({ name: path.basename(p), b64: (await readFile(p)).toString('base64') })));
          await win!.webContents.executeJavaScript(`window.__laserImport(${JSON.stringify(files)})`);
          if (process.env.LASER_COPIES) await win!.webContents.executeJavaScript(`window.__laserSetCopies(${process.env.LASER_COPIES})`);
          await new Promise((r) => setTimeout(r, 1500));
          // LASER_ACTIONS='[["select",0],["rotate",90]]' → run the scripted test actions in order
          for (const a of JSON.parse(process.env.LASER_ACTIONS ?? '[]') as unknown[][]) {
            const res = await win!.webContents.executeJavaScript(`window.__laserAction(...${JSON.stringify(a)})`);
            console.log('[action]', JSON.stringify(a), '→', typeof res === 'string' ? '\n' + res : JSON.stringify(res));
            await new Promise((r) => setTimeout(r, 400));
          }
          if (process.env.LASER_GCODE_OUT)
            await writeFile(process.env.LASER_GCODE_OUT, await win!.webContents.executeJavaScript('window.__laserGcode()'));
        }
        win!.webContents.invalidate();
        await new Promise((r) => setTimeout(r, 300));
        const img = await win!.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
        await writeFile(snap, img.toPNG());
        app.quit();
      }, 2500),
    );
  }
}

ipcMain.handle('serial:list', () => listPorts());
ipcMain.handle('serial:open', async (_e, p: string, baud: number) => {
  await grbl.open(p, baud);
  keepAwake(true);
});
ipcMain.handle('serial:close', () => {
  grbl.close();
  keepAwake(false);
});
ipcMain.handle('grbl:send', (_e, lines: string[]) => grbl.send(lines));
ipcMain.handle('grbl:realtime', (_e, b: number | string) => grbl.realtime(b));
ipcMain.handle('grbl:run', (_e, lines: string[]) => grbl.runJob(lines));
ipcMain.handle('grbl:pause', () => grbl.pause());
ipcMain.handle('grbl:waitIdle', () => grbl.waitIdle());
ipcMain.handle('grbl:resume', () => grbl.resume());
ipcMain.handle('grbl:abort', () => grbl.abort());
// Pre-start check: current machine state and fresh $-settings (refused while a job runs)
ipcMain.handle('grbl:check', async () => {
  // Ask for a fresh status report so the state is current
  grbl.realtime('?');
  const settings = await grbl.readSettings();
  await new Promise((r) => setTimeout(r, 300));
  return { state: grbl.machineState, settings, jobActive: grbl.jobActive, homed: grbl.homed };
});
// Positioning beam (Fire): stays on until switched off; turned off before jobs, on STOP and disconnect
ipcMain.handle('grbl:readSettings', () => grbl.readSettings());
ipcMain.handle('grbl:fire', (_e, on: boolean, s: number, maxS = 0) => (on ? grbl.fire(s, maxS * 1000) : grbl.fireOff()));

// Native dialog labels follow the language chosen in the UI
const DIALOG_TEXT = {
  en: { graphics: 'Graphics & vectors', all: 'All files', project: 'CraftLover GRBL project', library: 'Material library' },
  vi: { graphics: 'Hình & vector', all: 'Tất cả', project: 'Dự án CraftLover GRBL', library: 'Thư viện vật liệu' },
  es: { graphics: 'Gráficos y vectores', all: 'Todos los archivos', project: 'Proyecto CraftLover GRBL', library: 'Biblioteca de materiales' },
  de: { graphics: 'Grafiken & Vektoren', all: 'Alle Dateien', project: 'CraftLover GRBL-Projekt', library: 'Materialbibliothek' },
} as const;
let uiLang: keyof typeof DIALOG_TEXT = 'en';
const dt = () => DIALOG_TEXT[uiLang];
ipcMain.handle('app:setLang', (_e, l: string) => {
  if (l in DIALOG_TEXT) uiLang = l as keyof typeof DIALOG_TEXT;
});

// ---------- Last folder per kind of file: every Open/Save dialog starts where the last one of
// its kind was used (import, projects, G-code, exports …), also after restarting ----------
const dirsFile = () => path.join(app.getPath('userData'), 'dirs.json');
let dirs: Record<string, string> | null = null;
async function lastDir(kind: string): Promise<string | undefined> {
  if (!dirs) {
    try {
      const v = JSON.parse(await readFile(dirsFile(), 'utf8'));
      dirs = v && typeof v === 'object' ? v : {};
    } catch {
      dirs = {};
    }
  }
  const d = dirs![kind];
  if (typeof d !== 'string') return undefined;
  try {
    return (await stat(d)).isDirectory() ? d : undefined;
  } catch {
    return undefined;
  }
}
async function rememberDir(kind: string, file: string) {
  await lastDir(kind);
  dirs![kind] = path.dirname(file);
  await writeFile(dirsFile(), JSON.stringify(dirs), 'utf8').catch(() => {});
}
/** Save dialog default: the suggested name inside the last folder of that kind */
async function saveAt(kind: string, name: string) {
  const d = await lastDir(kind);
  return d && !path.isAbsolute(name) ? path.join(d, name) : name;
}

const IMPORT_EXT = ['svg', 'dxf', 'png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp', 'pdf', 'eps', 'ai'];
ipcMain.handle('file:open', async () => {
  const r = await dialog.showOpenDialog(win!, {
    defaultPath: await lastDir('import'),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: dt().graphics, extensions: IMPORT_EXT },
      { name: dt().all, extensions: ['*'] },
    ],
  });
  if (r.canceled) return [];
  if (r.filePaths[0]) await rememberDir('import', r.filePaths[0]);
  return Promise.all(
    r.filePaths.map(async (p) => ({ name: path.basename(p), data: new Uint8Array(await readFile(p)) })),
  );
});

const TEXT_FILTERS: Record<'gcode' | 'settings' | 'csv', Electron.FileFilter[]> = {
  gcode: [{ name: 'G-code', extensions: ['gcode', 'nc', 'gc', 'ngc', 'txt'] }],
  settings: [{ name: 'GRBL $$', extensions: ['txt', 'nc'] }],
  csv: [{ name: 'CSV', extensions: ['csv', 'txt', 'tsv'] }],
};

/** Open a G-code file (to run it) or a GRBL settings backup. Read only, at most 50 MB. */
ipcMain.handle('file:openText', async (_e, kind: 'gcode' | 'settings' | 'csv') => {
  const r = await dialog.showOpenDialog(win!, {
    defaultPath: await lastDir(kind),
    properties: ['openFile'],
    filters: [...(TEXT_FILTERS[kind] ?? TEXT_FILTERS.gcode), { name: dt().all, extensions: ['*'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  await rememberDir(kind, r.filePaths[0]);
  const st = await stat(r.filePaths[0]);
  if (st.size > 50 * 1024 * 1024) throw new Error('FILE_TOO_BIG');
  return { name: path.basename(r.filePaths[0]), text: await readFile(r.filePaths[0], 'utf8') };
});

const SAVE_FILTERS: Record<string, Electron.FileFilter[]> = {
  gcode: [{ name: 'G-code', extensions: ['gcode', 'nc'] }],
  settings: [{ name: 'GRBL $$', extensions: ['txt'] }],
  svg: [{ name: 'SVG', extensions: ['svg'] }],
  dxf: [{ name: 'DXF', extensions: ['dxf'] }],
  png: [{ name: 'PNG', extensions: ['png'] }],
};

ipcMain.handle('file:saveText', async (_e, defaultName: string, text: string, kind: 'gcode' | 'project' | 'settings' | 'svg' | 'dxf' = 'gcode') => {
  const dk = kind === 'svg' || kind === 'dxf' ? 'export' : kind;
  const r = await dialog.showSaveDialog(win!, {
    defaultPath: await saveAt(dk, defaultName),
    filters: kind === 'project' ? [{ name: dt().project, extensions: ['lzr'] }] : (SAVE_FILTERS[kind] ?? SAVE_FILTERS.gcode),
  });
  if (r.canceled || !r.filePath) return false;
  await rememberDir(dk, r.filePath);
  await writeFile(r.filePath, text, 'utf8');
  return true;
});

/** Other pages the app may open: the website and the Ko-fi page */
const OWN_LINKS = ['https://clgrbl.craftlover.shop', 'https://ko-fi.com/caftloverlab'];
// ---------- Updates (see updater.ts) ----------
setupUpdater(() => win, () => grbl.jobActive);
/** Open a link in the user's browser — only the project's own GitHub pages */
ipcMain.handle('app:openUrl', (_e, url: string) => {
  if (typeof url === 'string' && (url.startsWith(`https://github.com/${REPO}`) || OWN_LINKS.some((l) => url.startsWith(l)))) return shell.openExternal(url);
});

/** Save binary data (a processed image) via a Save dialog */
ipcMain.handle('file:saveBinary', async (_e, defaultName: string, data: Uint8Array, kind: 'png' = 'png') => {
  const r = await dialog.showSaveDialog(win!, { defaultPath: await saveAt('export', defaultName), filters: SAVE_FILTERS[kind] ?? SAVE_FILTERS.png });
  if (r.canceled || !r.filePath) return false;
  await rememberDir('export', r.filePath);
  await writeFile(r.filePath, data);
  return true;
});

// ---------- Projects: the main process remembers the current file, so "Save" (Ctrl+S)
// can only ever write to a file the user picked in a dialog ----------
let projectPath: string | null = null;
const atomicWrite = async (file: string, text: string) => {
  const tmp = file + '.tmp';
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, file);
};

// Recent projects: only files the user opened or saved through a dialog are remembered, and
// only those can be reopened from the list
const recentFile = () => path.join(app.getPath('userData'), 'recent.json');
const RECENT_MAX = 10;
async function readRecent(): Promise<string[]> {
  try {
    const v = JSON.parse(await readFile(recentFile(), 'utf8'));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}
async function addRecent(file: string) {
  const list = [file, ...(await readRecent()).filter((f) => f.toLowerCase() !== file.toLowerCase())].slice(0, RECENT_MAX);
  await atomicWrite(recentFile(), JSON.stringify(list)).catch(() => {});
}

ipcMain.handle('file:openProject', async () => {
  const r = await dialog.showOpenDialog(win!, { defaultPath: projectPath ? path.dirname(projectPath) : await lastDir('project'), properties: ['openFile'], filters: [{ name: dt().project, extensions: ['lzr'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return openProjectFile(r.filePaths[0]);
});
async function openProjectFile(file: string) {
  const text = await readFile(file, 'utf8');
  projectPath = file;
  await addRecent(file);
  await rememberDir('project', file);
  return { name: path.basename(file), text };
}
/** A project file dragged onto the window from Explorer (only .lzr files) */
ipcMain.handle('project:openDropped', async (_e, file: string) => {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.lzr') throw new Error('NOT_PROJECT');
  return openProjectFile(file);
});

/** Recent projects that still exist (newest first) */
ipcMain.handle('project:recent', async () => {
  const out: { name: string; path: string }[] = [];
  for (const f of await readRecent()) {
    try {
      await stat(f);
      out.push({ name: path.basename(f), path: f });
    } catch {
      /* moved or deleted */
    }
  }
  return out;
});
ipcMain.handle('project:openRecent', async (_e, file: string) => {
  const list = await readRecent();
  if (!list.includes(file)) throw new Error('NOT_RECENT');
  const text = await readFile(file, 'utf8');
  projectPath = file;
  await addRecent(file);
  return { name: path.basename(file), text };
});
ipcMain.handle('project:clearRecent', () => atomicWrite(recentFile(), '[]'));

/** Save the project: to the current file, or via a dialog for "Save as" / a new project. */
ipcMain.handle('project:save', async (_e, text: string, saveAs: boolean, defaultName: string) => {
  let file = saveAs ? null : projectPath;
  if (!file) {
    const r = await dialog.showSaveDialog(win!, { defaultPath: projectPath ?? (await saveAt('project', defaultName)), filters: [{ name: dt().project, extensions: ['lzr'] }] });
    if (r.canceled || !r.filePath) return null;
    file = r.filePath;
    await rememberDir('project', file);
  }
  await atomicWrite(file, text);
  projectPath = file;
  await addRecent(file);
  return { name: path.basename(file) };
});

ipcMain.handle('project:forget', () => {
  projectPath = null;
});

// ---------- Autosave / crash recovery ----------
const autosaveFile = () => path.join(app.getPath('userData'), 'autosave.lzr');
ipcMain.handle('autosave:write', (_e, text: string) => atomicWrite(autosaveFile(), text));
ipcMain.handle('autosave:read', async () => {
  try {
    const [text, st] = await Promise.all([readFile(autosaveFile(), 'utf8'), stat(autosaveFile())]);
    return { text, time: st.mtimeMs };
  } catch {
    return null;
  }
});
ipcMain.handle('autosave:clear', () => rm(autosaveFile(), { force: true }));

// ---------- Material library: stored as JSON in the app's user-data folder ----------
const libraryFile = () => path.join(app.getPath('userData'), 'materials.json');
ipcMain.handle('library:load', async () => {
  try {
    return JSON.parse(await readFile(libraryFile(), 'utf8'));
  } catch {
    return null; // first run: the renderer seeds the built-in presets
  }
});
ipcMain.handle('library:save', async (_e, presets: unknown) => {
  // Write to a temp file first so a crash never leaves a half-written library
  const tmp = libraryFile() + '.tmp';
  await writeFile(tmp, JSON.stringify(presets, null, 2), 'utf8');
  await rename(tmp, libraryFile());
});
ipcMain.handle('library:export', async (_e, text: string) => {
  const r = await dialog.showSaveDialog(win!, { defaultPath: await saveAt('library', 'materials.json'), filters: [{ name: dt().library, extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return false;
  await rememberDir('library', r.filePath);
  await writeFile(r.filePath, text, 'utf8');
  return true;
});
ipcMain.handle('library:import', async () => {
  const r = await dialog.showOpenDialog(win!, { defaultPath: await lastDir('library'), properties: ['openFile'], filters: [{ name: dt().library, extensions: ['json'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  await rememberDir('library', r.filePaths[0]);
  return readFile(r.filePaths[0], 'utf8');
});

ipcMain.handle('convert:eps', (_e, data: Uint8Array) => epsToPdf(data));

let fonts: FontEntry[] = [];
ipcMain.handle('font:list', async () => (fonts = await listFonts()));
ipcMain.handle('font:read', (_e, file: string) => readFont(file, fonts));

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  grbl.close();
  app.quit();
});
