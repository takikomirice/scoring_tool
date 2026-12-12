// テンプレート編集画面の単体試験。
// 公開入口（scoringGetTemplateTable など）は工程0の無改変v2サンプルから作った固定応答で模す。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {samplePack} from './helpers/scoring-contract.mjs';
import {scoringEnvironment} from './helpers/scoring-environment.mjs';

const {context: gas} = scoringEnvironment();
const source = gas.doGet({parameter: {page: 'templates'}}).getContent();
const plain = value => JSON.parse(JSON.stringify(value));

/** scoringGetTemplateTable() の固定応答。turret の読取結果と同じく各ルールに元の行番号を添える。 */
export function templateTableResponse(revision = 'rev-1') {
  let row = 2;
  return {
    revision, url: 'https://docs.google.com/spreadsheets/d/settings/edit#gid=1',
    templates: samplePack().templates.map(t => ({...t, rules: t.rules.map(r => ({...r, sheetRow: row++}))}))
  };
}

function editor(initial = {revision: 'v1', templates: [], url: 'https://docs.google.com/test'}, confirm = () => true) {
  const elements = new Map(), calls = [], events = {};
  function element(tag = 'div') {
    return {tagName: tag.toUpperCase(), value: '', children: [], style: {}, dataset: {}, attributes: {}, selectionStart: 0, selectionEnd: 0,
      addEventListener(k, f) { this['on' + k] = f; }, setAttribute(k, v) { this.attributes[k] = String(v); }, getAttribute(k) { return this.attributes[k]; },
      removeAttribute(k) { delete this.attributes[k]; }, replaceChildren() { this.children = []; }, appendChild(e) { e.parentNode = this; this.children.push(e); },
      get options() { return this.children; }, focus() { document.activeElement = this; }, select() { this.selectionStart = 0; this.selectionEnd = this.value.length; },
      setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
      get id() { return this._id; }, set id(v) { this._id = v; elements.set(v, this); }, showModal() { this.open = true; }, close() { this.open = false; }};
  }
  const document = {getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); }, createElement: element, addEventListener(k, f) { events['document:' + k] = f; }};
  const window = {__TEMPLATE_EDITOR_TEST__: true, confirm: message => confirm(message), addEventListener(k, f) { events[k] = f; }};
  const run = {get run() {
    const chain = {withSuccessHandler(f) { this.success = f; return this; }, withFailureHandler(f) { this.failure = f; return this; }};
    return new Proxy(chain, {get: (o, k) => k in o ? o[k] : payload => calls.push({method: k, payload: plain(payload ?? null), success: o.success, failure: o.failure})});
  }};
  // 専用ページとして動くことを確かめるため、parent は渡さない（参照すると ReferenceError）。
  const c = vm.createContext({document, window, navigator: {}, console, TextDecoder, google: {script: run}});
  for (const m of source.matchAll(/id="([^"]+)"/g)) document.getElementById(m[1]);
  vm.runInContext(source.match(/<script>([\s\S]*?)<\/script>/)[1], c);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'scoringGetTemplateTable');
  calls[0].success(initial);
  return {h: window.templateEditor, e: elements, calls, events};
}
function cell(p, row, col) { return p.e.get('rules').children[row].children[col + 1].children[0]; }
function key(el, name, extra = {}) { const event = {key: name, prevented: false, preventDefault() { this.prevented = true; }, ...extra}; el.onkeydown(event); return event; }
function type(el, value) { el.value = value; el.oninput({target: el}); }
function rpcCount(p, method) { return p.calls.filter(c => c.method === method).length; }

// ---- 専用画面としての構成 ----

test('the editor is a standalone page with its own palette, title and direct server calls', () => {
  assert.match(source, /^<!doctype html>\s*<html lang="ja">\s*<head>/);
  assert.match(source, /<title>採点テンプレ作成<\/title>/);
  assert.match(source, /<style id="app-theme">\s*:root\{[^}]*--teal:#394fd2/);
  const used = new Set([...source.matchAll(/var\(--([a-z-]+)/g)].map(m => m[1]));
  const defined = new Set([...source.match(/<style id="app-theme">([\s\S]*?)<\/style>/)[1].matchAll(/--([a-z-]+):/g)].map(m => m[1]));
  assert.deepEqual([...used].filter(name => !defined.has(name)), []);
  assert.doesNotMatch(source, /parent\.|postMessage|<iframe|<template/);
  assert.equal((source.match(/<script>/g) || []).length, 1);
  for (const method of source.matchAll(/api\('([A-Za-z]+)'/g)) assert.ok(['scoringGetTemplateTable', 'scoringSaveTemplateTable', 'scoringValidateTemplateTable', 'scoringPreviewTemplate'].includes(method[1]), method[1]);
});

test('the unmodified turret v2 sample opens from the template-table response', () => {
  const response = templateTableResponse(), p = editor(response), t = p.h.getData().templates[0];
  assert.equal(t.name, '生物基礎・記述');assert.equal(p.e.get('templateName').value, '生物基礎・記述');
  assert.equal(p.e.get('templateSelect').children.length, response.templates.length);
  assert.equal(p.e.get('sheetLink').href, response.url);
  const rows = p.e.get('rules').children;assert.equal(rows.length, 2);
  assert.equal(rows[0].children[0].textContent, '1\n(2行)');assert.equal(cell(p, 0, 0).value, '>=2');assert.equal(cell(p, 0, 5).value, 'よくできています。');
  assert.equal(p.e.get('scorePolicies').children[0].children[1].value, '1,2,3');assert.equal(p.e.get('scorePolicies').children[3].children[1].hidden, true);
  assert.equal(p.h.isDirty(), false);
  p.e.get('save').onclick();
  assert.deepEqual(p.calls.at(-1).payload, plain(response));
});

// ---- キーボード選択と文字編集の切替 ----

test('selection arrows and Tab navigate while edit arrows and multiline Enter stay native', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.e.get('addRule').onclick();p.h.selectCell(0, 5);
  assert.equal(key(cell(p, 0, 5), 'ArrowDown').prevented, true);assert.deepEqual(plain(p.h.getSelection()), {row: 1, col: 5, anchorRow: 1, anchorCol: 5});
  assert.equal(key(cell(p, 1, 5), 'F2').prevented, true);assert.equal(key(cell(p, 1, 5), 'ArrowLeft').prevented, false);assert.equal(key(cell(p, 1, 5), 'Enter').prevented, false);
  type(cell(p, 1, 5), '改行\n文言');key(cell(p, 1, 5), 'Tab');assert.equal(p.h.getData().templates[0].rules[1].outputs[0], '改行\n文言');assert.equal(p.h.getSelection().col, 6);
  key(cell(p, 1, 6), 'Enter');type(cell(p, 1, 6), '取消');key(cell(p, 1, 6), 'Escape');assert.equal(p.h.getData().templates[0].rules[1].outputs[1], '');assert.equal(cell(p, 1, 6).value, '');
});

test('direct typing replaces the selection, one edit has one undo, and IME does not navigate', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.h.selectCell(0, 5);p.h.pasteCells('以前');
  let el = cell(p, 0, 5);assert.equal(key(el, '新').prevented, false);assert.equal(el.selectionStart, 0);assert.equal(el.selectionEnd, 2);type(el, '新');key(el, 'Tab');
  assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '新');p.h.undo();assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '以前');p.h.redo();assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '新');
  p.h.selectCell(0, 5);el = cell(p, 0, 5);el.oncompositionstart();assert.equal(key(el, 'Enter', {isComposing: true, keyCode: 229}).prevented, false);assert.equal(key(el, 'ArrowRight', {isComposing: true}).prevented, false);type(el, '日本語');el.oncompositionend();key(el, 'Tab');assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '日本語');
});

test('IME composition does not consume Escape, undo, arrows or the confirm Enter', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.h.selectCell(0, 5);const el = cell(p, 0, 5);el.oncompositionstart();
  for (const name of ['Enter', 'Escape', 'ArrowLeft', 'Tab', 'z']) assert.equal(key(el, name, {ctrlKey: name === 'z', isComposing: true}).prevented, false);
  type(el, '漢字');el.oncompositionend();key(el, 'Escape');assert.equal(el.value, '');assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '');
});

test('Shift arrows select a rectangle, copy uses TSV, and range deletion is one undo', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.h.selectCell(0, 5);p.h.pasteCells('one\t0\ntwo\tthree');p.h.selectCell(0, 5);
  key(cell(p, 0, 5), 'ArrowRight', {shiftKey: true});key(cell(p, 0, 6), 'ArrowDown', {shiftKey: true});assert.equal(p.h.copyCells(), 'one\t0\ntwo\tthree');
  assert.match(p.e.get('gridPosition').textContent, /2行×2列を選択/);
  key(cell(p, 1, 6), 'Delete');assert.deepEqual(plain(p.h.getData().templates[0].rules.map(r => r.outputs)), [['', '', ''], ['', '', '']]);p.h.undo();assert.equal(p.h.copyCells(), 'one\t0\ntwo\tthree');
});

// ---- 範囲貼付けと取消し ----

test('rectangular TSV paste preserves blanks, zero and quotes and rejects partial invalid operations', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.h.selectCell(0, 5);
  p.h.pasteCells('"a\tb\n""引用"""\t0\t\nsecond\t\tlast\n');const t = p.h.getData().templates[0];assert.equal(t.rules.length, 2);assert.deepEqual(plain(t.rules[0].outputs), ['a\tb\n"引用"', '0', '']);
  const before = JSON.stringify(t.rules);assert.throws(() => p.h.pasteCells('x\ty\tz\tw'), /8列|右端/);assert.equal(JSON.stringify(t.rules), before);
  p.h.selectCell(0, 0);assert.throws(() => p.h.pasteCells('1\t>=2\n3\t不正'), /条件/);assert.equal(JSON.stringify(t.rules), before);
  assert.throws(() => p.h.pasteCells('1\t2\n3'), /列数|矩形/);assert.equal(JSON.stringify(t.rules), before);
  p.h.undo();assert.equal(t.rules.length, 1);assert.deepEqual(plain(t.rules[0].outputs), ['', '', '']);p.h.redo();assert.equal(t.rules.length, 2);
});

test('undoing a paste over the loaded v2 rules restores every cell and the selection', () => {
  const p = editor(templateTableResponse()), t = p.h.getData().templates[0], original = JSON.stringify(t.rules);
  p.h.selectCell(0, 0);p.h.pasteCells('3\t3\n1\t1\n0\t0');
  assert.equal(t.rules.length, 3);assert.deepEqual(plain(t.rules[2].conditions.slice(0, 2)), ['0', '0']);assert.equal(t.rules[1].outputs[0], '用語と根拠を確認して、説明を具体的にしましょう。');
  assert.equal(p.h.isDirty(), true);assert.equal(p.e.get('undo').disabled, false);
  p.e.get('undo').onclick();assert.equal(JSON.stringify(t.rules), original);assert.deepEqual(plain(p.h.getSelection()), {row: 0, col: 0, anchorRow: 0, anchorCol: 0});
  assert.equal(p.e.get('redo').disabled, false);p.e.get('redo').onclick();assert.equal(t.rules.length, 3);
  assert.equal(rpcCount(p, 'scoringSaveTemplateTable'), 0);
});

test('native clipboard events act on ranges, but remain native while editing', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.h.selectCell(0, 5);
  let el = cell(p, 0, 5), prevented = false;el.onpaste({clipboardData: {getData: () => '日本語\t0\n次の行\t"a\nb"'}, preventDefault() { prevented = true; }});assert.equal(prevented, true);
  el = cell(p, 0, 5);let copied;el.oncopy({clipboardData: {setData(kind, value) { assert.equal(kind, 'text/plain');copied = value; }}, preventDefault() {}});assert.equal(copied, '日本語\t0\n次の行\t"a\nb"');
  const before = JSON.stringify(p.h.getData());el.onpaste({clipboardData: {getData: () => '1\t2\n3'}, preventDefault() {}});assert.equal(JSON.stringify(p.h.getData()), before);assert.match(p.e.get('status').textContent, /列数/);
  key(el, 'F2');prevented = false;el.onpaste({clipboardData: {getData: () => 'native paste'}, preventDefault() { prevented = true; }});assert.equal(prevented, false);
  el.oncopy({clipboardData: {setData() { assert.fail('editing copy must be native'); }}, preventDefault() { assert.fail('editing copy must be native'); }});
});

test('clipboard round-trip keeps the final blank row in a one-column range', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.e.get('addRule').onclick();p.h.selectCell(0, 5);p.h.pasteCells('first');p.h.selectCell(0, 5);key(cell(p, 0, 5), 'ArrowDown', {shiftKey: true});
  assert.deepEqual(plain(p.h.readRectangle(p.h.copyCells())), [['first'], ['']]);
});

test('the undo button immediately cancels a pending first edit as one operation', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.h.selectCell(0, 5);assert.equal(p.e.get('undo').disabled, true);
  const el = cell(p, 0, 5);key(el, 'F2');type(el, 'pending');assert.equal(p.e.get('undo').disabled, false);p.e.get('undo').onclick();assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '');assert.equal(cell(p, 0, 5).value, '');assert.equal(p.e.get('redo').disabled, false);
  p.e.get('redo').onclick();assert.equal(p.h.getData().templates[0].rules[0].outputs[0], 'pending');
});

// ---- テンプレート・行の操作、点数制限、出力別表示 ----

test('new, duplicate, rename and reordered rules preserve entered outputs', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.e.get('addRule').onclick();
  const t = p.h.getData().templates[0];t.rules[0].outputs[0] = 'first';t.rules[1].outputs[0] = 'second';
  p.e.get('rules').children[1].children.at(-1).children[0].onclick();assert.equal(t.rules[0].outputs[0], 'second');
  p.e.get('duplicateTemplate').onclick();assert.equal(p.h.getData().templates.length, 2);assert.equal(p.h.getData().templates[1].rules[0].outputs[0], 'second');assert.notEqual(p.h.getData().templates[1].name, t.name);
  const name = p.e.get('templateName');name.value = '改名後';name.oninput.call(name);assert.equal(p.h.getData().templates[1].name, '改名後');assert.equal(p.e.get('templateSelect').children[1].textContent, '改名後');
  p.e.get('deleteTemplate').onclick();assert.deepEqual(p.h.getData().templates.map(x => x.name), [t.name]);
});

test('duplicating a loaded template drops source sheet rows but keeps visibility and policy', () => {
  const p = editor(templateTableResponse());p.e.get('duplicateTemplate').onclick();
  const [source, copy] = p.h.getData().templates.slice(-2);
  assert.match(copy.name, /のコピー$/);assert.ok(copy.rules.every(r => r.sheetRow === undefined));assert.equal(source.rules[0].sheetRow, 2);
  assert.deepEqual(plain(copy.scorePolicy), plain(source.scorePolicy));assert.deepEqual(plain(copy.rules.map(r => r.outputVisible)), plain(source.rules.map(r => r.outputVisible)));
});

test('new templates default to five unrestricted policies and independent output visibility', () => {
  const p = editor();p.e.get('newTemplate').onclick();const t = p.h.getData().templates[0];
  assert.deepEqual(plain(t.scorePolicy), Array.from({length: 5}, () => ({mode: 'any'})));
  assert.deepEqual(plain(t.rules[0].outputVisible), [true, true, true]);
  const tr = p.e.get('rules').children[0];assert.equal(tr.children.length, 14);
  const show2 = tr.children[10].children[0];show2.checked = false;show2.onchange();assert.deepEqual(plain(t.rules[0].outputVisible), [true, false, true]);assert.equal(t.rules[0].enabled, true);
  const use = tr.children[12].children[0];use.checked = false;use.onchange();assert.equal(t.rules[0].enabled, false);assert.equal(tr.className, 'disabled-rule');
  p.h.undo();assert.equal(t.rules[0].enabled, true);
});

test('checkbox and policy controls keep native keys; row deletion and duplication are one undo', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.h.selectCell(0, 5);p.h.pasteCells('first\nsecond');p.h.selectCell(1, 5);
  const tr = p.e.get('rules').children[1];assert.equal(tr.children[9].children[0].onkeydown, undefined);assert.equal(p.e.get('scorePolicies').children[0].children[0].children[0].onkeydown, undefined);
  tr.children.at(-1).children[2].onclick();assert.equal(p.h.getData().templates[0].rules.length, 3);assert.equal(p.h.getSelection().row, 2);p.h.undo();assert.equal(p.h.getData().templates[0].rules.length, 2);assert.equal(p.h.getSelection().row, 1);
  p.e.get('rules').children[1].children.at(-1).children[3].onclick();assert.equal(p.h.getData().templates[0].rules.length, 1);assert.equal(p.h.getSelection().row, 0);p.h.undo();assert.equal(p.h.getData().templates[0].rules[1].outputs[0], 'second');assert.equal(p.h.getSelection().row, 1);
});

test('row operations retain focus on moved data and undo restores the original selection', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.h.selectCell(0, 5);p.h.pasteCells('first\nsecond');p.h.selectCell(1, 5);
  p.e.get('rules').children[1].children.at(-1).children[0].onclick();assert.equal(p.h.getSelection().row, 0);assert.equal(p.h.getSelection().col, 5);assert.equal(p.h.getData().templates[0].rules[0].outputs[0], 'second');
  p.h.undo();assert.equal(p.h.getSelection().row, 1);assert.equal(p.h.getData().templates[0].rules[1].outputs[0], 'second');
});

test('input policy controls accept finite values, block invalid saves and keep duplicate drafts', () => {
  const p = editor();p.e.get('newTemplate').onclick();let box = p.e.get('scorePolicies').children[0], mode = box.children[0].children[0], values = box.children[1];mode.value = 'list';mode.onchange();values.value = '-1,0,2.5';values.oninput();
  assert.deepEqual(plain(p.h.getData().templates[0].scorePolicy[0]), {mode: 'list', values: [-1, 0, 2.5]});assert.equal(values.hidden, false);
  values.value = '1,不正';values.oninput();const count = p.calls.length;p.e.get('save').onclick();assert.equal(p.calls.length, count);assert.match(p.e.get('status').textContent, /数値/);
  p.e.get('duplicateTemplate').onclick();box = p.e.get('scorePolicies').children[0];assert.equal(box.children[1].value, '1,不正');p.e.get('save').onclick();assert.equal(p.calls.length, count);
  for (const text of ['NaN', 'Infinity', '1,1', '1,', '']) assert.throws(() => p.h.parsePolicy(text));assert.deepEqual(plain(p.h.parsePolicy('0 -.5 1.5')), [0, -.5, 1.5]);
});

test('loaded finite policy numbers in scientific notation save unchanged', () => {
  const scorePolicy = [{mode: 'list', values: [1e-7, 1e21]}, ...Array.from({length: 4}, () => ({mode: 'any'}))];
  const p = editor({revision: 'imported', url: '#', templates: [{name: '指数表記', scorePolicy, rules: []}]});
  assert.equal(p.e.get('scorePolicies').children[0].children[1].value, '1e-7,1e+21');p.e.get('save').onclick();assert.equal(p.calls.at(-1).method, 'scoringSaveTemplateTable');assert.deepEqual(p.calls.at(-1).payload.templates[0].scorePolicy, scorePolicy);
  assert.deepEqual(plain(p.h.parsePolicy('-1e-7,2E+3')), [-1e-7, 2000]);assert.throws(() => p.h.parsePolicy('1e309'));
});

// ---- 列ヘルプとAI依頼文 ----

test('AI help carries current input policy and independent output matching rules', () => {
  const p = editor();p.e.get('newTemplate').onclick();
  p.e.get('help').onclick();assert.equal(p.e.get('helpDialog').open, true);assert.equal(p.e.get('aiText').value, p.h.aiText(p.h.getData().templates[0]));assert.match(p.e.get('aiText').value, /枠1 = 制限なし/);
const t = p.h.getData().templates[0];t.scorePolicy[0] = {mode: 'list', values: [-1, 0, 2.5]};const text = p.h.aiText(t);
  assert.match(text, /カンマ区切り8列のCSV/);assert.match(text, /枠1 = -1,0,2.5/);assert.match(text, /枠2 = 制限なし/);assert.match(text, /出力1〜3それぞれ/);assert.match(text, /未入力/);assert.match(text, /一致しない.*空欄/);
  for (const field of ['採点・フィードバックの目的', '評価対象者', '課題・提出物', '条件・前提', '採点基準', '文言を読む相手', '口調・長さ', '枠1で評価する内容', '出力3に入れる内容']) assert.ok(text.includes(field));
  assert.ok((text.match(/「　　　」/g) || []).length >= 17);
});

test('every column header has its own help', () => {
  const head = source.match(/<thead>([\s\S]*?)<\/thead>/)[1];
  for (const label of ['順番', '枠1', '出力1', '表示1', '使用']) assert.match(head, new RegExp('<th>' + label + '<button type="button" class="context-help"[^>]*data-help-body="[^"]+"'));
});

// ---- CSV・TSV取込（確認→末尾へ追加→保存） ----

test('import shows a confirmation first, appends at the end, and writes nothing until save', () => {
  const p = editor(templateTableResponse()), t = p.h.getData().templates[0], before = JSON.stringify(t.rules), calls = p.calls.length;
  p.e.get('pasteText').value = '枠1,枠2,枠3,枠4,枠5,出力1,出力2,出力3\n0,,,,,"0点です。\n再提出してください。",,補足';p.e.get('previewPaste').onclick();
  assert.equal(JSON.stringify(t.rules), before);assert.equal(p.e.get('pastePreview').hidden, false);assert.match(p.e.get('pasteSummary').textContent, /CSV：1行（見出し1行を除外）/);
  assert.equal(p.calls.length, calls);
  p.e.get('appendPaste').onclick();
  assert.equal(t.rules.length, 3);assert.deepEqual(plain(t.rules[0]), JSON.parse(before)[0]);assert.deepEqual(plain(t.rules[2].outputs), ['0点です。\n再提出してください。', '', '補足']);assert.equal(t.rules[2].sheetRow, undefined);
  assert.equal(p.calls.length, calls);assert.equal(p.h.isDirty(), true);assert.equal(p.e.get('appendPaste').disabled, true);
  p.e.get('save').onclick();const save = p.calls.at(-1);assert.equal(save.method, 'scoringSaveTemplateTable');assert.equal(save.payload.revision, 'rev-1');assert.equal(save.payload.templates[0].rules.length, 3);
  p.h.undo();assert.equal(JSON.stringify(t.rules), before);
});

test('paste adds only complete rows and preserves zero and empty cells', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.e.get('pasteText').value = '>=2\t>=2\t\t\t\tよくできています\t0\t';p.e.get('previewPaste').onclick();p.e.get('appendPaste').onclick();
  assert.equal(p.h.getData().templates[0].rules.length, 1);assert.deepEqual(plain(p.h.getData().templates[0].rules[0].outputs), ['よくできています', '0', '']);
  p.e.get('pasteText').value = 'bad';p.e.get('previewPaste').onclick();p.e.get('appendPaste').onclick();assert.equal(p.h.getData().templates[0].rules.length, 1);
});

test('an invalid condition found after confirmation adds no rows', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.e.get('pasteText').value = '1,2,,,,良い,,\n不正,,,,,悪い,,';p.e.get('previewPaste').onclick();
  assert.equal(p.e.get('appendPaste').disabled, false);const before = JSON.stringify(p.h.getData());
  p.e.get('appendPaste').onclick();assert.equal(JSON.stringify(p.h.getData()), before);assert.match(p.e.get('status').textContent, /条件/);assert.match(p.e.get('pasteText').value, /不正/);
});

test('CSV guide is prefilled, excluded on import, and never drops headerless data', () => {
  const p = editor(), header = '枠1,枠2,枠3,枠4,枠5,出力1,出力2,出力3';
  assert.equal(p.e.get('pasteText').value, header + '\n');assert.equal(p.h.parseTable(header).length, 0);
  const row = '>=2,>=2,,,,よくできています,0,';
  for (const text of [row, header + '\n' + row, '﻿' + header + '\r\n' + header + '\r\n' + row, '"' + header.split(',').join('","') + '"\n' + row]) {
    const rules = p.h.parseTable(text);assert.equal(rules.length, 1);assert.deepEqual(plain(rules[0].outputs), ['よくできています', '0', '']);
  }
  assert.equal(p.h.parseTable(header + '\n' + row.replaceAll(',', '\t')).length, 1);
  assert.throws(() => p.h.parseTable(header + '\n' + row + '\n' + header), /3行目.*見出し/);
});

test('CSV and TSV handle quoted comma, quotation and line breaks; errors report physical lines', () => {
  const p = editor(), header = p.e.get('pasteText').value;
  assert.equal(p.h.parseTable('1,2,,,,"a,b\r\n""引用""",0,')[0].outputs[0], 'a,b\r\n"引用"');
  assert.deepEqual(plain(p.h.parseTable('1\t2\t\t\t\t"a,b\n""引用"""\t0\t')[0].outputs), ['a,b\n"引用"', '0', '']);
  assert.throws(() => p.h.parseTable(header + '1,2,,,,"a\r\nb",0,\r\nbad'), /4行目は1列/);
  assert.throws(() => p.h.parseTable('1,2,,,,a"b,0,'), /引用符/);
  assert.throws(() => p.h.parseTable('1,2,,,,"a"x,0,'), /余分/);
  assert.throws(() => p.h.parseTable('1,2,,,,"閉じていない'), /引用符が閉じていません/);
  assert.throws(() => p.h.parseTable('1,2,,,,a,0,,extra'), /9列/);
});

test('editor table round-trips multiline cells and zero, and rejects misaligned AI output', () => {
  const p = editor(), rules = [{conditions: ['>=2', '<=3', '', '', ''], outputs: ['0', '改行\nと"引用"', 'タブ\t文言']}];
  const result = p.h.parseTable(p.h.tableText({rules}));assert.deepEqual(plain(result[0].outputs), rules[0].outputs);
  assert.equal(result[0].conditions[0], '>=2');assert.throws(() => p.h.parseTable('>=2,>=2,よくできています'), /8列/);
});

test('preview is non-destructive and changing input or target prevents stale import', () => {
  const p = editor();p.e.get('newTemplate').onclick();const t = p.h.getData().templates[0];
  t.rules[0].outputs[0] = '既存';p.e.get('pasteText').value = '1,2,,,,追加,,';p.e.get('previewPaste').onclick();
  assert.equal(t.rules.length, 1);assert.equal(p.e.get('appendPaste').disabled, false);
  p.e.get('pasteText').value = '1,2,,,,変更,,';p.e.get('appendPaste').onclick();assert.equal(t.rules.length, 1);
  p.e.get('pasteText').oninput();assert.equal(p.e.get('appendPaste').disabled, true);
  p.e.get('previewPaste').onclick();p.e.get('newTemplate').onclick();p.e.get('appendPaste').onclick();assert.equal(t.rules.length, 1);
  p.e.get('previewPaste').onclick();p.e.get('appendPaste').onclick();assert.equal(p.h.getData().templates[1].rules[0].outputs[0], '変更');
  assert.match(p.e.get('pasteText').value, /^枠1,枠2/);
});

test('CSV/TSV files decode UTF-8 and Shift_JIS, enforce 5MB, preview only and ignore late results', async () => {
  const p = editor();p.e.get('newTemplate').onclick();const bytes = new TextEncoder().encode('1,2,,,,日本語,,');
  p.e.get('csvFile').files = [{size: bytes.length, arrayBuffer: async () => bytes.buffer}];
  await p.e.get('csvFile').onchange();assert.match(p.e.get('pasteSummary').textContent, /CSV：1行/);assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '');
  const tsv = new TextEncoder().encode('1\t2\t\t\t\t"タブ,区切り"\t\t');
  p.e.get('csvFile').files = [{size: tsv.length, arrayBuffer: async () => tsv.buffer}];await p.e.get('csvFile').onchange();assert.match(p.e.get('pasteSummary').textContent, /タブ区切り/);
  let finish;p.e.get('csvFile').files = [{size: 1, arrayBuffer: () => new Promise(r => finish = r)}];const pending = p.e.get('csvFile').onchange();
  p.e.get('pasteText').value = '手入力';p.e.get('pasteText').oninput();finish(bytes.buffer);await pending;assert.equal(p.e.get('pasteText').value, '手入力');
  p.e.get('csvFile').files = [{size: 5 * 1024 * 1024 + 1}];await p.e.get('csvFile').onchange();assert.match(p.e.get('status').textContent, /5MB/);
  assert.throws(() => p.h.readRectangle('x'.repeat(5 * 1024 * 1024 + 1)), /5MB/);
  const invalid = Uint8Array.from([0xff]);p.e.get('csvFile').files = [{size: 1, arrayBuffer: async () => invalid.buffer}];await p.e.get('csvFile').onchange();assert.match(p.e.get('status').textContent, /文字コード/);
  const sjis = Uint8Array.from([...Buffer.from('1,2,,,,'), 0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 44, 44]);
  p.e.get('csvFile').files = [{size: sjis.length, arrayBuffer: async () => sjis.buffer}];p.e.get('csvEncoding').value = 'shift_jis';await p.e.get('csvEncoding').onchange();assert.match(p.e.get('pasteText').value, /日本語/);
  assert.equal(p.calls.length, 1);
});

// ---- 編集途中の表での検査・試算 ----

test('validation and preview send the unsaved table being edited', () => {
  const p = editor(templateTableResponse());p.h.selectCell(1, 5);const el = cell(p, 1, 5);key(el, 'F2');type(el, '編集中の文言');
  p.e.get('validate').onclick();let call = p.calls.at(-1);
  assert.equal(call.method, 'scoringValidateTemplateTable');assert.equal(call.payload.templates[0].rules[1].outputs[0], '編集中の文言');assert.equal(call.payload.revision, undefined);
  call.success({ok: true, complete: false, issues: [{severity: 'warning', message: '生物基礎・記述: ルール2の出力1が重複します。', sheetRow: 3, example: [2, 2, 2, null, null]}]});
  assert.equal(p.e.get('issues').children[0].textContent, '生物基礎・記述: ルール2の出力1が重複します。（シート3行） 例: 枠1=2、枠2=2、枠3=2、枠4=未入力、枠5=未入力');
  assert.match(p.e.get('status').textContent, /一部のみ検査：1件/);
  p.e.get('previewScore0').value = '0';p.e.get('previewScore1').value = '3';p.e.get('preview').onclick();call = p.calls.at(-1);
  assert.equal(call.method, 'scoringPreviewTemplate');assert.equal(call.payload.template.rules[1].outputs[0], '編集中の文言');assert.deepEqual(call.payload.scores, ['0', '3', '', '', '']);
  call.success({outputs: ['編集中の文言', '', '0']});assert.equal(p.e.get('previewResult').textContent, '出力1: 編集中の文言\n出力2: （空欄）\n出力3: 0');
  assert.equal(rpcCount(p, 'scoringSaveTemplateTable'), 0);assert.equal(p.h.isDirty(), true);
});

// ---- 版競合・通信失敗後の入力保持 ----

test('conflicting save keeps every draft and unlocks the editor', () => {
  const p = editor();p.e.get('newTemplate').onclick();p.h.getData().templates[0].rules[0].outputs[0] = '手入力';p.e.get('save').onclick();
  assert.equal(p.calls.at(-1).payload.revision, 'v1');assert.equal(p.e.get('work').disabled, true);p.calls.at(-1).failure(Error('変更されています'));
  assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '手入力');assert.equal(p.h.isDirty(), true);assert.equal(p.e.get('work').disabled, false);
  let prevented = false;p.events.beforeunload({preventDefault() { prevented = true; }});assert.equal(prevented, true);
});

test('validation, preview and save failures keep the table, policy drafts, history and import text', () => {
  const p = editor(templateTableResponse()), t = p.h.getData().templates[0];
  p.h.selectCell(0, 5);p.h.pasteCells('変更した文言');
  const values = p.e.get('scorePolicies').children[0].children[1];values.value = '1,2,3,4';values.oninput();
  p.e.get('pasteText').value = '1,,,,,取込待ち,,';p.e.get('previewPaste').onclick();
  const snapshot = JSON.stringify(p.h.getData());
  for (const [button, method] of [['validate', 'scoringValidateTemplateTable'], ['preview', 'scoringPreviewTemplate'], ['save', 'scoringSaveTemplateTable']]) {
    p.e.get(button).onclick();const call = p.calls.at(-1);assert.equal(call.method, method);
    call.failure(Error('通信に失敗しました'));
    assert.equal(JSON.stringify(p.h.getData()), snapshot);assert.equal(p.e.get('work').disabled, false);
    assert.equal(p.e.get('status').textContent, '通信に失敗しました');assert.equal(p.e.get('status').className, 'error');
  }
  assert.equal(p.h.isDirty(), true);assert.equal(t.rules[0].outputs[0], '変更した文言');assert.equal(p.e.get('scorePolicies').children[0].children[1].value, '1,2,3,4');
  assert.equal(p.e.get('pasteText').value, '1,,,,,取込待ち,,');assert.equal(p.e.get('appendPaste').disabled, false);
  p.e.get('undo').onclick();assert.equal(t.rules[0].outputs[0], 'よくできています。');
  p.e.get('save').onclick();const retry = p.calls.at(-1);assert.equal(retry.payload.revision, 'rev-1');
  retry.success(templateTableResponse('rev-2'));assert.equal(p.h.isDirty(), false);assert.equal(p.e.get('status').textContent, 'シートに保存しました。');
});

test('reload asks before discarding edits, keeps them when declined, and a failed reload keeps them too', () => {
  let answer = false;const asked = [];
  const p = editor(templateTableResponse(), message => { asked.push(message); return answer; });
  p.h.selectCell(0, 5);p.h.pasteCells('未保存');const before = p.calls.length;
  p.e.get('reload').onclick();assert.equal(p.calls.length, before);assert.match(asked[0], /破棄/);assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '未保存');
  answer = true;p.e.get('reload').onclick();assert.equal(p.calls.at(-1).method, 'scoringGetTemplateTable');
  p.calls.at(-1).failure(Error('読込に失敗'));assert.equal(p.h.getData().templates[0].rules[0].outputs[0], '未保存');assert.equal(p.h.isDirty(), true);
});
