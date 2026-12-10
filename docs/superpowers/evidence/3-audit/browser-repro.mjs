// 工程4再監査の実ブラウザ再現（最終仕様）。2-browser/gas-harness.mjs で本物の doGet と Index.html を配信し、上下キーで生徒を移動する。
// 製品コードは引数の版を git show で読む。初回 8cbd27c の欠陥再現版は 6db6fa5 の同名ファイル。実行例（Gitルート）:
//   $env:PLAYWRIGHT_MODULE='<playwright 1.58.2 のディレクトリ>'; node docs/superpowers/evidence/3-audit/browser-repro.mjs 1705759 [結果JSON]
// 期待に反すると assert で終了コード1。成功時は観測値をJSONで出力する。
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {answerRows} from '../../../../tests/helpers/scoring-contract.mjs';
import {serve, installBridge, templateName} from '../2-browser/gas-harness.mjs';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const ref = process.argv[2] || 'HEAD';
const browser = await chromium.launch();
const idle = page => page.waitForFunction(() => window.pendingFixtureRpc === 0);
const rowIs = (page, n) => page.waitForFunction(n => document.querySelector('#rowIndex')?.textContent === String(n), n);
const status = page => page.locator('#statusText').textContent();
const rpc = (gas, from) => gas.calls.slice(from).map(c => c.method);
const original = answerRows();
const results = {version: ref, browser: browser.version()};

async function session(action) {
  const gas = await serve(ref, {seedTemplates: true});
  results.sha = gas.sha;
  const context = await browser.newContext({viewport: {width: 1249, height: 795}});
  context.setDefaultTimeout(8000);
  const dialogs = [];
  context.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  await context.addInitScript(installBridge);
  const page = await context.newPage();
  try { await action(gas, page, dialogs); } finally { await context.close(); await gas.close(); }
}
async function switchTarget(page, book) {
  await page.locator('#openSettingsBtn').click();
  await page.fill('#spreadsheetUrlInput', book.getUrl());
  await page.locator('#loadSpreadsheetBtn').click();
  await rowIs(page, 2); await idle(page);
}

// F1: Aで未送信の下書き → 同名タブを持つBへ切替 → 復元・まとめて保存してもBへ書かない → Aへ戻すとAへ保存される
await session(async (gas, page, dialogs) => {
  await page.goto(gas.url); await rowIs(page, 2); await idle(page);
  await page.locator('.score-input').first().fill('7');
  await page.fill('#ruleOutInput1', 'A組2行目の講評');
  await page.keyboard.press('ArrowDown'); await rowIs(page, 3);
  await switchTarget(page, gas.other);
  assert.equal(gas.props.get('TARGET_SPREADSHEET_ID'), gas.other.getId());
  const dialogsBefore = dialogs.length, callsBefore = gas.calls.length;
  await page.locator('#restoreLegacyDraftBtn').click(); await idle(page);
  const restoreStatus = await status(page);
  await page.locator('#closeSettingsBtn').click();
  await page.locator('#btnFlush').click(); await idle(page);
  const flushStatusOnB = await status(page);
  const otherRow2 = gas.other.getSheetByName('回答').rows[1];
  assert.equal(dialogs.length, dialogsBefore, '別ブックの下書きで確認ダイアログを出さない');
  assert.equal(restoreStatus, '状態: 照合が必要な下書きはありません');
  assert.ok(!rpc(gas, callsBefore).includes('apiSaveRows'), 'Bへの保存要求なし');
  assert.deepEqual(otherRow2, original[1]);
  await switchTarget(page, gas.target);
  await page.locator('#closeSettingsBtn').click();
  await page.locator('#btnFlush').click(); await idle(page);
  const row2 = gas.answer.rows[1];
  assert.equal(row2[2], 7); assert.equal(row2[4], 'A組2行目の講評');
  results.F1 = {restoreStatus, flushStatusOnB, rpcOnB: rpc(gas, callsBefore).slice(0, 2), targetB_row2: otherRow2,
    targetA_row2_after_return: row2, flushStatusOnA: await status(page)};
});

// F2: 行3・行4に下書き → 開始行を4にして適用（設定保存1回・読込1回）→ 行4だけ保存、行3は範囲外で保持 → 開始行2に戻すと行3も保存
await session(async (gas, page) => {
  await page.goto(gas.url); await rowIs(page, 2); await idle(page);
  await page.keyboard.press('ArrowDown'); await rowIs(page, 3);
  await page.locator('.score-input').first().fill('5');
  await page.keyboard.press('ArrowDown'); await rowIs(page, 4);
  await page.locator('.score-input').first().fill('8');
  const before = gas.calls.length;
  await page.fill('#startRowInput', '4');
  await page.locator('#applyStartBtn').click(); await rowIs(page, 4); await idle(page);
  const applyRpc = rpc(gas, before);
  assert.deepEqual(applyRpc, ['apiSetConfig', 'apiGetInitData']);
  const shownRow4 = await page.locator('.score-input').first().inputValue();
  assert.equal(shownRow4, '8');
  await page.locator('#btnFlush').click(); await idle(page);
  const flushStatus = await status(page);
  assert.equal(flushStatus, '状態: 保存: 成功 1件、失敗 1件');
  assert.equal(gas.answer.rows[3][2], 8);
  assert.equal(gas.answer.rows[2][2], original[2][2]);
  await page.locator('.score-input').first().fill('6');
  await page.keyboard.press('ArrowDown'); await rowIs(page, 5);
  await page.fill('#startRowInput', '2');
  await page.locator('#applyStartBtn').click(); await idle(page); await rowIs(page, 2); // 適用後は新しい開始行へ移る
  await page.locator('#btnFlush').click(); await idle(page);
  assert.equal(gas.answer.rows[2][2], 5);
  assert.equal(gas.answer.rows[3][2], 6);
  results.F2 = {applyRpc, shownRow4, flushStatus, flushAfterRevert: await status(page),
    sheetRow3Score: gas.answer.rows[2][2], sheetRow4Score: gas.answer.rows[3][2], savedStartRow: JSON.parse(gas.props.get('CONFIG')).startRow};
});

// F6・採点値: テンプレ選択中に、行4の既存「欠」を保ったまま講評だけ保存。行5の新規「未提出」は移動を止め、数値3へ直すと自動講評と共に保存
await session(async (gas, page) => {
  gas.answer.rows[3][2] = '欠';
  await page.goto(gas.url); await rowIs(page, 2); await idle(page);
  await page.locator('#openSettingsBtn').click();
  await page.selectOption('#ruleTemplateSelect', templateName); await idle(page);
  await page.locator('#closeSettingsBtn').click();
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await rowIs(page, 4);
  const shownAbsent = await page.locator('.score-input').first().inputValue();
  assert.equal(shownAbsent, '欠');
  await page.fill('#ruleOutInput1', '欠席のため後日提出');
  await page.keyboard.press('ArrowDown'); await rowIs(page, 5);
  await page.locator('.score-input').first().fill('未提出');
  await page.keyboard.press('ArrowDown'); await page.waitForTimeout(300);
  const blockedRow = await page.locator('#rowIndex').textContent(), blockedStatus = await status(page);
  assert.equal(blockedRow, '5');
  assert.match(blockedStatus, /枠1には数値を入力してください/);
  await page.locator('.score-input').first().fill('3');
  await page.waitForFunction(() => document.querySelector('#ruleOutInput1').value === '講評生成');
  const autoOutputs = await page.evaluate(() => [1, 2, 3].map(i => document.querySelector('#ruleOutInput' + i)?.value ?? null));
  await page.keyboard.press('ArrowDown'); await rowIs(page, 6);
  const before = gas.calls.length;
  await page.locator('#btnFlush').click(); await idle(page);
  const row4 = gas.answer.rows[3], row5 = gas.answer.rows[4];
  assert.equal(row4[2], '欠'); assert.equal(row4[4], '欠席のため後日提出');
  assert.equal(row5[2], 3); assert.equal(row5[4], '講評生成'); assert.equal(row5[5], '改善生成');
  const sent = gas.calls.slice(before).find(c => c.method === 'apiSaveRows');
  results.F6 = {shownAbsent, blockedRow, blockedStatus, autoOutputs, flushStatus: await status(page),
    sheetRow4: row4, sheetRow5: row5, saveRpc: rpc(gas, before), writes: sent.io.filter(op => op.op === 'write').length};
});

// R1: 同じブック・同名タブでシートIDだけ違う下書きが残る行は、入力しても移動・保存できず、復元ボタンも候補を出さない
await session(async (gas, page, dialogs) => {
  await page.goto(gas.url); await rowIs(page, 2); await idle(page);
  await page.evaluate(({id, sheetId}) => localStorage.setItem('gradingDraft:' + id + ':回答', JSON.stringify({3: {
    spreadsheetId: id, sheetId: sheetId + 1000, configRevision: 'old', scores: ['1', '', '', '', ''], comment: '削除前の同名タブ', ruleOutputs: ['削除前の同名タブ', '', ''], updatedAt: 1}})),
    {id: gas.target.getId(), sheetId: gas.answer.getSheetId()});
  await page.keyboard.press('ArrowDown'); await rowIs(page, 3);
  await page.locator('.score-input').first().fill('4');
  await page.keyboard.press('ArrowDown'); await page.waitForTimeout(300);
  const stuckRow = await page.locator('#rowIndex').textContent(), stuckStatus = await status(page);
  await page.locator('#openSettingsBtn').click();
  await page.locator('#restoreLegacyDraftBtn').click();
  const restoreStatus = await status(page);
  await page.locator('#closeSettingsBtn').click();
  await page.locator('#btnFlush').click(); await page.waitForTimeout(300);
  assert.equal(stuckRow, '3'); assert.match(stuckStatus, /以前の下書きが残っています/);
  assert.equal(restoreStatus, '状態: 照合が必要な下書きはありません');
  assert.equal(dialogs.length, 0);
  assert.equal(gas.answer.rows[2][2], original[2][2]);
  results.R1 = {stuckRow, stuckStatus, restoreStatus, flushStatus: await status(page), sheetRow3Score: gas.answer.rows[2][2]};
});

await browser.close();
const json = JSON.stringify(results, null, 2);
if (process.argv[3]) await writeFile(process.argv[3], json + '\n');
console.log(json);
