/* Várias telas: regras puras (sem Electron), para poder testar com 1, 2, 3 ou mais monitores. */
'use strict';

// telas da ACAISAN PLAN que podem abrir em cada monitor (id = id da página no site)
const SECTIONS = [
  ['dashboard', 'Painel'], ['requests', 'Solicitações'], ['quotes', 'Orçamentos'], ['projects', 'Projetos'],
  ['clients', 'Clientes'], ['finance', 'Financeiro'], ['calendar', 'Agenda'], ['creativeStudio', 'Studio Neural'],
  ['acaisan-present', 'ACAISAN PRESENT']
].map(([id, name]) => ({ id, name }));
const VALID = new Set(SECTIONS.map(s => s.id));
const DEFAULTS = ['dashboard', 'calendar', 'projects', 'finance'];

const rect = b => ({ x: b.x, y: b.y, width: b.width, height: b.height });
const sameRect = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

// Tela 1 é a principal do Windows; as outras seguem da esquerda para a direita
function sortDisplays(displays, primaryId) {
  return displays.slice().sort((a, b) => (b.id === primaryId) - (a.id === primaryId) || a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
}

// Aceita só o que conhecemos; qualquer arquivo estragado vira "uma tela"
function sanitize(raw) {
  const out = { auto: true, screens: [] };
  if (!raw || typeof raw !== 'object') return out;
  out.auto = raw.auto !== false;
  const seen = new Set();
  for (const s of Array.isArray(raw.screens) ? raw.screens.slice(0, 12) : []) {
    if (!s || !Number.isFinite(s.id) || seen.has(s.id) || !VALID.has(s.section)) continue;
    const b = s.bounds;
    const ok = b && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(b[k]));
    seen.add(s.id);
    out.screens.push({ id: s.id, bounds: ok ? rect(b) : null, section: s.section });
  }
  return out;
}

// Liga cada escolha salva a um monitor conectado: pelo id e, se o Windows trocou o id, pela mesma posição e tamanho.
// O primeiro item é o da janela principal. Monitor desligado fica de fora, mas continua salvo.
function plan(config, displays, primaryId) {
  const sorted = sortDisplays(displays, primaryId);
  const used = new Set();
  const found = new Map();
  const take = (s, d) => { if (d) { used.add(d.id); found.set(s, d); } };
  config.screens.forEach(s => take(s, sorted.find(d => d.id === s.id)));
  config.screens.filter(s => !found.has(s)).forEach(s => take(s, sorted.find(d => !used.has(d.id) && sameRect(d.bounds, s.bounds))));
  return [...found].map(([saved, display]) => ({ saved, display, section: saved.section }))
    .sort((a, b) => sorted.indexOf(a.display) - sorted.indexOf(b.display));
}

// O que o painel "Telas" mostra
function describe(config, displays, primaryId) {
  const chosen = new Map(plan(config, displays, primaryId).map(p => [p.display.id, p.section]));
  return sortDisplays(displays, primaryId).map((d, i) => ({
    id: d.id, number: i + 1, bounds: rect(d.bounds),
    label: typeof d.label === 'string' ? d.label.slice(0, 40) : '',
    pixels: Math.round(d.bounds.width * (d.scaleFactor || 1)) + ' × ' + Math.round(d.bounds.height * (d.scaleFactor || 1)),
    used: chosen.has(d.id), section: chosen.get(d.id) || DEFAULTS[i] || 'dashboard'
  }));
}

// Junta a escolha nova com a de monitores desligados agora (ex.: notebook fora da mesa).
// Escolher uma tela só desliga a divisão por completo.
function merge(previous, next, displays, primaryId) {
  const clean = sanitize(next);
  const live = new Map(displays.map(d => [d.id, d]));
  const chosen = clean.screens.filter(s => live.has(s.id)).map(s => ({ ...s, bounds: rect(live.get(s.id).bounds) }));
  if (chosen.length < 2) return { auto: clean.auto, screens: [] };
  const matched = new Set(plan(previous, displays, primaryId).map(p => p.saved));
  return { auto: clean.auto, screens: chosen.concat(previous.screens.filter(s => !matched.has(s))) };
}

module.exports = { SECTIONS, VALID, sortDisplays, sanitize, plan, describe, merge };
