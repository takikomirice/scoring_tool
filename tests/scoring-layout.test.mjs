// 採点画面の上部navと生徒名の行の並びを、turret d225bf0 の配置に合わせて固定する。
// 実ブラウザでの位置と操作は docs/superpowers/evidence/index-layout/layout.mjs で確認する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const html = readFileSync(new URL('../Index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const body = html.slice(html.indexOf('<body>'), html.indexOf('<script>'));
const ids = fragment => [...fragment.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
function block(start, end) {
  const a = body.indexOf(start), b = body.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start + ' が見つからない');
  return body.slice(a, b);
}

test('上段はタイトル・設定用スプシ・採点テンプレ・まとめて保存の順で、キー操作が最後', () => {
  const nav = block('<nav class="screen-toolbar"', '</nav>');
  assert.deepEqual(ids(nav), ['screenTitle', 'btnOpenRules', 'openTemplateEditorNav', 'btnFlush', 'help-keys']);
  assert.match(nav, /<div class="hint">\s*キー操作/);
  assert.match(html, /\.screen-toolbar \.hint \{ margin-left:auto;/);
  assert.match(nav, /id="btnOpenRules" class="navigation-link"/);
});

test('生徒名の行は左に名前と行/ヘッダ、右に画像と同じ順の操作', () => {
  const bar = block('<div class="student-bar">', '<div class="answers"');
  assert.deepEqual(ids(bar), ['studentName', 'rowIndex', 'headerRowIndex', 'btnOpenTargetSpreadsheet', 'sheetSelect', 'startRowInput',
    'startFromLastRowCheckbox', 'help-start', 'applyStartBtn', 'openSettingsBtn']);
  assert.match(bar, /id="btnOpenTargetSpreadsheet" class="navigation-link"[^>]*>シート<\/button>/);
  assert.match(bar, /<div class="student-controls" aria-label="操作">/);
});

test('前後ボタンは右側に残し、下部の状態は右寄せで説明を添える', () => {
  assert.deepEqual(ids(block('<div class="nav" aria-label="生徒切り替え">', '</div>')), ['btnPrev', 'btnNext']);
  const status = block('<div class="save-status"', '</span>\n        </div>');
  assert.deepEqual(ids(status), ['statusText', 'help-saveStatus']);
  assert.match(html, /\.save-status \{ display:flex; align-items:center; justify-content:flex-end;/);
});

test('移した操作は1つずつで、単独版の対象外の画面・機能を置かない', () => {
  const all = ids(body);
  for (const id of ['btnOpenRules', 'btnOpenTargetSpreadsheet', 'sheetSelect', 'startRowInput', 'startFromLastRowCheckbox', 'applyStartBtn', 'openSettingsBtn', 'btnFlush', 'openTemplateEditorNav', 'statusText', 'btnPrev', 'btnNext']) {
    assert.equal(all.filter(x => x === id).length, 1, id);
  }
  assert.doesNotMatch(body, /管理画面|名前の自動表示|refreshNamesBtn|scoringSettingsLink|scoringOperationLink/);
});
