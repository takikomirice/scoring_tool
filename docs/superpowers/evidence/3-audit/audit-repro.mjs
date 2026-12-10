// 工程4再監査の再現テスト（最終仕様 1705759）。初回 8cbd27c の欠陥再現版は 6db6fa5 の同名ファイル。
// 「解消」は最終仕様の期待、「残件」は 1705759 で残る挙動を確認する。全件成功が現状の記録になる。
// 既定の `node --test` に含めないよう拡張子を .test にしない。実行: node --test docs/superpowers/evidence/3-audit/audit-repro.mjs
import { readFileSync } from 'node:fs';
import { runInNewContext, runInContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const rootUrl = new URL('../../../../', import.meta.url);
const { saveFixture } = await import(new URL('tests/helpers/scoring-save-fixture.mjs', rootUrl));
const { templateEnvironment } = await import(new URL('tests/helpers/template-environment.mjs', rootUrl));
const { samplePack } = await import(new URL('tests/helpers/scoring-contract.mjs', rootUrl));
const plain = v => JSON.parse(JSON.stringify(v));

function client() {
  const html = readFileSync(new URL('Index.html', rootUrl), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const store = new Map();
  const localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), key: i => [...store.keys()][i], get length() { return store.size; } };
  const confirms = [];
  const window = { __SCORING_TOOL_ENABLE_TEST_HOOKS__: true, confirm: text => { confirms.push(text); return true; } };
  const calls = []; let success, failure;
  const run = { withSuccessHandler(fn) { success = fn; return this; }, withFailureHandler(fn) { failure = fn; return this; } };
  for (const method of ['apiSaveRows', 'apiSetConfig', 'apiGetInitData']) run[method] = payload => calls.push({ method, payload, success, failure });
  runInNewContext(script, { window, localStorage, google: { script: { run } }, document: { readyState: 'loading', addEventListener() {} }, console: { ...console, error() {} }, setTimeout: () => 0, clearTimeout: () => {} });
  const hooks = window.__scoringToolTestHooks;
  const status = { textContent: '', style: {} };
  Object.assign(hooks.els, { statusText: status, studentName: {}, rowIndex: {}, answers: { innerHTML: '', appendChild() {}, querySelectorAll: () => [] },
    scoreInputs: Array.from({ length: 5 }, () => ({ value: '' })), ruleOutInputs: Array.from({ length: 3 }, () => ({ value: '' })) });
  return { hooks, store, calls, confirms, status };
}
const draft = (spreadsheetId, sheetId, configRevision, score, comment) =>
  ({ spreadsheetId, sheetId, configRevision, scores: [score, '', '', '', ''], comment, ruleOutputs: [comment, '', ''], updatedAt: 1 });

test('F1 解消: 別ブック・別シートIDと判明する下書きと保管分は、復元候補にも送信にも含めない', () => {
  const { hooks, store, calls, confirms, status } = client();
  Object.assign(hooks.state, { config: {}, currentSheet: '回答', spreadsheetId: 'bookB', sheetId: 9, configRevision: 'r', rows: [], dirty: false });
  const sources = {
    'gradingDraft:bookA:回答': JSON.stringify({ 5: draft('bookA', 4, 'r', '3', 'A組5行目') }),
    'gradingDraft:bookB:他タブ': JSON.stringify({ 5: draft('bookB', 9, 'r', '4', '別タブ') }),
    'gradingDraftRecovery:a-0': JSON.stringify({ spreadsheetId: 'bookA', sheetId: 4, sheetName: '回答', rowNumber: 7, draft: draft('bookA', 4, 'old', '1', '保管A') }),
    'gradingDraftRecovery:b-0': JSON.stringify({ spreadsheetId: 'bookB', sheetId: 9, sheetName: '回答', rowNumber: 8, draft: draft('bookA', 4, 'old', '2', '中身はA') })
  };
  for (const [k, v] of Object.entries(sources)) store.set(k, v);
  hooks.restoreLegacyDrafts_();
  assert.equal(confirms.length, 0);
  assert.equal(status.textContent, '状態: 照合が必要な下書きはありません');
  hooks.flushPendingEdits(false);
  assert.equal(calls.length, 0);
  for (const [k, v] of Object.entries(sources)) assert.equal(store.get(k), v); // 元の下書きは消えない
});

test('F1 解消: 識別子のない旧形式（基準版の unknown キー）だけは確認ダイアログ付きで復元候補になる', () => {
  const { hooks, store, calls, confirms } = client();
  Object.assign(hooks.state, { config: {}, currentSheet: '回答', spreadsheetId: 'bookB', sheetId: 9, configRevision: 'r', rows: [], dirty: false });
  store.set('gradingDraft:unknown:回答', JSON.stringify({ 5: { scores: ['3', '', '', '', ''], comment: '旧版', updatedAt: 1 } }));
  hooks.restoreLegacyDrafts_();
  assert.equal(confirms.length, 1);
  assert.match(confirms[0], /bookB.*回答.*シートID 9/);
  hooks.flushPendingEdits(false);
  assert.equal(calls.length, 1);
  assert.deepEqual(plain(calls[0].payload.rows.map(r => [r.rowNumber, r.scores[0], r.comment])), [[5, '3', '旧版']]);
  assert.equal(store.has('gradingDraft:unknown:回答'), false); // 送信前に復元元を消費し、二重送信しない
});

test('F1 解消: サーバは現在の採点先と異なるブック・シートIDの保存要求を書込前に拒否する', () => {
  const { save, row, other, io } = saveFixture();
  assert.throws(() => save([row(5)], { spreadsheetId: other.getId() }), /採点対象/);
  assert.throws(() => save([row(5)], { sheetId: other.getSheetByName('回答').getSheetId() }), /採点対象/);
  assert.equal(io.some(op => op.op === 'write'), false);
});

test('F1 解消: 復元対象が編集中の行と重なると旧下書きを別に保管し、入力中の値を送る', () => {
  const { hooks, store, calls } = client();
  Object.assign(hooks.state, { config: {}, currentSheet: '回答', spreadsheetId: 'book', sheetId: 4, configRevision: 'new', rows: [{ rowNumber: 2, _sheetScores: [] }], currentIndex: 0, dirty: true });
  hooks.els.scoreInputs[0].value = '9'; hooks.els.ruleOutInputs[0].value = '入力中';
  const stale = draft('book', 4, 'old', '1', '旧列版');
  store.set('gradingDraft:book:回答', JSON.stringify({ 2: stale }));
  hooks.restoreLegacyDrafts_();
  const archive = [...store.keys()].find(k => k.startsWith('gradingDraftRecovery:'));
  assert.deepEqual(JSON.parse(store.get(archive)).draft, stale);
  hooks.flushPendingEdits(false);
  assert.deepEqual(plain(calls[0].payload.rows.map(r => [r.rowNumber, r.scores[0], r.comment, r.configRevision])), [[2, '9', '入力中', 'new']]);
});

test('F2 解消: 開始行だけの変更では列の版が変わらず、8cbd27c形式の6要素署名も受理し、範囲外の行だけを拒否する', () => {
  const { context, row, answer, io } = saveFixture();
  const init = context.apiGetInitData({ sheetName: '回答' });
  const legacy = JSON.stringify([1, 2, ...JSON.parse(init.configRevision).slice(1)]);
  context.apiSetConfig({ ...context.apiGetConfig(), startRow: 4 });
  assert.equal(context.apiGetInitData({ sheetName: '回答' }).configRevision, init.configRevision);
  const edits = [3, 4, 10].map(n => row(n, { configRevision: n === 10 ? init.configRevision : legacy, scores: [7, '', '', '', ''] }));
  const result = context.apiSaveRows({ spreadsheetId: init.spreadsheetId, sheetId: init.sheetId, sheetName: '回答', rows: edits, refreshDisplays: true });
  assert.deepEqual(plain(result.results.map(r => [r.rowNumber, r.ok])), [[3, false], [4, true], [10, true]]);
  assert.match(result.results[0].error, /範囲外/);
  assert.deepEqual([answer.rows[2][2], answer.rows[3][2], answer.rows[9][2]].map(v => v === 7), [false, true, true]);
  assert.ok(io.filter(op => op.op === 'write').length >= 1);
  // 列が違う旧署名は受理しない
  const otherCols = JSON.stringify([1, 2, ['D', '', '', '', ''], ...JSON.parse(init.configRevision).slice(2)]);
  assert.match(context.apiSaveRows({ spreadsheetId: init.spreadsheetId, sheetId: init.sheetId, sheetName: '回答', rows: [row(5, { configRevision: otherCols })] }).results[0].error, /列設定/);
});

test('F2 解消: 画面の開始行「適用」は入力を退避し、変更時は設定保存→再取得1回、未変更なら再取得1回だけ', () => {
  for (const [input, expected] of [['3', ['apiSetConfig', 'apiGetInitData']], ['2', ['apiGetInitData']]]) {
    const { hooks, store, calls } = client();
    Object.assign(hooks.state, { config: { startRow: 2 }, currentSheet: '回答', spreadsheetId: 'book', sheetId: 4, configRevision: 'r', rows: [{ rowNumber: 2, _sheetScores: [] }], currentIndex: 0, dirty: true });
    hooks.els.startRowInput = { value: input }; hooks.els.scoreInputs[0].value = '6';
    hooks.persistStartRow_();
    assert.equal(JSON.parse(store.get('gradingDraft:book:回答'))['2'].scores[0], '6');
    if (calls[0].method === 'apiSetConfig') calls[0].success({ startRow: 3 });
    assert.deepEqual(calls.map(c => c.method), expected);
  }
});

test('F2 解消: 版の違う下書きが残る行の保存失敗は、理由と復元手順を表示する（ローカル保存エラーで上書きしない）', () => {
  const { hooks, store, status } = client();
  Object.assign(hooks.state, { config: {}, currentSheet: '回答', spreadsheetId: 'book', sheetId: 4, configRevision: 'new', rows: [{ rowNumber: 2, _sheetScores: [] }], currentIndex: 0, dirty: true });
  hooks.els.scoreInputs[0].value = '4';
  store.set('gradingDraft:book:回答', JSON.stringify({ 2: draft('book', 4, 'old', '1', '') }));
  hooks.flushPendingEdits(false);
  assert.match(status.textContent, /以前の下書きが残っています.*照合して復元/);
  assert.equal(JSON.parse(store.get('gradingDraft:book:回答'))['2'].scores[0], '1');
});

test('F6 解消: 既存の「欠」を変えずに講評だけ直すと、得点は空で送られ「欠」が残り講評が保存される', () => {
  const { hooks, calls } = client();
  const { context, answer } = saveFixture();
  answer.rows[3][2] = '欠';
  const init = context.apiGetInitData({ sheetName: '回答' });
  const sheetRow = init.rows.find(r => r.rowNumber === 4);
  Object.assign(hooks.state, { config: { ruleTemplateId: '' }, currentSheet: '回答', spreadsheetId: init.spreadsheetId, sheetId: init.sheetId, configRevision: init.configRevision,
    rows: [{ ...sheetRow, _sheetScores: sheetRow.scores.slice() }], currentIndex: 0, dirty: true });
  sheetRow.scores.forEach((v, i) => { hooks.els.scoreInputs[i].value = String(v ?? ''); });
  hooks.els.ruleOutInputs[0].value = '欠席のため後日提出';
  hooks.flushPendingEdits(false);
  const payload = calls[0].payload;
  assert.equal(payload.rows[0].scores[0], '');
  const result = context.apiSaveRows(payload);
  assert.equal(result.results[0].ok, true);
  assert.equal(answer.rows[3][2], '欠');
  assert.equal(answer.rows[3][4], '欠席のため後日提出');
});

test('F6 解消（仕様差）: 利用者が新しく「未提出」等の文字を得点欄へ入力すると、送信も行移動もせず入力を保持する（基準版・turretは文字を書込めた）', () => {
  const { hooks, store, status } = client();
  Object.assign(hooks.state, { config: { ruleTemplateId: '' }, currentSheet: '回答', spreadsheetId: 'book', sheetId: 4, configRevision: 'r', rows: [{ rowNumber: 2, _sheetScores: [''] }], currentIndex: 0, dirty: true });
  hooks.els.scoreInputs[0].value = '未提出';
  hooks.flushPendingEdits(false);
  assert.match(status.textContent, /枠1には数値を入力してください/);
  assert.equal(store.size, 0);
  assert.equal(hooks.els.scoreInputs[0].value, '未提出');
  assert.equal(hooks.state.dirty, true);
});

test('F7 解消: 出力1が空で出力3だけ列がある設定は、テンプレ未読込でも3枠の位置を保って保存する', () => {
  const { hooks } = client();
  hooks.state.currentRulesResult = null;
  const slots = hooks.resolveRuleOutputSlots_({ commentCol: 'E', ruleOutputSlots: [{ target: '出力1', col: '', enabled: false }, { target: '出力2', col: '', enabled: false }, { target: '出力3', col: 'F', enabled: true }] }, [], []);
  assert.deepEqual(plain(slots.map(s => [s.target, s.col])), [['出力1', ''], ['出力2', ''], ['出力3', 'F']]);
});

test('F3 解消: テンプレの読取・保存は最大5秒ロックを待ち、待っても取れなければ書込なしで再試行を案内する', () => {
  const { c, io } = templateEnvironment();
  const waits = [];
  let freeAfter = 3000;
  c.LockService.getScriptLock = () => ({ tryLock(ms) { waits.push(ms); return ms >= freeAfter; }, releaseLock() {} });
  assert.deepEqual(plain(c.scoringGetRuleTemplates().templates), []);
  assert.deepEqual(waits, [5000]);
  freeAfter = Infinity;
  assert.throws(() => c.scoringImportTemplatePack(samplePack()), /別の処理.*もう一度/);
  assert.equal(io.some(op => op.op === 'write'), false);
});

test('F8 解消: READMEの照合関数で一致を確認しマーカーを削除すると、テンプレ読取が再開する。不一致ならマーカーを残す', () => {
  const { c, ss, props } = templateEnvironment();
  const pack = samplePack();
  c.scoringImportTemplatePack(pack);
  const marker = c.scoringTemplateRecoveryKey_(ss);
  props.set(marker, '中断');
  assert.throws(() => c.scoringGetRules({ templateId: pack.templates[0].name }), /復旧|テンプレ保存が中断したとき/);
  assert.match(c.apiGetRulesEditUrl(), /#gid=/); // マーカーがあっても設定用ブックの表は開ける
  const readme = readFileSync(new URL('README.md', rootUrl), 'utf8');
  const snippet = readme.match(/```javascript\r?\n(function checkTemplateRecovery_\(\)[\s\S]*?)\r?\n```/)[1];
  const log = []; c.console = { log: (...v) => log.push(v.join(' ')) };
  runInContext(snippet.replace('const backup = null;', () => 'const backup = ' + JSON.stringify(pack) + ';'), c);
  const sheet = ss.getSheetByName('採点テンプレ');
  const original = sheet.rows[1][6];
  sheet.rows[1][6] = '途中で書き換わった講評';
  assert.throws(() => c.checkTemplateRecovery_(), /一致しません/);
  sheet.rows[1][6] = original;
  c.checkTemplateRecovery_();
  assert.ok(log.includes('照合完了'));
  assert.equal(props.get(marker), '中断'); // 関数は削除しない。手順4で管理者が削除する
  props.delete(marker);
  assert.ok(c.scoringGetRules({ templateId: pack.templates[0].name }).rules.length > 0);
});

test('F9 解消: テンプレ選択はロック中に全件検査をせず、条件の構文エラーは行・枠を示して拒否する。表のヘッダ破損中もF9のURLは返る', () => {
  const { c, ss } = templateEnvironment();
  const pack = samplePack();
  c.scoringImportTemplatePack(pack);
  let validations = 0;
  const validate = c.scoringValidateTemplateTable_;
  c.scoringValidateTemplateTable_ = (...a) => { validations++; return validate(...a); };
  const name = pack.templates[0].name;
  assert.ok(c.scoringGetRules({ templateId: name }).rules.length > 0);
  assert.equal(validations, 0);
  const sheet = ss.getSheetByName('採点テンプレ');
  const condCol = sheet.rows[0].findIndex(h => /枠1/.test(String(h)));
  sheet.rows[1][condCol] = '>>壊れた';
  assert.throws(() => c.scoringGetRules({ templateId: name }), /ルール1.*枠1/);
  sheet.rows[0][0] = '壊れたヘッダ';
  assert.match(c.apiGetRulesEditUrl(), /#gid=/);
});

test('残件R1: 同じブック・同じタブ名でシートIDだけ違う下書きは、その行の保存・移動を止めるが、復元ボタンでは候補にならず解除手段がない', () => {
  const { hooks, store, status } = client();
  Object.assign(hooks.state, { config: {}, currentSheet: '回答', spreadsheetId: 'book', sheetId: 9, configRevision: 'r', rows: [{ rowNumber: 6, _sheetScores: [] }, { rowNumber: 7, _sheetScores: [] }], currentIndex: 0, dirty: true });
  hooks.els.scoreInputs[0].value = '5';
  store.set('gradingDraft:book:回答', JSON.stringify({ 6: draft('book', 8, 'r', '2', '削除前の同名タブ') }));
  hooks.flushPendingEdits(false);
  assert.match(status.textContent, /以前の下書きが残っています/);
  hooks.restoreLegacyDrafts_();
  assert.equal(status.textContent, '状態: 照合が必要な下書きはありません');
  assert.equal(hooks.state.dirty, true); // 行6の入力は保存できず、行移動・まとめて保存・シート切替も止まる
});

test('残件R2: 開始行の変更で範囲外になった下書き行は、保存のたびに失敗件数へ数えられ、理由は画面に出ない', () => {
  const { hooks, store, calls, status } = client();
  Object.assign(hooks.state, { config: {}, currentSheet: '回答', spreadsheetId: 'book', sheetId: 4, configRevision: 'r', rows: [], dirty: false });
  store.set('gradingDraft:book:回答', JSON.stringify({ 3: draft('book', 4, 'r', '5', '') }));
  for (let i = 0; i < 2; i++) {
    hooks.flushPendingEdits(false);
    calls.at(-1).success({ ok: false, results: [{ rowNumber: 3, ok: false, error: '行3は採点範囲外です。' }] });
    assert.equal(status.textContent, '状態: 保存: 成功 0件、失敗 1件');
  }
  assert.equal(calls.length, 2);
  assert.ok(JSON.parse(store.get('gradingDraft:book:回答'))['3']); // 下書きは保持される（データ消失なし）
});

test('既存挙動F4（未変更）: 一致なしの自動評価は、テンプレに無い出力枠を空文字で保存し既存講評を消す', () => {
  const { save, row, answer } = saveFixture();
  answer.rows[5][5] = '教員が手で書いた改善点';
  assert.equal(save([row(6, { scores: [1, '', '', '', ''], comment: '自動講評', ruleOutputs: ['自動講評', '', ''] })]).ok, true);
  assert.equal(answer.rows[5][5], '');
});

test('既存挙動F5（未変更）: 出力列が数式でも、編集した行では計算値の文字で上書きされる', () => {
  const { save, row, answer } = saveFixture({ ruleOutputSlots: [{ target: '出力1', col: 'E', enabled: true }, { target: '出力2', col: 'D', enabled: false }, { target: '出力3', col: 'F', enabled: true }] });
  assert.equal(answer.rows[1][3], '=1+1');
  save([row(2, { ruleOutputs: ['講評', '2', ''] })]);
  assert.equal(answer.rows[1][3], '2');
});
