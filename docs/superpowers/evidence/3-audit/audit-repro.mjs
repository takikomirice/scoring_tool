// 工程3監査の再現テスト（8cbd27c）。各テストは「欠陥が存在する現状の挙動」を確認するため、修正後は失敗するものがある。
// 既定の `node --test` に含めないよう拡張子を .test にしない。実行: node --test docs/superpowers/evidence/3-audit/audit-repro.mjs
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const rootUrl = new URL('../../../../', import.meta.url);
const { saveFixture } = await import(new URL('tests/helpers/scoring-save-fixture.mjs', rootUrl));
const { templateEnvironment } = await import(new URL('tests/helpers/template-environment.mjs', rootUrl));

function client() {
  const html = readFileSync(new URL('Index.html', rootUrl), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const store = new Map();
  const localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k), key: i => [...store.keys()][i], get length() { return store.size; } };
  const window = { __SCORING_TOOL_ENABLE_TEST_HOOKS__: true };
  const calls = []; let success, failure;
  const run = { withSuccessHandler(fn) { success = fn; return this; }, withFailureHandler(fn) { failure = fn; return this; },
    apiSaveRows(payload) { calls.push({ method: 'apiSaveRows', payload, success, failure }); },
    apiSetConfig(payload) { calls.push({ method: 'apiSetConfig', payload, success, failure }); },
    apiGetInitData(payload) { calls.push({ method: 'apiGetInitData', payload, success, failure }); } };
  runInNewContext(script, { window, localStorage, google: { script: { run } }, document: { readyState: 'loading', addEventListener() {} }, console, setTimeout: () => 0, clearTimeout: () => {} });
  const hooks = window.__scoringToolTestHooks;
  const status = { textContent: '', style: {} };
  Object.assign(hooks.els, { statusText: status, studentName: {}, rowIndex: {}, answers: { innerHTML: '', appendChild() {} }, scoreInputs: [], ruleOutInputs: [] });
  return { hooks, store, calls, testWindow: window, status };
}

test('F1 別ブックの同名タブの下書きが「以前の下書きを照合して復元」で現在の採点先へ移り、別ブックへ送信される', () => {
  const { hooks, store, calls, testWindow } = client();
  Object.assign(hooks.state, { config: {}, currentSheet: 'フォームの回答 1', spreadsheetId: 'bookB', sheetId: 9, configRevision: 'r', rows: [], dirty: false });
  // ブックAで正しく識別子が付いた未送信の下書き（旧形式ではない）
  const draftA = { spreadsheetId: 'bookA', sheetId: 4, configRevision: 'r', scores: ['3', '', '', '', ''], comment: 'A組 5行目の講評', ruleOutputs: ['A組 5行目の講評', '', ''] };
  store.set('gradingDraft:bookA:フォームの回答 1', JSON.stringify({ 5: draftA }));
  let prompt = '';
  testWindow.confirm = text => { prompt = text; return true; };
  hooks.restoreLegacyDrafts_();
  assert.match(prompt, /bookA/); // 確認文は生のキーとJSONを並べるだけ
  const moved = JSON.parse(store.get('gradingDraft:bookB:フォームの回答 1'))['5'];
  assert.equal(moved.spreadsheetId, 'bookB'); // ブックAの採点がブックBの識別子に付け替わる
  hooks.flushPendingEdits(false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.spreadsheetId, 'bookB');
  assert.equal(calls[0].payload.rows[0].rowNumber, 5);
  assert.equal(calls[0].payload.rows[0].scores[0], '3');
  assert.equal(calls[0].payload.rows[0].comment, 'A組 5行目の講評');
  // 元のブックAの下書きも残るため、Aへ戻ると二重に保存される
  assert.ok(store.has('gradingDraft:bookA:フォームの回答 1'));
});

test('F1b サーバは付け替えた下書きをブックBへそのまま書き込む（別ブックの得点・講評が別の生徒に入る）', () => {
  const { save, row, other, answer, props, context } = saveFixture();
  // 採点先をBへ変更（同名タブ「回答」）
  props.set('TARGET_SPREADSHEET_ID', other.getId());
  const otherSheet = other.getSheetByName('回答');
  const cfg = context.apiGetConfig();
  context.scoringResolveSaveConfig_(cfg, context.buildHeaderMeta_(otherSheet.rows[0]));
  const revision = context.scoringConfigRevision_(cfg);
  const result = context.saveScoringRows_({ spreadsheetId: other.getId(), sheetId: otherSheet.getSheetId(), sheetName: '回答',
    rows: [{ rowNumber: 5, configRevision: revision, scores: [3, '', '', '', ''], comment: 'A組 5行目の講評', ruleOutputs: ['A組 5行目の講評', '', ''] }] });
  assert.equal(result.ok, true);
  assert.equal(otherSheet.rows[4][2], 3);
  assert.equal(otherSheet.rows[4][4], 'A組 5行目の講評');
  assert.notEqual(answer, otherSheet);
});

test('F2 開始行の変更だけで列の版が変わり、未送信の下書きが保存不可になる', () => {
  const { context, props, answer, target } = saveFixture();
  const cfg1 = context.apiGetConfig();
  context.scoringResolveSaveConfig_(cfg1, context.buildHeaderMeta_(answer.rows[0]));
  const before = context.scoringConfigRevision_(cfg1);
  // 画面の「開始行」→適用 は apiSetConfig(startRow) を呼ぶ
  const saved = JSON.parse(props.get('CONFIG')); saved.startRow = 3; props.set('CONFIG', JSON.stringify(saved));
  const cfg2 = context.apiGetConfig();
  context.scoringResolveSaveConfig_(cfg2, context.buildHeaderMeta_(answer.rows[0]));
  const after = context.scoringConfigRevision_(cfg2);
  assert.notEqual(before, after); // 書込列は不変だが版が変わる
  const result = context.saveScoringRows_({ spreadsheetId: target.getId(), sheetId: answer.getSheetId(), sheetName: '回答',
    rows: [{ rowNumber: 10, configRevision: before, scores: [1, '', '', '', ''], ruleOutputs: ['x', '', ''] }] });
  assert.equal(result.results[0].ok, false);
  assert.match(result.results[0].error, /列設定を照合できません/);
});

test('F2b 版が古い下書きのある行を編集すると行移動できず、理由の表示も「ローカル保存エラー」で上書きされる', () => {
  const { hooks, store, status } = client();
  Object.assign(hooks.state, { config: {}, currentSheet: '回答', spreadsheetId: 'book', sheetId: 4, configRevision: 'new', rows: [{ rowNumber: 2, scores: [], displays: [] }, { rowNumber: 3, scores: [], displays: [] }], currentIndex: 0, dirty: true });
  hooks.els.scoreInputs = Array.from({ length: 5 }, (_, i) => ({ value: i ? '' : '4' }));
  hooks.els.ruleOutInputs = Array.from({ length: 3 }, () => ({ value: '' }));
  store.set('gradingDraft:book:回答', JSON.stringify({ 2: { spreadsheetId: 'book', sheetId: 4, configRevision: 'old', scores: ['1'], comment: '', ruleOutputs: ['', '', ''] } }));
  // 画面上は古い下書きを表示しない（loadPendingEditFromLocalStorage は null）。利用者が再入力して次へ進もうとする
  // moveRow は非公開のため、同じ saveCurrentRowForFlush_ を通る flush 前の退避経路で確認する
  hooks.flushPendingEdits(false);
  assert.equal(status.textContent, '状態: ローカル保存エラー');
  assert.equal(hooks.state.saving, false);
  assert.equal(JSON.parse(store.get('gradingDraft:book:回答'))['2'].scores[0], '1'); // 新しい入力4は保存されない
});

test('F3 テンプレの読取は tryLock(0)。保存がロックを保持中のテンプレ選択・一覧取得は即失敗する（turretと同じ）', () => {
  const { c } = templateEnvironment();
  const lock = c.LockService.getScriptLock();
  assert.equal(lock.tryLock(), true); // 保存側が保持中
  assert.throws(() => c.scoringGetRuleTemplates(), /別の処理を実行中です/);
  lock.releaseLock();
});

test('F4 一致なしの自動評価は、テンプレに無い出力枠（非表示の枠を含む）を空文字で保存し既存講評を消す（既存挙動）', () => {
  const { save, row, answer } = saveFixture();
  answer.rows[5][5] = '教員が手で書いた改善点';
  const result = save([row(6, { scores: [1, '', '', '', ''], comment: '自動講評', ruleOutputs: ['自動講評', '', ''] })]);
  assert.equal(result.ok, true);
  assert.equal(answer.rows[5][5], ''); // 出力3の列Fが空欄に上書きされる
});

test('F6 得点列に既存の文字（欠・未提出など）がある行は、講評だけを直しても保存できない（旧版・turretは保存できた）', () => {
  const { save, row, answer } = saveFixture();
  answer.rows[3][2] = '欠';
  // 画面は既存セル値を得点欄に表示し、そのまま送る。利用者は講評だけを書いた
  const result = save([row(4, { scores: ['欠', '', '', '', ''], comment: '欠席のため後日提出', ruleOutputs: ['欠席のため後日提出', '', ''] })]);
  assert.equal(result.results[0].ok, false);
  assert.match(result.results[0].error, /数値/);
  assert.equal(answer.rows[3][4], ''); // 講評も書かれない
});

test('F5 出力列・得点列が数式でも、編集した行では値として上書きされる（既存挙動）', () => {
  const { save, row, answer } = saveFixture({ ruleOutputSlots: [{ target: '出力1', col: 'E', enabled: true }, { target: '出力2', col: 'D', enabled: false }, { target: '出力3', col: 'F', enabled: true }] });
  assert.equal(answer.rows[1][3], '=1+1');
  // 実際のSheetsでは apiGetInitData が計算値「2」を返し、画面がそれをそのまま送る
  save([row(2, { ruleOutputs: ['講評', '2', ''] })]);
  assert.equal(answer.rows[1][3], '2');
});
