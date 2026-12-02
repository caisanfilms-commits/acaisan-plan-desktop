'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../telas');

const mon = (id, x, width = 1920, height = 1080) => ({ id, bounds: { x, y: 0, width, height }, scaleFactor: 1, label: 'M' + id });
const A = mon(1, 0), B = mon(2, -1366, 1366, 768), C = mon(3, 1920);
const cfg = (...s) => T.merge(T.sanitize(null), { auto: true, screens: s.map(([id, section]) => ({ id, section })) }, [A, B, C], 1);
const short = items => items.map(i => i.display.id + ':' + i.section);

test('a tela principal do Windows vem primeiro, depois da esquerda para a direita', () => {
  assert.deepEqual(T.sortDisplays([C, B, A], 1).map(d => d.id), [1, 2, 3]);
});
test('sem configuração ou com arquivo estragado: uma tela', () => {
  for (const raw of [null, 5, {}, { screens: 'x' }, { screens: [{ id: 1, section: 'x"];alert(1)//' }, null] }]) assert.deepEqual(T.sanitize(raw).screens, []);
});
test('2 e 3 telas', () => {
  assert.deepEqual(short(T.plan(cfg([1, 'dashboard'], [2, 'calendar']), [A, B], 1)), ['1:dashboard', '2:calendar']);
  assert.deepEqual(short(T.plan(cfg([3, 'projects'], [1, 'dashboard'], [2, 'calendar']), [A, B, C], 1)), ['1:dashboard', '2:calendar', '3:projects']);
});
test('monitor desligado fica de fora, mas continua salvo', () => {
  const c = cfg([1, 'dashboard'], [2, 'calendar'], [3, 'projects']);
  assert.deepEqual(short(T.plan(c, [A, B], 1)), ['1:dashboard', '2:calendar']);
  const changed = T.merge(c, { auto: true, screens: [{ id: 1, section: 'finance' }, { id: 2, section: 'quotes' }] }, [A, B], 1);
  assert.deepEqual(short(T.plan(changed, [A, B, C], 1)), ['1:finance', '2:quotes', '3:projects']);
});
test('se o Windows trocar o id, reconhece pela posição, sem usar o mesmo monitor duas vezes', () => {
  const c = cfg([1, 'dashboard'], [2, 'calendar']), B2 = { ...B, id: 77 };
  assert.deepEqual(short(T.plan(c, [A, B2], 1)), ['1:dashboard', '77:calendar']);
  const again = T.merge(c, { auto: true, screens: [{ id: 1, section: 'dashboard' }, { id: 77, section: 'clients' }] }, [A, B2], 1);
  assert.equal(again.screens.length, 2);
});
test('escolher uma tela só desliga a divisão', () => {
  const one = T.merge(cfg([1, 'dashboard'], [2, 'calendar']), { auto: true, screens: [{ id: 2, section: 'calendar' }] }, [A, B], 1);
  assert.deepEqual(one.screens, []);
});
test('o painel recebe todos os monitores, com sugestão para os livres', () => {
  const d = T.describe(cfg([1, 'finance'], [3, 'quotes']), [A, B, C, mon(4, 3840)], 1);
  assert.deepEqual(d.map(x => [x.number, x.id, x.used, x.section]), [[1, 1, true, 'finance'], [2, 2, false, 'calendar'], [3, 3, true, 'quotes'], [4, 4, false, 'finance']]);
});
