// 工程3監査の実ブラウザ再現。c39b458 の 2-browser/gas-harness.mjs を使うため、そのコミットを含む版で実行する。
// 製品コードは引数の版を git show で読む。実行例（Gitルート）:
//   $env:PLAYWRIGHT_MODULE='<playwright 1.58.2 のディレクトリ>'; node docs/superpowers/evidence/3-audit/browser-repro.mjs 8cbd27c
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {answerRows} from '../../../../tests/helpers/scoring-contract.mjs';
import {serve, installBridge} from '../2-browser/gas-harness.mjs';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const ref = process.argv[2] || 'HEAD';
const browser = await chromium.launch();
const idle = page => page.waitForFunction(() => window.pendingFixtureRpc === 0);
const rowIs = (page, n) => page.waitForFunction(n => document.querySelector('#rowIndex')?.textContent === String(n), n);
const results = {};

async function session(action) {
  const gas = await serve(ref, {seedTemplates: true});
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
  context.setDefaultTimeout(8000);
  const dialogs = [];
  context.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  await context.addInitScript(installBridge);
  const page = await context.newPage();
  try { await action(gas, page, dialogs); } finally { await context.close(); await gas.close(); }
}

// F1: 採点先A(回答)で未送信の下書き → 採点先をB(同名タブ)へ変更 → 「以前の下書きを照合して復元」→ まとめて保存
await session(async (gas, page, dialogs) => {
  await page.goto(gas.url); await rowIs(page, 2); await idle(page);
  await page.locator('.score-input').first().fill('7');
  await page.fill('#ruleOutInput1', 'A組2行目の講評');
  await page.locator('#btnNext').click(); await rowIs(page, 3); // 下書きはブラウザのみ（未送信）
  await page.locator('#openSettingsBtn').click();
  await page.fill('#spreadsheetUrlInput', gas.other.getUrl());
  await page.locator('#loadSpreadsheetBtn').click();
  await rowIs(page, 2); await idle(page);
  assert.equal(gas.props.get('TARGET_SPREADSHEET_ID'), gas.other.getId());
  await page.locator('#restoreLegacyDraftBtn').click();
  await page.locator('#closeSettingsBtn').click();
  await page.locator('#btnFlush').click(); await idle(page);
  const otherRow = gas.other.getSheetByName('回答').rows[1];
  results.F1 = {
    confirmShownToUser: dialogs.at(-1)?.slice(0, 200),
    targetA_row2_unchanged: JSON.stringify(gas.answer.rows[1]) === JSON.stringify(answerRows()[1]),
    targetB_row2_score: otherRow[2], targetB_row2_comment: otherRow[4],
    status: await page.locator('#statusText').textContent(),
    sourceDraftStillPresent: await page.evaluate(id => !!localStorage.getItem('gradingDraft:' + id + ':回答'), gas.target.getId())
  };
});

// F2: 未送信の下書きを残したまま開始行を変更 → まとめて保存できない。古い下書きのある行で再入力すると移動できない
await session(async (gas, page) => {
  await page.goto(gas.url); await rowIs(page, 2); await idle(page);
  await page.locator('#btnNext').click(); await rowIs(page, 3);
  await page.locator('.score-input').first().fill('5');
  await page.locator('#btnNext').click(); await rowIs(page, 4);
  await page.fill('#startRowInput', '3');
  await page.locator('#applyStartBtn').click(); await idle(page); await rowIs(page, 3); await idle(page);
  const shownAfterReload = await page.locator('.score-input').first().inputValue();
  await page.locator('#btnFlush').click(); await idle(page);
  const flushStatus = await page.locator('#statusText').textContent();
  await page.locator('.score-input').first().fill('6');
  await page.locator('#btnNext').click();
  await page.waitForTimeout(300);
  results.F2 = {
    shownScoreOnRow3AfterApply: shownAfterReload, flushStatus,
    rowAfterNextClick: await page.locator('#rowIndex').textContent(),
    statusAfterNextClick: await page.locator('#statusText').textContent(),
    sheetRow3Score: gas.answer.rows[2][2]
  };
});

await browser.close();
console.log(JSON.stringify(results, null, 2));
