/* ACAISAN PLAN para computador (Electron).
   Janela própria com barra de título da ACAISAN, tela de abertura e tela "Sem conexão".
   Dentro dela roda a mesma ACAISAN PLAN (https://acaisanplan.com/app.html): mesma conta, mesmos dados, sempre atualizada.
   Segurança: o conteúdo roda isolado (sandbox, contextIsolation, sem Node). A janela só navega na ACAISAN PLAN e nas
   páginas de pagamento da Stripe; qualquer outro link abre no navegador padrão. */
'use strict';
const { app, BaseWindow, BrowserWindow, WebContentsView, Menu, ipcMain, shell, session, nativeTheme, screen, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const telas = require('./telas');

const DEV = !app.isPackaged;
const HOME = (DEV && process.env.AC_DESKTOP_URL) || 'https://acaisanplan.com/app.html';
const HOME_URL = new URL(HOME);
const APP_HOSTS = new Set(['acaisanplan.com', 'www.acaisanplan.com', 'beta.acaisanplan.com']);
if (DEV) APP_HOSTS.add(HOME_URL.host);
const PAY_HOSTS = new Set(['checkout.stripe.com', 'billing.stripe.com', 'pay.stripe.com']);
const TITLE_H = 40;
const BG = '#0a0a0a';
const SMOKE = DEV && process.argv.includes('--ac-smoke');
const PARTITION = 'persist:acaisan';

app.setName('ACAISAN PLAN');
app.setAppUserModelId('com.acaisanplan.desktop');
nativeTheme.themeSource = 'dark';

// ── uma instância só (abrir de novo traz a janela para frente)
if (!SMOKE && !app.requestSingleInstanceLock()) { app.quit(); }
if (!DEV) app.setAsDefaultProtocolClient('acaisanplan');

const isApp = u => { try { const x = new URL(u); return x.protocol === (DEV ? x.protocol : 'https:') && APP_HOSTS.has(x.host); } catch (_) { return false; } };
const isPay = u => { try { const x = new URL(u); return x.protocol === 'https:' && PAY_HOSTS.has(x.host); } catch (_) { return false; } };
const isBlank = u => !u || u === 'about:blank';
function openOutside(u) {
  try {
    const x = new URL(u);
    if (['https:', 'http:', 'mailto:', 'tel:'].includes(x.protocol)) shell.openExternal(x.toString());
  } catch (_) {}
}

// ── posição e tamanho da janela entre aberturas
const stateFile = () => path.join(app.getPath('userData'), 'janela.json');
function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    const area = screen.getDisplayMatching(s).workArea;
    if (s.width >= 900 && s.height >= 600 && s.x >= area.x - 50 && s.y >= area.y - 50) return s;
  } catch (_) {}
  const wa = screen.getPrimaryDisplay().workAreaSize;
  return { width: Math.min(1440, wa.width), height: Math.min(900, wa.height), maximized: wa.width < 1500 };
}
function saveState(win) {
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch (_) {}
}

// ── janelas: uma principal e, se a pessoa dividir em várias telas, mais uma por monitor.
// Cada "pane" tem a própria barra de título e o próprio conteúdo; todos usam a mesma conta (mesma sessão).
const panes = new Set();
let main = null;             // a janela principal; fechar ela fecha as outras
let panel = null;            // painel "Telas", aberto por cima da janela principal
let splitOn = false;         // o app está dividido em várias telas agora
const dismissed = new Set(); // telas que a pessoa fechou nesta sessão: não reabrem sozinhas
let quitting = false, updating = false, updateReady = false;

const paneOf = wc => [...panes].find(p => p.content.webContents === wc || p.titlebar.webContents === wc || (p.overlay && p.overlay.webContents === wc));
const activePane = () => { const w = BaseWindow.getFocusedWindow(); return [...panes].find(p => p.win === w) || main; };

function securePrefs(extra) {
  return Object.assign({ contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true, partition: PARTITION }, extra || {});
}
function send(p, channel, payload) { if (p.alive && !p.titlebar.webContents.isDestroyed()) p.titlebar.webContents.send(channel, payload); }
function navState(p) {
  if (!p.alive) return;
  const wc = p.content.webContents, h = wc.navigationHistory;
  send(p, 'ac:nav', { canBack: h.canGoBack(), canForward: h.canGoForward(), loading: wc.isLoading(), online: p.overlayKind !== 'offline', updateReady });
}

function layout(p) {
  if (!p.alive) return;
  const { width, height } = p.win.getContentBounds();
  const body = { x: 0, y: TITLE_H, width, height: Math.max(0, height - TITLE_H) };
  p.titlebar.setBounds({ x: 0, y: 0, width, height: TITLE_H });
  p.content.setBounds(body);
  if (p.overlay) p.overlay.setBounds(body);
  if (p === main && panel) panel.setBounds(body);
}

// Tela de abertura e "Sem conexão" ficam por cima do conteúdo até a ACAISAN PLAN carregar
function showOverlay(p, kind) {
  if (!p.alive || (p.overlayKind === kind && p.overlay)) return;
  hideOverlay(p);
  p.overlayKind = kind;
  p.overlay = new WebContentsView({ webPreferences: securePrefs({ preload: path.join(__dirname, 'preload-titlebar.js'), partition: undefined }) });
  p.overlay.setBackgroundColor(BG);
  p.win.contentView.addChildView(p.overlay);
  p.overlay.webContents.loadFile(path.join(__dirname, 'shell', kind === 'offline' ? 'offline.html' : 'boot.html'));
  if (p === main && panel) p.win.contentView.addChildView(panel);   // o painel "Telas" continua por cima
  layout(p);
  navState(p);
}
function hideOverlay(p) {
  if (!p.alive || !p.overlay) return;
  try { p.win.contentView.removeChildView(p.overlay); p.overlay.webContents.close(); } catch (_) {}
  p.overlay = null; p.overlayKind = '';
  navState(p);
}

const guarded = new WeakSet();
function guardContents(wc) {
  if (guarded.has(wc)) return;
  guarded.add(wc);
  // navegação dentro da janela: só ACAISAN PLAN e pagamento; o resto abre no navegador padrão
  wc.on('will-navigate', (e, url) => {
    if (isApp(url) || isPay(url)) return;
    e.preventDefault();
    openOutside(url);
    // janela aberta em branco só para um link de fora: o link foi para o navegador, ela não fica vazia na tela
    const w = isBlank(wc.getURL()) && BrowserWindow.fromWebContents(wc);
    if (w) w.close();
  });
  wc.on('will-redirect', (e, url) => { if (!isApp(url) && !isPay(url)) { e.preventDefault(); openOutside(url); } });
  wc.setWindowOpenHandler(({ url }) => {
    // ex.: o PRESENT abre em janela própria, com o mesmo isolamento. O site costuma abrir a janela em branco e só depois
    // carregar o endereço ou escrever o relatório nela; o que for carregado passa pelas mesmas regras acima
    if (isApp(url) || (isBlank(url) && isApp(wc.getURL()))) {
      return { action: 'allow', overrideBrowserWindowOptions: {
        width: 1360, height: 860, backgroundColor: BG, autoHideMenuBar: true, title: isBlank(url) ? 'ACAISAN PLAN' : 'ACAISAN PRESENT',
        icon: path.join(__dirname, 'build', 'icon.png'), webPreferences: securePrefs({ preload: path.join(__dirname, 'preload-content.js') })
      } };
    }
    openOutside(url);
    return { action: 'deny' };
  });
}

function createPane({ bounds, maximized, number, displayId, section }) {
  const isMain = !main;
  const win = new BaseWindow({
    ...bounds, minWidth: 900, minHeight: 600,
    backgroundColor: BG, show: false, title: isMain ? 'ACAISAN PLAN' : 'ACAISAN PLAN · Tela ' + number,
    icon: path.join(__dirname, 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0a0a0a', symbolColor: '#d4d4d8', height: TITLE_H }
  });
  const titlebar = new WebContentsView({ webPreferences: securePrefs({ preload: path.join(__dirname, 'preload-titlebar.js'), partition: undefined }) });
  const content = new WebContentsView({ webPreferences: securePrefs({ preload: path.join(__dirname, 'preload-content.js') }) });
  const p = {
    win, titlebar, content, overlay: null, overlayKind: '', alive: true, closeOk: false, closing: false,
    displayId: displayId || null,
    pending: section || '',   // tela da PLAN a abrir assim que a conta estiver pronta
    current: '',              // tela da PLAN aberta agora
    gateSince: 0,             // desde quando está na tela de entrar
    stale: false, syncing: false
  };
  panes.add(p);
  if (isMain) main = p;

  titlebar.setBackgroundColor(BG);
  content.setBackgroundColor(BG);
  win.contentView.addChildView(content);
  win.contentView.addChildView(titlebar);
  titlebar.webContents.loadFile(path.join(__dirname, 'shell', 'titlebar.html'), isMain ? {} : { query: { tela: String(number) } });

  const wc = content.webContents;
  wc.setUserAgent(wc.getUserAgent() + ' AcaisanPlanDesktop/' + app.getVersion());
  guardContents(wc);
  for (const ev of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page']) wc.on(ev, () => navState(p));
  wc.on('page-title-updated', (_e, title) => send(p, 'ac:title', title));
  wc.on('did-finish-load', () => {
    p.stale = false;   // página recém-carregada já vem com os dados atuais
    if (p.overlayKind === 'boot') setTimeout(() => hideOverlay(p), 250); else if (p.overlayKind === 'offline') hideOverlay(p);
    openPending(p);
  });
  wc.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;   // -3: navegação cancelada (normal em redirecionamentos)
    showOverlay(p, 'offline');
  });
  wc.on('render-process-gone', () => showOverlay(p, 'offline'));

  showOverlay(p, 'boot');
  wc.loadURL(HOME);
  win.on('resize', () => layout(p));
  win.on('maximize', () => layout(p));
  win.on('unmaximize', () => layout(p));
  win.on('focus', () => { if (p.stale) syncPane(p); });
  win.on('close', e => {
    if (!p.closeOk && !updating) { e.preventDefault(); closePane(quitting && main ? main : p); return; }   // ao sair do app, uma pergunta só
    if (p === main && !splitOn) saveState(win);
  });
  win.on('closed', () => {
    const views = [content, titlebar, p.overlay, p === main ? panel : null];
    p.alive = false;
    panes.delete(p);
    if (p === main) { main = null; panel = null; }
    // fechar a janela não encerra as páginas dela: sem isto, ficariam rodando escondidas
    for (const v of views) { try { if (v && !v.webContents.isDestroyed()) v.webContents.close(); } catch (_) {} }
  });
  layout(p);
  if (maximized) win.maximize();
  win.show();
  return p;
}

// ── fechar: avisa antes se houver algo não salvo (o site responde pelo mesmo aviso do navegador, "beforeunload")
const DIRTY_JS = `(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()`;
const runIn = (p, code, ms) => Promise.race([
  p.content.webContents.executeJavaScript(code).catch(() => null),
  new Promise(r => setTimeout(() => r(null), ms))
]);
async function okToClose(group, owner) {
  const dirty = [];
  for (const p of group) if (p.alive && isApp(p.content.webContents.getURL()) && await runIn(p, DIRTY_JS, 1000) === true) dirty.push(p);
  if (!dirty.length || !owner.alive) return true;
  dirty[0].win.focus();
  const { response } = await dialog.showMessageBox(dirty[0].win, {
    type: 'warning', title: 'ACAISAN PLAN', message: 'Há alterações não salvas.', detail: 'Se fechar agora, elas serão perdidas.',
    buttons: ['Voltar e salvar', 'Fechar sem salvar'], defaultId: 0, cancelId: 0, noLink: true
  });
  return response === 1;
}
async function closePane(p, byApp) {
  if (p.closing || !p.alive) return;
  p.closing = true;
  const group = p === main ? [...panes] : [p];
  if (!await okToClose(group, p)) { p.closing = false; quitting = false; return; }
  if (p !== main && !byApp && !quitting && p.displayId) dismissed.add(p.displayId);
  const leave = quitting;
  for (const x of group) { x.closeOk = true; if (x.alive) x.win.close(); }
  if (leave) app.quit();   // "Sair" foi pausado pela conferência: continua agora
}

// ── abrir a tela da PLAN escolhida para o monitor, depois que a conta entrar
const openJs = id => `(() => { try {
  if (typeof cloudClients === 'undefined' || !cloudClients.active || cloudClients.busy || document.documentElement.hasAttribute('data-ac-auth')) return 'wait';
  const gate = document.getElementById('acGlobalGate');
  if (gate && getComputedStyle(gate).display !== 'none') return 'wait';
  const id = ${JSON.stringify(id)}, b = document.querySelector('nav button[data-page="' + id + '"]');
  if (b) { b.click(); return 'ok'; }
  if (document.getElementById(id) && typeof window.show === 'function') { window.show(id); return 'ok'; }
  return 'missing';
} catch (_) { return 'wait'; } })()`;
async function openPending(p) {
  if (p.opening) return;
  p.opening = true;
  let missing = 0;
  while (p.alive && p.pending) {
    const id = p.pending;
    const r = isApp(p.content.webContents.getURL()) ? await runIn(p, openJs(id), 3000) : 'wait';
    if (r === 'ok' || (r === 'missing' && ++missing >= 20)) { if (p.pending === id) p.pending = ''; continue; }
    await new Promise(done => setTimeout(done, 500));
  }
  p.opening = false;
}
function goTo(p, section) { if (p.current !== section) { p.pending = section; openPending(p); } }

// ── dados iguais em todas as telas: quando uma janela salva, as outras buscam de novo.
// O site só aceita gravar a partir da revisão mais nova, então uma tela desatualizada não conseguiria salvar.
const SYNC_JS = `(async () => {
  if (typeof cloudClients === 'undefined' || !cloudClients.active) return 'off';
  if (typeof cloudClients.reload !== 'function' || typeof render !== 'function') return 'reload';
  if (cloudClients.busy || document.querySelector('dialog[open]') || ${DIRTY_JS}) return 'wait';
  cloudClients.busy = true;
  try { await cloudClients.reload(); } catch (_) { return 'wait'; } finally { cloudClients.busy = false; }
  render();
  return 'ok';
})()`;
async function syncPane(p) {
  if (!p.alive || !p.stale || p.syncing) return;
  p.syncing = true;
  p.stale = false;   // se outra gravação chegar durante a busca, volta a true e busca mais uma vez
  const r = isApp(p.content.webContents.getURL()) ? await runIn(p, SYNC_JS, 15000) : 'off';
  p.syncing = false;
  if (r === 'reload') reloadPane(p);
  else if (r !== 'ok' && r !== 'off') p.stale = true;   // a pessoa está editando ali: tenta de novo depois
}
function setupSync() {
  const urls = ['https://*.supabase.co/rest/v1/user_workspaces*'];
  if (DEV) urls.push(HOME_URL.origin.replace(/:\d+$/, '') + '/rest/v1/user_workspaces*');
  let timer = 0;
  session.fromPartition(PARTITION).webRequest.onCompleted({ urls }, d => {
    if (panes.size < 2 || d.method !== 'PATCH' || d.statusCode >= 300) return;
    for (const p of panes) if (p.content.webContents.id !== d.webContentsId) p.stale = true;
    clearTimeout(timer);
    timer = setTimeout(() => panes.forEach(syncPane), 1200);   // espera a tela que salvou terminar de conferir
  });
  setInterval(() => panes.forEach(syncPane), 5000);
}

// ── várias telas: escolha salva em telas.json
const configFile = () => path.join(app.getPath('userData'), 'telas.json');
function loadConfig() { try { return telas.sanitize(JSON.parse(fs.readFileSync(configFile(), 'utf8'))); } catch (_) { return telas.sanitize(null); } }
const displays = () => screen.getAllDisplays();
const primaryId = () => screen.getPrimaryDisplay().id;
const numberOf = d => telas.sortDisplays(displays(), primaryId()).findIndex(x => x.id === d.id) + 1;
const planNow = cfg => telas.plan(cfg, displays(), primaryId());

function boundsOn(display) {
  const a = display.workArea;
  const width = Math.min(a.width, Math.max(900, Math.round(a.width * 0.8))), height = Math.min(a.height, Math.max(600, Math.round(a.height * 0.8)));
  return { x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2), width, height };
}
const isOn = (p, display) => screen.getDisplayMatching(p.win.getBounds()).id === display.id;
function place(p, display) {
  p.displayId = display.id;
  if (p.win.isFullScreen()) p.win.setFullScreen(false);
  if (p.win.isMinimized()) p.win.restore();
  if (!isOn(p, display)) { if (p.win.isMaximized()) p.win.unmaximize(); p.win.setBounds(boundsOn(display)); }
  p.win.maximize();
}
const openExtra = item => createPane({ bounds: boundsOn(item.display), maximized: true, number: numberOf(item.display), displayId: item.display.id, section: item.section });

function startWindows() {
  const cfg = loadConfig(), items = cfg.auto ? planNow(cfg) : [];
  if (items.length < 2) {
    const { maximized, ...bounds } = loadState();
    createPane({ bounds, maximized });
    return;
  }
  splitOn = true;
  createPane({ bounds: boundsOn(items[0].display), maximized: true, displayId: items[0].display.id, section: items[0].section });
  items.slice(1).forEach(openExtra);
  main.win.focus();
}

function applyConfig(next) {
  const cfg = telas.merge(loadConfig(), next, displays(), primaryId());
  fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2));
  const items = planNow(cfg);
  dismissed.clear();
  closeScreensPanel();
  splitOn = items.length > 1;
  const extras = [...panes].filter(p => p !== main);
  if (!splitOn) { main.displayId = null; extras.forEach(p => closePane(p, true)); return; }
  const [first, ...rest] = items;
  extras.filter(p => !rest.some(i => i.display.id === p.displayId)).forEach(p => closePane(p, true));
  place(main, first.display);
  goTo(main, first.section);
  for (const item of rest) {
    const p = extras.find(x => x.alive && x.displayId === item.display.id);
    if (p) { place(p, item.display); goTo(p, item.section); } else openExtra(item);
  }
  main.win.focus();
}

// Monitor ligado ou desligado com o app aberto. Desligou (ou dormiu): o Windows junta as janelas e nada é fechado,
// para não perder o que estava sendo editado. Voltou: cada janela volta para o seu lugar.
function setupDisplays() {
  let timer = 0;
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!main) return;
      if (panel) panel.webContents.send('ac:telas-changed');
      const cfg = loadConfig(), items = planNow(cfg);
      if (items.length < 2 || !(splitOn || cfg.auto)) return;
      if (!splitOn) { splitOn = true; main.displayId = (items.find(i => isOn(main, i.display)) || items[0]).display.id; }
      for (const item of items) {
        const p = [...panes].find(x => x.displayId === item.display.id);
        if (p) { if (!p.win.isMinimized() && !isOn(p, item.display)) place(p, item.display); }
        else if (!dismissed.has(item.display.id)) openExtra(item);
      }
    }, 1500);
  };
  screen.on('display-added', changed);
  screen.on('display-removed', changed);
}

// ── painel "Telas"
function openScreensPanel() {
  if (!main) return;
  if (main.win.isMinimized()) main.win.restore();
  main.win.focus();
  if (!panel) {
    panel = new WebContentsView({ webPreferences: securePrefs({ preload: path.join(__dirname, 'preload-telas.js'), partition: undefined }) });
    panel.setBackgroundColor(BG);
    main.win.contentView.addChildView(panel);
    panel.webContents.loadFile(path.join(__dirname, 'shell', 'telas.html'));
    layout(main);
  }
  panel.webContents.focus();
}
function closeScreensPanel() {
  if (!panel) return;
  const v = panel;
  panel = null;
  try { main.win.contentView.removeChildView(v); v.webContents.close(); } catch (_) {}
  if (main) main.content.webContents.focus();
}
const fromPanel = e => !!panel && e.sender === panel.webContents;
ipcMain.on('ac:telas-open', e => { if (main && e.sender === main.titlebar.webContents) { if (panel) closeScreensPanel(); else openScreensPanel(); } });
ipcMain.on('ac:telas-close', e => { if (fromPanel(e)) closeScreensPanel(); });
ipcMain.handle('ac:telas-get', e => {
  if (!fromPanel(e)) return null;
  const cfg = loadConfig();
  return { auto: cfg.auto, sections: telas.SECTIONS, displays: telas.describe(cfg, displays(), primaryId()) };
});
ipcMain.handle('ac:telas-apply', (e, cfg) => { if (fromPanel(e)) applyConfig(cfg); });

// ── ações da barra de título (cada janela cuida da sua)
function goBack(p) { if (p && p.content.webContents.navigationHistory.canGoBack()) p.content.webContents.navigationHistory.goBack(); }
function goForward(p) { if (p && p.content.webContents.navigationHistory.canGoForward()) p.content.webContents.navigationHistory.goForward(); }
function goHome(p) { if (p) { p.pending = ''; p.content.webContents.loadURL(HOME); } }
function reloadPane(p, noCache) {
  if (!p) return;
  // dividido em várias telas, recarregar mantém a tela da PLAN que estava aberta
  if (splitOn && telas.VALID.has(p.current)) p.pending = p.current;
  if (p.overlayKind === 'offline') { showOverlay(p, 'boot'); p.content.webContents.loadURL(HOME); }
  else if (noCache) p.content.webContents.reloadIgnoringCache();
  else p.content.webContents.reload();
}
ipcMain.on('ac:back', e => goBack(paneOf(e.sender)));
ipcMain.on('ac:forward', e => goForward(paneOf(e.sender)));
ipcMain.on('ac:reload', e => reloadPane(paneOf(e.sender)));
ipcMain.on('ac:home', e => goHome(paneOf(e.sender)));
ipcMain.on('ac:update', async () => {
  if (!updateReady || !main || !await okToClose([...panes], main)) return;
  updating = true;
  try { require('electron-updater').autoUpdater.quitAndInstall(false, true); } catch (_) { updating = false; }
});
ipcMain.on('ac:section', (e, label, id) => {
  const p = paneOf(e.sender);
  if (!p || e.sender !== p.content.webContents) return;
  const name = typeof label === 'string' ? label.slice(0, 40) : '';
  p.current = typeof id === 'string' ? id.slice(0, 40) : '';
  send(p, 'ac:section', name);
  if (name === 'Entrar') { if (!p.gateSince) p.gateSince = Date.now(); return; }
  if (!name) return;
  const entered = p.gateSince > 0;
  p.gateSince = 0;
  // entrou na conta em uma janela: as outras que estavam paradas na tela de entrar recarregam já conectadas
  if (entered) for (const x of panes) if (x !== p && x.gateSince && Date.now() - x.gateSince > 4000) { x.gateSince = 0; x.content.webContents.reload(); }
});
ipcMain.handle('ac:info', () => ({ version: app.getVersion(), dev: DEV }));

// ── menu (oculto na janela, mas os atalhos funcionam)
function buildMenu() {
  // os atalhos valem para a tela em que a pessoa está
  const zoom = d => { const p = activePane(); if (!p) return; const wc = p.content.webContents; wc.setZoomLevel(d === 0 ? 0 : Math.max(-3, Math.min(3, wc.getZoomLevel() + d))); };
  const tpl = [
    { label: 'ACAISAN PLAN', submenu: [
      { label: 'Início', accelerator: 'CmdOrCtrl+Shift+H', click: () => goHome(activePane()) },
      { label: 'Telas', accelerator: 'CmdOrCtrl+Shift+T', click: openScreensPanel },
      { label: 'Recarregar', accelerator: 'CmdOrCtrl+R', click: () => reloadPane(activePane()) },
      { label: 'Recarregar sem cache', accelerator: 'CmdOrCtrl+Shift+R', click: () => reloadPane(activePane(), true) },
      { type: 'separator' },
      { label: 'Sair', role: 'quit' }
    ] },
    { label: 'Editar', submenu: [{ role: 'undo', label: 'Desfazer' }, { role: 'redo', label: 'Refazer' }, { type: 'separator' }, { role: 'cut', label: 'Recortar' }, { role: 'copy', label: 'Copiar' }, { role: 'paste', label: 'Colar' }, { role: 'selectAll', label: 'Selecionar tudo' }] },
    { label: 'Navegar', submenu: [
      { label: 'Voltar', accelerator: 'Alt+Left', click: () => goBack(activePane()) },
      { label: 'Avançar', accelerator: 'Alt+Right', click: () => goForward(activePane()) }
    ] },
    { label: 'Exibir', submenu: [
      { label: 'Aumentar zoom', accelerator: 'CmdOrCtrl+=', click: () => zoom(0.5) },
      { label: 'Aumentar zoom', accelerator: 'CmdOrCtrl+Plus', visible: false, click: () => zoom(0.5) },
      { label: 'Diminuir zoom', accelerator: 'CmdOrCtrl+-', click: () => zoom(-0.5) },
      { label: 'Tamanho original', accelerator: 'CmdOrCtrl+0', click: () => zoom(0) },
      { type: 'separator' },
      { label: 'Tela cheia', accelerator: 'F11', click: () => { const p = activePane(); if (p) p.win.setFullScreen(!p.win.isFullScreen()); } }
    ].concat(DEV ? [{ label: 'Ferramentas de desenvolvedor', accelerator: 'CmdOrCtrl+Shift+I', click: () => { const p = activePane(); if (p) p.content.webContents.openDevTools({ mode: 'detach' }); } }] : []) }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

// ── permissões: só o necessário, e só para a ACAISAN PLAN
function setupSession() {
  const ses = session.fromPartition(PARTITION);
  const allowed = new Set(['notifications', 'clipboard-sanitized-write', 'fullscreen', 'media']);
  ses.setPermissionRequestHandler((wc, permission, cb, details) => cb(allowed.has(permission) && isApp(details.requestingUrl || wc.getURL())));
  ses.setPermissionCheckHandler((wc, permission, origin) => allowed.has(permission) && isApp(origin || (wc && wc.getURL()) || ''));
}

// ── atualização automática (GitHub Releases), só no app instalado
function setupUpdates() {
  if (DEV) return;
  let au;
  try { au = require('electron-updater').autoUpdater; } catch (_) { return; }
  au.autoDownload = true;
  au.autoInstallOnAppQuit = true;
  au.on('update-downloaded', () => { updateReady = true; panes.forEach(navState); });
  au.on('error', () => {});
  const check = () => au.checkForUpdates().catch(() => {});
  setTimeout(check, 8000);
  setInterval(check, 6 * 60 * 60 * 1000);
}

// ── link acaisanplan://... (ex.: "Abrir no app" no site)
function handleDeepLink(argv) {
  const link = (argv || []).find(a => typeof a === 'string' && a.startsWith('acaisanplan://'));
  if (!link || !main) return;
  try {
    const u = new URL(link);
    const target = new URL(((u.host ? '/' + u.host : '') + u.pathname).replace(/^\/+/, '/') || '/app.html', HOME_URL.origin);
    if (isApp(target.toString())) { main.pending = ''; main.content.webContents.loadURL(target.toString()); }
  } catch (_) {}
}
app.on('second-instance', (_e, argv) => {
  if (main) { if (main.win.isMinimized()) main.win.restore(); main.win.focus(); }
  handleDeepLink(argv);
});

// ── teste visual em desenvolvimento: npm run smoke -- --ac-shot=<pasta>
async function smoke() {
  const arg = process.argv.find(a => a.startsWith('--ac-shot='));
  const dir = arg ? arg.slice(10) : path.join(__dirname, 'out');
  fs.mkdirSync(dir, { recursive: true });
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const shot = async (name) => {
    const t = await main.titlebar.webContents.capturePage();
    const c = await (main.overlay || main.content).webContents.capturePage();
    fs.writeFileSync(path.join(dir, name + '-barra.png'), t.toPNG());
    fs.writeFileSync(path.join(dir, name + '-conteudo.png'), c.toPNG());
  };
  await wait(1200); await shot('1-abertura');
  await wait(9000); await shot('2-app');
  showOverlay(main, 'offline'); await wait(1200); await shot('3-sem-conexao');
  fs.writeFileSync(path.join(dir, 'estado.json'), JSON.stringify({ url: main.content.webContents.getURL(), title: main.content.webContents.getTitle(), ua: main.content.webContents.getUserAgent() }, null, 2));
  app.quit();
}

app.whenReady().then(() => {
  setupSession();
  buildMenu();
  setupSync();
  startWindows();
  setupDisplays();
  setupUpdates();
  handleDeepLink(process.argv);
  if (SMOKE) smoke();
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_e, wc) => {
  // qualquer janela nova (ex.: PRESENT) segue as mesmas regras de navegação
  wc.on('did-attach-webview', e => e.preventDefault());
  wc.on('will-attach-webview', e => e.preventDefault());
  if (wc.getType() === 'window') guardContents(wc);
});

// só para os testes (npm run test:app)
if (DEV) module.exports = { panes, getMain: () => main, openScreensPanel, getPanel: () => panel, configFile };
