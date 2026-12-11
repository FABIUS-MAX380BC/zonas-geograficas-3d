// Zonas Geográficas 3D — processo principal (Electron)
// - Descarrega diariamente (06:00) o ficheiro ED-318 da ANAC e guarda-o sem alterações
// - Serve a interface através do protocolo app:// (necessário para os workers do CesiumJS)
// - Ícone na área de notificação para manter o agendamento ativo
// - Registo opcional no Agendador de Tarefas do Windows (atualiza mesmo com a app fechada)

const {
  app, BrowserWindow, ipcMain, dialog, Tray, Menu, shell, powerMonitor,
  nativeImage, Notification, protocol, net, session
} = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { execFile } = require('child_process');

const SOURCE_URL = 'https://dnt.anac.pt/index.php?action=download-json';
const UPDATE_HOUR = 6;               // 06:00 hora local
const RETRY_MINUTES = 15;            // nova tentativa após falha
const HISTORY_KEEP = 30;             // cópias diárias guardadas
const TASK_NAME = 'Zonas Geograficas 3D - Atualizacao diaria';
const APP_TITLE = 'Zonas Geográficas 3D';
const UPDATE_ONLY = process.argv.includes('--update-only');

app.setName(APP_TITLE);
app.setPath('userData', path.join(app.getPath('appData'), 'ZonasGeograficas3D'));
// User-Agent apenas ASCII (o nome da app tem acentos, que não são válidos em cabeçalhos HTTP)
app.userAgentFallback = app.userAgentFallback.replace(/[^\x20-\x7e]/g, 'a').replace(/Zonas Geograf\S* 3D/g, 'ZonasGeograficas3D');
if (process.platform === 'win32') app.setAppUserModelId('pt.zonasgeograficas3d.app');

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
}]);

// ---------------------------------------------------------------- caminhos
const userDir = () => app.getPath('userData');
const dataDir = () => path.join(userDir(), 'data');
const historyDir = () => path.join(dataDir(), 'historico');
const currentFile = () => path.join(dataDir(), 'ed318-atual.json');
const metaFile = () => path.join(dataDir(), 'meta.json');
const settingsFile = () => path.join(userDir(), 'definicoes.json');
const seedDir = path.join(__dirname, '..', 'data', 'seed');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

const DEFAULT_SETTINGS = { lang: 'pt', closeToTray: true, basemap: 'carto-voyager' };
let settings = { ...DEFAULT_SETTINGS };
let meta = {};
let updating = null;   // Promise da atualização em curso
let mainWindow = null;
let tray = null;
let schedulerTimer = null;

function saveSettings() { writeFileAtomic(settingsFile(), JSON.stringify(settings, null, 2)); }
function saveMeta() { writeFileAtomic(metaFile(), JSON.stringify(meta, null, 2)); }

function ensureData() {
  fs.mkdirSync(dataDir(), { recursive: true });
  settings = { ...DEFAULT_SETTINGS, ...readJson(settingsFile(), {}) };
  meta = readJson(metaFile(), {});
  if (!fs.existsSync(currentFile())) {
    // Primeira execução: usa a cópia incluída na aplicação até haver uma atualização
    fs.copyFileSync(path.join(seedDir, 'ed318-seed.json'), currentFile());
    meta = { ...readJson(path.join(seedDir, 'seed-meta.json'), {}) };
    saveMeta();
  }
}

// ---------------------------------------------------------------- agenda
function lastSlot(now = new Date()) {
  const d = new Date(now);
  d.setHours(UPDATE_HOUR, 0, 0, 0);
  if (d > now) d.setDate(d.getDate() - 1);
  return d;
}
function nextSlot(now = new Date()) {
  const d = new Date(now);
  d.setHours(UPDATE_HOUR, 0, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d;
}
function isUpdateDue(now = new Date()) {
  const last = meta.lastUpdate ? new Date(meta.lastUpdate) : null;
  if (last && last >= lastSlot(now)) return false;
  if (meta.lastAttempt && meta.lastError) {
    const since = now - new Date(meta.lastAttempt);
    if (since < RETRY_MINUTES * 60000) return false;
  }
  return true;
}
function startScheduler() {
  clearInterval(schedulerTimer);
  const tick = () => { if (isUpdateDue()) runUpdate('agendada').catch(() => {}); };
  schedulerTimer = setInterval(tick, 30 * 1000);
  powerMonitor.on('resume', tick);
  powerMonitor.on('unlock-screen', tick);
  setTimeout(tick, 3000);
}

// ---------------------------------------------------------------- download
function validateEd318(text) {
  const obj = JSON.parse(text);
  if (!obj || obj.type !== 'FeatureCollection' || !Array.isArray(obj.features)) {
    throw new Error('O ficheiro recebido não está no formato ED-318 (FeatureCollection).');
  }
  if (obj.features.length === 0) throw new Error('O ficheiro ED-318 recebido não contém zonas.');
  return obj;
}

function filenameFromHeader(h) {
  if (!h) return null;
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(h);
  return m ? decodeURIComponent(m[1]) : null;
}

async function downloadEd318() {
  const res = await net.fetch(SOURCE_URL, {
    headers: { 'User-Agent': `ZonasGeograficas3D/${app.getVersion()}`, Accept: 'application/json' },
    cache: 'no-store'
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf8');
  const obj = validateEd318(text);
  return { buf, obj, sourceFile: filenameFromHeader(res.headers.get('content-disposition')) };
}

function archive(buf, when) {
  fs.mkdirSync(historyDir(), { recursive: true });
  const p = (n) => String(n).padStart(2, '0');
  const name = `ED-318 ${when.getFullYear()}-${p(when.getMonth() + 1)}-${p(when.getDate())}.json`;
  fs.writeFileSync(path.join(historyDir(), name), buf);
  const files = fs.readdirSync(historyDir()).filter((f) => f.endsWith('.json')).sort();
  while (files.length > HISTORY_KEEP) fs.rmSync(path.join(historyDir(), files.shift()), { force: true });
}

function runUpdate(reason = 'manual') {
  if (updating) return updating;
  broadcast('update:status', { state: 'running', reason });
  updating = (async () => {
    const started = new Date();
    meta.lastAttempt = started.toISOString();
    try {
      const { buf, obj, sourceFile } = await downloadEd318();
      writeFileAtomic(currentFile(), buf);          // bytes originais: o formato ED-318 é mantido
      archive(buf, started);
      meta = {
        lastUpdate: new Date().toISOString(),
        lastAttempt: started.toISOString(),
        lastError: null,
        reason,
        origin: 'anac',
        sourceUrl: SOURCE_URL,
        sourceFile: sourceFile || null,
        issued: obj.metadata && obj.metadata.issued || null,
        featureCount: obj.features.length,
        bytes: buf.length
      };
      saveMeta();
      refreshTray();
      broadcast('data:updated', publicMeta());
      notify(settings.lang === 'en' ? 'Geographical zones updated' : 'Zonas geográficas atualizadas',
        `${obj.features.length} ${settings.lang === 'en' ? 'zones' : 'zonas'} — ${new Date().toLocaleString(settings.lang === 'en' ? 'en-GB' : 'pt-PT')}`);
      return { ok: true, meta: publicMeta() };
    } catch (err) {
      meta.lastError = String(err && err.message || err);
      saveMeta();
      broadcast('update:status', { state: 'error', error: meta.lastError, meta: publicMeta() });
      refreshTray();
      return { ok: false, error: meta.lastError, meta: publicMeta() };
    } finally {
      updating = null;
    }
  })();
  return updating;
}

function publicMeta() {
  return { ...meta, nextUpdate: nextSlot().toISOString(), updateHour: UPDATE_HOUR, sourceUrl: SOURCE_URL };
}

// ---------------------------------------------------------------- janela / tray
function broadcast(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}
function notify(title, body) {
  try { if (Notification.isSupported()) new Notification({ title, body, icon: iconPath() }).show(); } catch { /* ignore */ }
}
function iconPath() { return path.join(__dirname, 'renderer', 'img', 'icon.png'); }

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500, height: 920, minWidth: 1100, minHeight: 700,
    title: APP_TITLE, icon: iconPath(), backgroundColor: '#0b2545', show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadURL('app://local/index.html');
  mainWindow.once('ready-to-show', () => { mainWindow.maximize(); mainWindow.show(); });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); }
  });
  mainWindow.on('close', (e) => {
    if (!app.isQuitting && settings.closeToTray && tray) {
      e.preventDefault();
      mainWindow.hide();
      if (!settings.trayHintShown) {
        notify(APP_TITLE, settings.lang === 'en'
          ? 'The app keeps running in the notification area to update the zones every day at 06:00.'
          : 'A aplicação continua ativa na área de notificação para atualizar as zonas todos os dias às 06:00.');
        settings.trayHintShown = true; saveSettings();
      }
    }
  });
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  else { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
}

function refreshTray() {
  if (!tray) return;
  const en = settings.lang === 'en';
  const last = meta.lastUpdate ? new Date(meta.lastUpdate).toLocaleString(en ? 'en-GB' : 'pt-PT') : '—';
  tray.setToolTip(`${APP_TITLE}\n${en ? 'Last update' : 'Última atualização'}: ${last}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: en ? 'Open' : 'Abrir', click: showWindow },
    { label: en ? 'Update now' : 'Atualizar agora', click: () => runUpdate('manual') },
    { type: 'separator' },
    { label: `${en ? 'Last update' : 'Última atualização'}: ${last}`, enabled: false },
    { type: 'separator' },
    { label: en ? 'Quit' : 'Sair', click: () => { app.isQuitting = true; app.quit(); } }
  ]));
}

function createTray() {
  const img = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.on('click', showWindow);
  refreshTray();
}

// ---------------------------------------------------------------- Agendador de Tarefas (Windows)
function exePath() { return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath; }
function schtasks(args) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'Disponível apenas no Windows.' });
    execFile('schtasks', args, { windowsHide: true }, (err, stdout, stderr) => {
      resolve(err ? { ok: false, error: (stderr || err.message).trim() } : { ok: true, output: stdout.trim() });
    });
  });
}

// ---------------------------------------------------------------- IPC
function registerIpc() {
  ipcMain.handle('data:get', () => ({
    text: fs.readFileSync(currentFile(), 'utf8'),
    meta: publicMeta()
  }));
  ipcMain.handle('update:run', () => runUpdate('manual'));
  ipcMain.handle('settings:get', () => ({
    ...settings,
    autoStart: app.getLoginItemSettings({ path: exePath(), args: ['--hidden'] }).openAtLogin,
    dataDir: dataDir(),
    platform: process.platform,
    version: app.getVersion()
  }));
  ipcMain.handle('settings:set', (_e, patch) => {
    if ('autoStart' in patch) {
      app.setLoginItemSettings({ openAtLogin: !!patch.autoStart, path: exePath(), args: ['--hidden'] });
      delete patch.autoStart;
    }
    settings = { ...settings, ...patch };
    saveSettings();
    refreshTray();
    return true;
  });
  ipcMain.handle('export:save', async (_e, { content, defaultName }) => {
    const r = await dialog.showSaveDialog(mainWindow, {
      title: settings.lang === 'en' ? 'Save ED-318 file' : 'Guardar ficheiro ED-318',
      defaultPath: path.join(app.getPath('downloads'), defaultName),
      filters: [{ name: 'ED-318 (JSON)', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(r.filePath, content, 'utf8');
    shell.showItemInFolder(r.filePath);
    return { ok: true, path: r.filePath };
  });
  ipcMain.handle('export:full', async () => {
    const name = meta.sourceFile || 'UASZoneVersion ED-318.json';
    const r = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(app.getPath('downloads'), name),
      filters: [{ name: 'ED-318 (JSON)', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    fs.copyFileSync(currentFile(), r.filePath);   // cópia byte a byte do original
    shell.showItemInFolder(r.filePath);
    return { ok: true, path: r.filePath };
  });
  ipcMain.handle('task:status', async () => {
    const r = await schtasks(['/Query', '/TN', TASK_NAME]);
    return { supported: process.platform === 'win32', registered: r.ok };
  });
  ipcMain.handle('task:register', () => schtasks([
    '/Create', '/F', '/SC', 'DAILY', '/ST', '06:00', '/TN', TASK_NAME,
    '/TR', `"${exePath()}" --update-only`
  ]));
  ipcMain.handle('task:remove', () => schtasks(['/Delete', '/F', '/TN', TASK_NAME]));
  ipcMain.handle('open:dataDir', () => shell.openPath(dataDir()));
  ipcMain.handle('open:external', (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });
}

// ---------------------------------------------------------------- arranque
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // Outra instância já está aberta: ela recebe os argumentos (ex.: --update-only) e atualiza.
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--update-only')) runUpdate('agendador-windows');
    else showWindow();
  });

  app.whenReady().then(async () => {
    ensureData();

    if (UPDATE_ONLY) {
      // Execução pelo Agendador de Tarefas do Windows: atualiza e termina.
      await runUpdate('agendador-windows');
      app.quit();
      return;
    }

    protocol.handle('app', (req) => {
      const { pathname } = new URL(req.url);
      const base = path.join(__dirname, 'renderer');
      const file = path.normalize(path.join(base, decodeURIComponent(pathname)));
      if (!file.startsWith(base)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });

    // Identifica a aplicação junto dos servidores de mapas (política de utilização do OSM)
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ['https://*.tile.openstreetmap.org/*', 'https://tile.openstreetmap.org/*'] },
      (details, cb) => {
        details.requestHeaders['User-Agent'] = `ZonasGeograficas3D/${app.getVersion()} (Electron desktop app)`;
        cb({ requestHeaders: details.requestHeaders });
      }
    );

    registerIpc();
    createTray();
    if (!process.argv.includes('--hidden')) createWindow();
    startScheduler();

    app.on('activate', showWindow);
  });

  app.on('before-quit', () => { app.isQuitting = true; });
  app.on('window-all-closed', () => {
    if (!tray || !settings.closeToTray) app.quit();
  });
}
