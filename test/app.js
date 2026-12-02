/* Teste do app de verdade (npm run test:app) com uma ACAISAN PLAN simulada e um perfil temporário:
   não usa a conta nem as preferências de quem está testando. Abre janelas nos monitores por alguns segundos.
   Com um monitor só, finge o segundo. --ac-shot=<pasta> guarda prints do painel "Telas". */
'use strict';
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const assert = require('assert/strict');
const { app, screen, dialog, shell, BaseWindow, BrowserWindow } = require('electron');

const PAGE = `<!doctype html><meta charset="utf-8"><title>PLAN simulada</title>
<style>.page{display:none}.page.active{display:block}body{background:#111;color:#eee;font:20px sans-serif}</style>
<div id="acGlobalGate">Entrar</div>
<nav>${['dashboard', 'quotes', 'projects', 'calendar', 'finance'].map(i => `<button data-page="${i}">${i}</button>`).join('')}</nav>
${['dashboard', 'quotes', 'projects', 'calendar', 'finance'].map((i, n) => `<section class="page${n ? '' : ' active'}" id="${i}"><h1>${i}</h1></section>`).join('')}
<p id="out"></p><input id="draft">
<script>
let db = { quotes: [] };
function render() { out.textContent = JSON.stringify(db.quotes); }
function show(id) { document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === id)); }
document.querySelectorAll('nav button').forEach(b => b.onclick = () => show(b.dataset.page));
const row = () => fetch('/rest/v1/user_workspaces').then(r => r.json());
const cloudClients = { active: false, busy: false, revision: null,
  async reload() { const r = await row(); this.revision = r.revision; db.quotes = r.quotes; },
  async saveQuotes() { const r = await fetch('/rest/v1/user_workspaces?revision=' + this.revision, { method: 'PATCH', body: JSON.stringify(db.quotes) }).then(r => r.json()); if (!r.ok) throw Error('O workspace mudou em outra sessão'); this.revision++; } };
async function enter() { localStorage.logged = '1'; cloudClients.active = true; await cloudClients.reload(); acGlobalGate.style.display = 'none'; render(); }
addEventListener('beforeunload', e => { if (draft.value) { e.preventDefault(); e.returnValue = ''; } });
if (localStorage.logged) setTimeout(enter, 300);
</script>`;

const server = http.createServer((req, res) => {
  const json = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
  if (!req.url.startsWith('/rest/')) { res.setHeader('content-type', 'text/html; charset=utf-8'); return res.end(PAGE); }
  if (req.method !== 'PATCH') return json(cloud);
  let body = '';
  req.on('data', c => { body += c; }).on('end', () => {
    const ok = Number(new URL(req.url, 'http://x').searchParams.get('revision')) === cloud.revision;
    if (ok) cloud = { revision: cloud.revision + 1, quotes: JSON.parse(body) };
    json({ ok });
  });
});
let cloud = { revision: 1, quotes: ['A'] };

const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) { try { if (await fn()) { console.log('ok  ', what); return; } } catch (_) {} if (Date.now() > end) throw Error('não aconteceu: ' + what); await wait(150); }
}
const js = (p, code) => p.content.webContents.executeJavaScript(code);
const text = p => js(p, 'out.textContent');

async function run() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acaisan-teste-'));
  app.setPath('userData', userData);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.AC_DESKTOP_URL = 'http://127.0.0.1:' + server.address().port + '/app.html';
  await app.whenReady();
  const real = screen.getAllDisplays();
  const fake = (id, d) => ({ ...d, id, bounds: { ...d.bounds, x: d.bounds.x + 5000 }, workArea: { ...d.workArea }, label: 'Simulado' });
  let shown = real.length > 1 ? real.slice(0, 2) : [real[0], fake(901, real[0])];
  screen.getAllDisplays = () => shown;
  let asked = 0, answer = 0;
  dialog.showMessageBox = async () => { asked++; return { response: answer }; };

  const A = require('../main');
  await until('abre em uma janela só por padrão', () => A.panes.size === 1 && A.getMain().win.isVisible());
  const shotArg = process.argv.find(a => a.startsWith('--ac-shot='));
  const shot = async name => {
    if (!shotArg) return;
    fs.mkdirSync(shotArg.slice(10), { recursive: true });
    try { fs.writeFileSync(path.join(shotArg.slice(10), name + '.png'), (await A.getPanel().webContents.capturePage()).toPNG()); }
    catch (e) { console.log('     sem print (' + name + '): janela coberta'); }
  };
  const inPanel = code => A.getPanel().webContents.executeJavaScript(code);
  const openPanel = async () => { A.openScreensPanel(); await until('painel Telas abre', () => inPanel('document.querySelectorAll(".telas__mode").length >= 3')); };

  await openPanel(); await wait(400); await shot('painel-1');
  assert.deepEqual(await inPanel('[...document.querySelectorAll(".telas__mode")].map(b => b.disabled)'), [false, false, true], '3 telas fica desligado com 2 monitores');
  await inPanel('document.querySelectorAll(".telas__mode")[1].click()'); await wait(300); await shot('painel-2');
  await inPanel('document.getElementById("apply").click()');
  await until('aplicar abre a segunda janela', () => A.panes.size === 2 && !A.getPanel());
  const main = A.getMain(), extra = [...A.panes].find(p => p !== main);
  await until('as duas param na tela de entrar', async () => main.gateSince && extra.gateSince);
  await wait(4300);
  await js(main, 'enter()');
  await until('entrar em uma conecta a outra e abre a Agenda nela', () => extra.current === 'calendar');
  assert.equal(main.current, 'dashboard');
  if (real.length > 1) {
    const on = p => screen.getDisplayMatching(p.win.getBounds()).id;
    assert.notEqual(on(main), on(extra)); assert.ok(main.win.isMaximized() && extra.win.isMaximized());
    console.log('ok   cada janela está maximizada em um monitor');
  }

  await js(main, 'db.quotes.push("B"); cloudClients.saveQuotes().then(render)');
  await until('salvar na principal atualiza a outra', async () => await text(extra) === '["A","B"]');
  assert.equal(extra.current, 'calendar', 'a atualização não troca a tela aberta');
  await js(extra, 'db.quotes.push("C"); cloudClients.saveQuotes().then(render)');
  await until('a outra consegue salvar logo depois, e volta para a principal', async () => await text(main) === '["A","B","C"]');

  await js(extra, 'draft.value = "editando"');
  await js(main, 'db.quotes.push("D"); cloudClients.saveQuotes().then(render)');
  await wait(3000);
  assert.equal(await text(extra), '["A","B","C"]'); assert.equal(await js(extra, 'draft.value'), 'editando');
  console.log('ok   com algo em edição, a tela não é mexida');

  extra.win.close(); await until('fechar com edição pendente pergunta antes', () => asked === 1);
  await wait(300); assert.ok(extra.alive, '"Voltar e salvar" mantém a janela');
  main.win.close(); await until('fechar a principal também confere as outras', () => asked === 2);
  await wait(300); assert.equal(A.panes.size, 2);
  await js(extra, 'draft.value = ""');
  await until('terminou de editar: a tela se atualiza sozinha', async () => await text(extra) === '["A","B","C","D"]');

  await js(extra, 'show("finance")'); await until('troca de tela na segunda janela', () => extra.current === 'finance');
  await extra.titlebar.webContents.executeJavaScript('acShell.reload()');
  await wait(1000); await until('recarregar mantém a tela que estava aberta', () => extra.current === 'finance');
  assert.equal(await extra.titlebar.webContents.executeJavaScript('document.querySelector(".tb__tag").textContent + "|" + document.getElementById("screens").hidden'), 'Tela 2|true');

  // janelas que o site abre em branco (PRESENT, relatório do Financeiro, PDF do Studio)
  const outside = []; shell.openExternal = async u => { outside.push(u); };
  const click = (p, code) => p.content.webContents.executeJavaScript(code, true);
  const popups = () => BrowserWindow.getAllWindows();
  const present = `(() => { const w = window.open('', 'acaisan-present'); if (!w) return false; w.location.replace(location.origin + '/present/?orcamento=1'); return true; })()`;
  for (const p of [main, extra]) {
    assert.equal(await click(p, present), true, 'o site recebe a janela do PRESENT');
    await until('o PRESENT abre a partir da ' + (p === main ? 'principal' : 'segunda tela'), () => popups().length === 1 && popups()[0].webContents.getURL().includes('/present/?orcamento=1'));
    assert.equal(await click(p, present), true); await wait(500); assert.equal(popups().length, 1, 'usa a mesma janela na segunda vez');
    popups()[0].destroy(); await wait(200);
  }
  await click(main, `(() => { const w = window.open('', '_blank'); w.document.open(); w.document.write('<title>Relatório</title><p>total</p>'); w.document.close(); })()`);
  await until('relatório escrito na janela em branco', async () => popups().length === 1 && await popups()[0].webContents.executeJavaScript('document.body.textContent') === 'total');
  popups()[0].destroy(); await wait(200);
  await click(main, `(() => { const w = window.open('', '_blank'); w.location.replace('https://example.com/fora'); })()`);
  await until('link de fora vai para o navegador e a janela vazia fecha', () => outside.includes('https://example.com/fora') && popups().length === 0);

  shown = shown.concat(fake(902, real[0]));
  screen.emit('display-added', {}, shown[2]); await wait(1800);
  assert.equal(A.panes.size, 2, 'monitor novo, sem configuração, não abre nada sozinho');
  await openPanel();
  await inPanel('document.querySelectorAll(".telas__mode")[2].click()'); await wait(300); await shot('painel-3');
  await inPanel('document.getElementById("apply").click()');
  await until('três monitores: três janelas, a terceira em Projetos', () => A.panes.size === 3 && [...A.panes].some(p => p.current === 'projects'));

  await openPanel(); await inPanel('document.querySelectorAll(".telas__mode")[0].click(); document.getElementById("apply").click()');
  await until('voltar para 1 tela fecha as outras', () => A.panes.size === 1 && A.getMain() === main);
  assert.deepEqual(JSON.parse(fs.readFileSync(A.configFile(), 'utf8')).screens, []);

  await openPanel(); await inPanel('document.querySelectorAll(".telas__mode")[1].click(); document.getElementById("apply").click()');
  await until('dividir de novo', () => A.panes.size === 2);
  assert.equal(JSON.parse(fs.readFileSync(A.configFile(), 'utf8')).screens.length, 2);
  answer = 1; app.removeAllListeners('window-all-closed'); app.on('window-all-closed', () => {});
  main.win.close();
  await until('fechar a principal fecha todas', () => BaseWindow.getAllWindows().length === 0);
  console.log('\nTUDO CERTO');
}
app.on('window-all-closed', () => {});
run().then(() => app.exit(0), e => { console.error('\nFALHOU:', e); app.exit(1); });
