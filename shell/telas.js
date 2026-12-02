'use strict';
(function () {
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  let state = null;
  const used = () => state.displays.filter(d => d.used);
  const nameOf = id => (state.sections.find(s => s.id === id) || {}).name || '';

  // mantém as telas já escolhidas e completa (ou tira) pela ordem dos monitores
  function setCount(n) {
    const on = used();
    if (on.length > n) on.slice(n).forEach(d => { d.used = false; });
    else state.displays.filter(d => !d.used).slice(0, n - on.length).forEach(d => { d.used = true; });
    render();
  }

  function renderModes() {
    const total = state.displays.length, current = used().length;
    $('modes').replaceChildren(...Array.from({ length: Math.max(3, total) }, (_, i) => i + 1).map(n => {
      const b = el('button', 'telas__mode' + (n === current ? ' is-on' : ''));
      const icon = el('span', 'telas__icon'), missing = n - total;
      b.type = 'button'; b.disabled = missing > 0;
      b.setAttribute('aria-pressed', String(n === current));
      for (let i = 0; i < n; i++) icon.append(el('i'));
      b.append(icon, el('b', '', n + (n === 1 ? ' tela' : ' telas')),
        el('small', '', missing > 0 ? 'Conecte mais ' + missing + (missing === 1 ? ' monitor' : ' monitores') : n === 1 ? 'Janela normal' : 'Uma janela em cada'));
      b.addEventListener('click', () => { setCount(n); $('modes').children[n - 1].focus(); });
      return b;
    }));
  }

  // desenho dos monitores na mesma posição em que estão no Windows
  function renderMap() {
    const ds = state.displays, map = $('map');
    const x0 = Math.min(...ds.map(d => d.bounds.x)), y0 = Math.min(...ds.map(d => d.bounds.y));
    const w = Math.max(...ds.map(d => d.bounds.x + d.bounds.width)) - x0, h = Math.max(...ds.map(d => d.bounds.y + d.bounds.height)) - y0;
    const k = Math.min(560 / w, 170 / h), multi = used().length > 1;
    map.style.width = Math.round(w * k) + 'px';
    map.style.height = Math.round(h * k) + 'px';
    map.replaceChildren(...ds.map(d => {
      const on = multi && d.used, n = el('div', 'telas__mon' + (on ? ' is-on' : ''));
      n.style.left = (d.bounds.x - x0) * k + 3 + 'px';
      n.style.top = (d.bounds.y - y0) * k + 3 + 'px';
      n.style.width = d.bounds.width * k - 6 + 'px';
      n.style.height = d.bounds.height * k - 6 + 'px';
      n.append(el('b', '', d.number), el('span', '', on ? nameOf(d.section) : multi ? 'Livre' : ''));
      return n;
    }));
  }

  function renderList() {
    const multi = used().length > 1, main = used()[0];
    $('list').hidden = !multi;
    $('autoRow').hidden = !multi;
    $('list').replaceChildren(...state.displays.map(d => {
      const row = el('label', 'telas__row'), info = el('span', 'telas__info'), sel = el('select');
      info.append(el('b', '', 'Tela ' + d.number + (d === main ? ' · janela principal' : '')), el('small', '', [d.label, d.pixels].filter(Boolean).join(' · ')));
      sel.append(new Option('Não usar esta tela', ''), ...state.sections.map(s => new Option(s.name, s.id)));
      sel.value = d.used ? d.section : '';
      sel.addEventListener('change', () => { d.used = !!sel.value; if (sel.value) d.section = sel.value; render(); });
      row.append(info, sel);
      return row;
    }));
  }

  function render() {
    renderModes(); renderMap(); renderList();
    $('msg').textContent = used().length > 1
      ? 'O que você salvar em uma tela aparece nas outras.'
      : state.displays.length > 1 ? 'O app abre em uma janela só.' : 'Só um monitor conectado. Ligue outro para dividir.';
  }

  async function load() {
    state = await window.acTelas.get();
    if (!used().length) state.displays[0].used = true;
    $('auto').checked = state.auto;
    render();
  }

  $('apply').addEventListener('click', async () => {
    const on = used();
    $('apply').disabled = true;
    try { await window.acTelas.apply({ auto: $('auto').checked, screens: on.length > 1 ? on.map(d => ({ id: d.id, section: d.section })) : [] }); }
    catch (_) { $('msg').textContent = 'Não foi possível salvar a escolha. Tente de novo.'; }
    $('apply').disabled = false;
  });
  $('close').addEventListener('click', () => window.acTelas.close());
  window.addEventListener('keydown', e => { if (e.key === 'Escape') window.acTelas.close(); });
  window.acTelas.onChange(load);   // ligou ou desligou um monitor com o painel aberto
  load();
})();
