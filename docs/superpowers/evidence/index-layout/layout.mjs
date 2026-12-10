// 採点画面の上段navと生徒名の行を実ブラウザで撮影し、配置と操作を確かめる。
// node layout.mjs <revision> <before|after>   （PLAYWRIGHT_MODULE で playwright の場所を指定できる）
// after のときだけ位置アサーションと操作確認を行う。before は比較用の撮影のみ。
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {serve, installBridge} from '../2-browser/gas-harness.mjs';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const [revision = 'HEAD', name = 'after'] = process.argv.slice(2);
const sizes = [[1249, 795], [800, 795], [390, 844]];
const report = [];

function boxes(page, ids) {
  return page.evaluate(list => Object.fromEntries(list.map(id => {
    const el = id.startsWith('.') || id.startsWith('[') ? document.querySelector(id) : document.getElementById(id);
    if (!el) return [id, null];
    const r = el.getBoundingClientRect();
    return [id, {left: r.left, right: r.right, top: r.top, bottom: r.bottom, cy: (r.top + r.bottom) / 2, visible: r.width > 0 && r.height > 0}];
  })), ids);
}
const near = (a, b, tolerance, label) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} と ${b} の差が ${tolerance} を超える`);
const inOrder = (b, ids, label) => ids.slice(1).forEach((id, i) => assert.ok(b[ids[i]].right <= b[id].left + 1, `${label}: ${ids[i]} が ${id} より左にない`));

async function checkWide(page, width) {
  const navIds = ['screenTitle', 'btnOpenRules', 'openTemplateEditorNav', 'btnFlush', '[aria-controls="help-keys"]'];
  const rowIds = ['studentName', '.student-meta', 'btnOpenTargetSpreadsheet', 'sheetSelect', 'startRowInput', 'startFromLastRowCheckbox', '[aria-controls="help-start"]', 'applyStartBtn', 'openSettingsBtn'];
  const b = await boxes(page, [...navIds, ...rowIds, '.wrap', '.frame.top', '.student-bar', 'statusText', '[aria-controls="help-saveStatus"]', '.score-sheet', 'ruleOutInput1', 'btnPrev', 'btnNext']);
  for (const id of [...navIds, ...rowIds, 'statusText', 'btnPrev', 'btnNext']) assert.ok(b[id]?.visible, id + ' が表示されていない');
  // 上段：タイトルと3つの操作は左寄せで1行、キー操作だけ右端
  inOrder(b, navIds.slice(0, 4), '上段');
  navIds.slice(1, 4).forEach(id => near(b[id].cy, b.screenTitle.cy, 4, '上段の高さ ' + id));
  assert.ok(b.btnFlush.right < width / 2, 'まとめて保存が左半分にない');
  near(b['[aria-controls="help-keys"]'].right, b['.wrap'].right - 14, 6, 'キー操作の右端');
  assert.ok(b['[aria-controls="help-keys"]'].left - b.btnFlush.right > width / 3, 'キー操作が右端に離れていない');
  near(b['[aria-controls="help-keys"]'].cy, b.screenTitle.cy, 6, 'キー操作の高さ');
  assert.ok(b.btnFlush.bottom <= b['.frame.top'].top, '上段が生徒枠に重なる');
  // 生徒名の行：左に名前と行/ヘッダ、右に画像と同じ順の操作
  inOrder(b, rowIds, '生徒名の行');
  rowIds.slice(2).forEach(id => near(b[id].cy, b.btnOpenTargetSpreadsheet.cy, 6, '生徒名の行の高さ ' + id));
  near(b.studentName.cy, b.btnOpenTargetSpreadsheet.cy, 8, '生徒名と操作の高さ');
  assert.ok(b.btnOpenTargetSpreadsheet.left - b['.student-meta'].right > 150, '操作群が右に寄っていない');
  near(b.openSettingsBtn.right, b['.student-bar'].right, 2, '歯車が右端にない');
  assert.ok(b.openSettingsBtn.bottom <= b['.student-bar'].bottom, '操作が生徒名の行からはみ出す');
  // 下部の状態：最後の講評欄の下で右寄せ、説明は状態の右
  assert.ok(b.statusText.top >= b.ruleOutInput1.bottom, '状態が講評欄より上にある');
  inOrder(b, ['statusText', '[aria-controls="help-saveStatus"]'], '状態');
  near(b['[aria-controls="help-saveStatus"]'].right, b['.score-sheet'].right - 12, 4, '状態の説明が右端にない');
  near(b.statusText.cy, b['[aria-controls="help-saveStatus"]'].cy, 4, '状態と説明の高さ');
  // 前後ボタンは採点枠の右側に維持
  assert.ok(b.btnPrev.left >= b['.score-sheet'].right && b.btnPrev.top < b.btnNext.top, '前後ボタンの位置が変わった');
  return b;
}

async function checkNarrow(page, width) {
  const ids = ['screenTitle', 'btnOpenRules', 'openTemplateEditorNav', 'btnFlush', '[aria-controls="help-keys"]', 'studentName', 'btnOpenTargetSpreadsheet', 'sheetSelect', 'startRowInput', 'startFromLastRowCheckbox', '[aria-controls="help-start"]', 'applyStartBtn', 'openSettingsBtn', 'btnPrev', 'btnNext', 'statusText', '.student-bar'];
  const b = await boxes(page, ids);
  for (const id of ids) {
    assert.ok(b[id]?.visible, id + ' が表示されていない');
    assert.ok(b[id].left >= 0 && b[id].right <= width, `${id} が画面幅 ${width} からはみ出す`);
  }
  inOrder(b, ['screenTitle', 'btnOpenRules'], '狭幅の上段');
  if (Math.abs(b.btnOpenTargetSpreadsheet.cy - b.studentName.cy) <= 8) {
    // 収まる幅では広幅と同じく名前の右に同じ順で並ぶ
    inOrder(b, ['studentName', 'btnOpenTargetSpreadsheet', 'sheetSelect', 'startRowInput', 'startFromLastRowCheckbox', '[aria-controls="help-start"]', 'applyStartBtn', 'openSettingsBtn'], '中幅の生徒名の行');
    near(b.openSettingsBtn.right, b['.student-bar'].right, 2, '中幅で歯車が右端にない');
  } else {
    assert.ok(b.btnOpenTargetSpreadsheet.top >= b.studentName.bottom - 2, '狭幅では操作が名前の下に折り返す');
    inOrder(b, ['btnOpenTargetSpreadsheet', 'sheetSelect', 'startRowInput'], '狭幅の生徒名の行');
  }
  assert.ok(b.openSettingsBtn.bottom <= b['.student-bar'].bottom, '狭幅で操作が生徒名の行からはみ出す');
  return b;
}

async function operate(page, gas) {
  const result = {};
  const opened = () => page.evaluate(() => window.__opened.length);
  const before = await opened();
  await page.click('#btnNext');
  await page.waitForFunction(() => document.querySelector('#rowIndex').textContent === '3');
  await page.click('#btnPrev');
  await page.waitForFunction(() => document.querySelector('#rowIndex').textContent === '2');
  result.prevNext = 'ok';
  for (const id of ['btnOpenTargetSpreadsheet', 'btnOpenRules', 'openTemplateEditorNav']) {
    const count = await opened();
    await page.click('#' + id);
    await page.waitForFunction(n => window.__opened.length > n && window.pendingFixtureRpc === 0, count);
    result[id] = 'opened';
  }
  assert.equal(await opened() - before, 3);
  await page.click('[aria-controls="help-start"]');
  assert.ok(await page.isVisible('#help-start'), '開始行の説明が開かない');
  await page.click('[aria-controls="help-start"]');
  await page.hover('[aria-controls="help-saveStatus"]');
  await page.click('[aria-controls="help-saveStatus"]');
  assert.ok(await page.isVisible('#help-saveStatus'), '保存状態の説明が開かない');
  const tip = await (await page.$('#help-saveStatus')).boundingBox();
  assert.ok(tip.y >= 0 && tip.x >= 0, '保存状態の説明が画面外に出る');
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);
  await page.fill('#startRowInput', '4');
  const calls = gas.calls.length;
  await page.click('#applyStartBtn');
  await page.waitForFunction(() => document.querySelector('#rowIndex').textContent === '4' && window.pendingFixtureRpc === 0);
  result.apply = gas.calls.slice(calls).map(c => c.method);
  await page.click('#openSettingsBtn');
  assert.ok(await page.isVisible('#settingsPanel'), '設定が開かない');
  await page.click('#closeSettingsBtn');
  await page.click('#btnFlush');
  await page.waitForFunction(() => window.pendingFixtureRpc === 0);
  result.flushStatus = await page.textContent('#statusText');
  // 次の画面幅でも同じ開始行で開けるよう戻す
  await page.fill('#startRowInput', '2');
  await page.click('#applyStartBtn');
  await page.waitForFunction(() => document.querySelector('#rowIndex').textContent === '2' && window.pendingFixtureRpc === 0);
  return result;
}

const gas = await serve(revision, {seedTemplates: true});
const browser = await chromium.launch();
try {
  for (const [width, height] of sizes) {
    const page = await browser.newPage({viewport: {width, height}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(installBridge);
    await page.addInitScript(() => { window.__opened = []; window.open = url => { window.__opened.push(url || ''); return {closed: false, close() {}, location: {}}; }; });
    await page.goto(gas.url);
    await page.waitForFunction(() => document.querySelector('#rowIndex')?.textContent === '2' && window.pendingFixtureRpc === 0);
    const file = fileURLToPath(new URL(`./${name}-${width}x${height}.png`, import.meta.url));
    await page.screenshot({path: file});
    if (name === 'after') {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${width}px で横スクロールが ${overflow}px 発生`);
      const boxesAt = width >= 900 ? await checkWide(page, width) : await checkNarrow(page, width);
      const operations = await operate(page, gas);
      assert.deepEqual(errors, []);
      report.push({viewport: `${width}x${height}`, overflow, operations, boxes: Object.fromEntries(Object.entries(boxesAt).map(([k, v]) => [k, v && [Math.round(v.left), Math.round(v.top), Math.round(v.right), Math.round(v.bottom)]]))});
    }
    console.log(basename(file));
    await page.close();
  }
  if (name === 'after') console.log(JSON.stringify(report, null, 1));
} finally { await browser.close(); await gas.close(); }
