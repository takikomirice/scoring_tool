import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import {answerRows, samplePack} from '../../../../tests/helpers/scoring-contract.mjs';
import {serve, installBridge, metrics, templateName, pack} from './gas-harness.mjs';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const commit = ref => execFileSync('git',['rev-parse','--verify',ref+'^{commit}'],{encoding:'utf8'}).trim();
const integrated = commit(process.argv[2] || 'HEAD'), baseline = commit(process.argv[3] || '94ef234');
const browser = await chromium.launch();
const report = {browser:browser.version(), comparisons:[], checks:[], observations:{}};
const idle = page => page.waitForFunction(() => window.pendingFixtureRpc === 0);
const rowReady = page => page.waitForFunction(() => document.querySelector('#rowIndex')?.textContent === '2');
const click = (page,id) => page.locator('#' + id).click();
const score = page => page.locator('.score-input').first();
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

async function session(ref, options, action) {
  const gas = await serve(ref, options);
  const context = await browser.newContext({viewport:{width:1440,height:1000}});
  context.setDefaultTimeout(8000);
  const errors = [];
  context.on('weberror', error => errors.push(error.error().message));
  context.on('dialog', dialog => dialog.accept());
  await context.addInitScript(installBridge);
  const page = await context.newPage();
  try {
    await action(gas,page);
    assert.deepEqual(errors,[]);
  } catch (error) {
    console.error('UI:', await page.locator('#statusText,#settingsStatus,#exportResult,#templatePackResult').allTextContents());
    console.error('RPC:', gas.calls.slice(-10).map(({method,error}) => [method,error]));
    throw error;
  } finally { await context.close(); await gas.close(); }
}

async function phase(gas, page, action) {
  const offset = gas.calls.length, start = performance.now();
  await action();
  await idle(page);
  const calls = gas.calls.slice(offset);
  assert.deepEqual(calls.filter(c => c.error), []);
  return {...metrics(calls,gas.target.getId()), elapsedMs:Math.round(performance.now()-start)};
}

async function compare(ref,count,modern) {
  await session(ref,{seedTemplates:true},async (gas,page) => {
    const result = {sha:gas.sha, edited:count};
    result.startup = await phase(gas,page,async () => { await page.goto(gas.url); await rowReady(page); });
    result.navigation = await phase(gas,page,async () => {
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.locator('#rowIndex').textContent(),'3');
    });
    await page.keyboard.press('ArrowUp');
    await click(page,'openSettingsBtn');
    result.selection = await phase(gas,page,() => page.selectOption('#ruleTemplateSelect',templateName));
    assert.match(await page.locator('#rulesSummary').textContent(),/講評生成/);
    // Measure manual grading independently of differences between legacy DSL and v2 rule formats.
    await page.selectOption('#ruleTemplateSelect','');
    await click(page,'closeSettingsBtn');
    const expected = answerRows();
    const editing = await phase(gas,page,async () => {
      for (let i=0;i<count;i++) {
        const n = i % 4, first = '講評' + i, third = '改善' + i;
        await score(page).fill(String(n));
        await page.fill('#ruleOutInput1',first);
        await page.fill('#ruleOutInput3',third);
        if (i+1 < count) await page.keyboard.press('ArrowDown');
        Object.assign(expected[i+1],{2:modern ? n : String(n),4:first,5:third});
      }
    });
    result.editing = editing;
    result.save = await phase(gas,page,() => click(page,'btnFlush'));
    assert.deepEqual(gas.answer.rows,expected);
    assert.deepEqual(gas.other.getSheetByName('回答').rows,answerRows());
    const displayed = expected.slice(1).map(row => [row[1],row[3]]);
    await page.reload();
    await rowReady(page);
    assert.deepEqual(await page.locator('#answers .answer-body').allTextContents(), displayed[0]);
    assert.equal(await page.inputValue('#ruleOutInput3'),'改善0');
    assert.deepEqual(Array.from(gas.lastInit.rows,row => Array.from(row.displays)),displayed);
    const scoresAsText = gas.answer.rows.slice(1).map(row => row.map((v,i) => i === 2 ? String(v) : v));
    result.verified = {rows:300, cells:1800, editedScoreType:typeof gas.answer.rows[1][2],
      matrixSha256:digest(scoresAsText), displaysSha256:digest(displayed)};
    if (modern) {
      assert.deepEqual(result.navigation.rpc,[]);
      assert.deepEqual(result.selection.rpc,['scoringGetRules']);
      assert.deepEqual(result.editing.rpc,[]);
      assert.deepEqual(result.save.rpc,['apiSaveRows']);
      assert.equal(result.save.writes,2);
      assert.ok(!result.startup.rpc.includes('apiGetTargetSpreadsheetEditUrl'));
    }
    report.comparisons.push(result);
    console.log(ref.slice(0,7),count,'save:',result.save);
  });
}

async function upload(page, button, file, value) {
  const chooser = page.waitForEvent('filechooser');
  await click(page,button);
  await (await chooser).setFiles({name:file,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
}
async function download(page,button) {
  const event = page.waitForEvent('download');
  await click(page,button);
  return JSON.parse(await readFile(await (await event).path(),'utf8'));
}

async function integration(ref) {
  let downloadedPack;
  await session(ref,{connected:false},async (gas,page) => {
    const preserved = () => gas.settings.getSheets().filter(s => s.getName() !== '採点テンプレ')
      .map(s => [s.getName(),s.rows]);
    const before = structuredClone(preserved());
    await page.goto(gas.url);
    await idle(page);
    await click(page,'openSettingsBtn');
    async function editor() {
      const popup = page.waitForEvent('popup');
      await click(page,'openRulesBtn');
      const tab = await popup;
      await tab.waitForURL('**/?page=templates');
      await tab.waitForFunction(() => document.querySelector('#work') && !document.querySelector('#work').disabled);
      return tab;
    }
    await (await editor()).close();
    report.checks.push('採点先未設定で編集画面を開く');
    await page.fill('#spreadsheetUrlInput',gas.other.getUrl());
    await click(page,'loadSpreadsheetBtn');
    await rowReady(page);
    assert.equal(gas.props.get('TARGET_SPREADSHEET_ID'),gas.other.getId());
    for (const [file, value] of [['turret-v2.json',samplePack()],['outputs-1-3.json',pack]]) {
      await upload(page,'importTemplatePackBtn',file,value);
      await page.waitForFunction(name => [...document.querySelector('#ruleTemplateSelect').options].some(o => o.value === name),value.templates[0].name);
    }
    downloadedPack = await download(page,'exportTemplatePackBtn');
    const templates = downloadedPack.templates.map(t => ({name:t.name,scorePolicy:t.scorePolicy,
      rules:t.rules.map(({sheetRow,...rule}) => rule)}));
    assert.deepEqual(templates,[samplePack().templates[0],pack.templates[0]]);
    const tab = await editor();
    await tab.selectOption('#templateSelect',{label:templateName});
    await tab.locator('summary').filter({hasText:'点数を入れて試す'}).click();
    await tab.fill('#previewScore0','0');
    await click(tab,'preview');
    await idle(tab);
    assert.equal(await tab.textContent('#previewResult'),'出力1: 講評生成\n出力2: （空欄）\n出力3: 改善生成');
    await tab.close();
    report.checks.push('別ブックのv2パック取込・エクスポート、編集画面の0点試算');
    await page.selectOption('#ruleTemplateSelect',templateName);
    await idle(page);
    await click(page,'saveConfigBtn');
    await idle(page);
    const cfg = await download(page,'exportConfigBtn');
    assert.equal(cfg.config.ruleTemplateId,templateName);
    await upload(page,'importConfigBtn','scoring-config.json',cfg);
    await page.waitForFunction(() => document.querySelector('#exportResult').textContent.includes('インポート完了'));
    await idle(page);
    assert.deepEqual((await download(page,'exportConfigBtn')).config,cfg.config);
    report.observations.importedTemplate = {saved:cfg.config.ruleTemplateId,
      selectedInUI:await page.inputValue('#ruleTemplateSelect')};
    report.checks.push('設定JSONをダウンロードして再取込、再出力で全設定一致');
    if (await page.inputValue('#ruleTemplateSelect') !== templateName)
      await page.selectOption('#ruleTemplateSelect',templateName);
    await idle(page);
    await click(page,'closeSettingsBtn');
    const storedTemplates = structuredClone(gas.settings.getSheetByName('採点テンプレ').rows);
    await page.keyboard.press('ArrowDown'); // row 3 starts blank: entering zero must be a real edit
    await score(page).fill('0');
    await page.waitForFunction(() => document.querySelector('#ruleOutInput3').value === '改善生成');
    assert.equal(await page.inputValue('#ruleOutInput1'),'講評生成');
    await page.fill('#ruleOutInput1','手修正');
    await page.keyboard.press('ArrowDown');
    await score(page).fill('2');
    await page.waitForFunction(() => document.querySelector('#ruleOutInput3').value === '改善生成');
    await click(page,'btnFlush');
    await idle(page);
    const expected = answerRows();
    Object.assign(expected[2],{2:0,4:'手修正',5:'改善生成'});
    Object.assign(expected[3],{2:2,4:'講評生成',5:'改善生成'});
    assert.deepEqual(gas.other.getSheetByName('回答').rows,expected);
    assert.deepEqual(gas.answer.rows,answerRows());
    assert.deepEqual(preserved(),before);
    assert.deepEqual(gas.settings.getSheetByName('採点テンプレ').rows,storedTemplates);
    await page.reload(); await rowReady(page); await idle(page);
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await Promise.all([score(page).inputValue(),page.inputValue('#ruleOutInput1'),page.inputValue('#ruleOutInput3')]),['0','手修正','改善生成']);
    report.checks.push('出力1・3、0点、手修正、現在行を含む保存、再読込、全300行と別ブック・旧シート保護');

    await click(page,'openSettingsBtn');
    report.observations.reloadedTemplate = await page.inputValue('#ruleTemplateSelect');
    await page.fill('#headerRowInput','2');
    await click(page,'saveConfigBtn');
    await idle(page);
    assert.match(await page.textContent('#statusText'),/見出し/);
    await page.fill('#headerRowInput','1');
    await click(page,'saveConfigBtn');
    await idle(page);
    // A wrong header row can invalidate the saved labels; reselect them from the corrected header.
    for (const [id,label] of Object.entries({nameHeaderSelect:'名前',displayHeader1Select:'回答',displayHeader2Select:'数式',
      scoreHeader1Select:'得点',ruleOutCol1Input:'講評',ruleOutCol3Input:'改善点'})) {
      await page.selectOption('#'+id,label);
    }
    await click(page,'saveConfigBtn'); await idle(page);
    await click(page,'closeSettingsBtn');
    await page.reload(); await rowReady(page);
    await page.keyboard.press('ArrowDown');
    assert.equal(await score(page).inputValue(),'0');
    assert.equal(await page.inputValue('#ruleOutInput3'),'改善生成');
    assert.deepEqual(gas.other.getSheetByName('回答').rows,expected);
    report.checks.push('誤ったヘッダ行を画面内で1に戻し、列の再指定後に採点値を再読込');
  });
  await session(ref,{},async (gas,page) => {
    await page.goto(gas.url); await rowReady(page);
    await click(page,'openSettingsBtn');
    await upload(page,'importTemplatePackBtn','exported-v2.json',downloadedPack);
    await page.waitForFunction(() => document.querySelector('#templatePackResult').textContent.includes('インポート完了'));
    await idle(page);
    assert.deepEqual(await download(page,'exportTemplatePackBtn'),downloadedPack);
    assert.deepEqual(gas.answer.rows,answerRows());
    report.checks.push('ダウンロードしたv2パックを独立した別の設定用ブックへ再取込、再出力で全項目一致');
  });
}

try {
  for (const [ref,modern] of [[baseline,false],[integrated,true]])
    for (const count of [25,100]) await compare(ref,count,modern);
  for (const edited of [25,100]) {
    const [old,current] = report.comparisons.filter(r => r.edited === edited);
    assert.equal(old.verified.matrixSha256,current.verified.matrixSha256);
    assert.equal(old.verified.displaysSha256,current.verified.displaysSha256);
  }
  await integration(integrated);
  if (process.argv[4]) await writeFile(process.argv[4],JSON.stringify(report,null,2)+'\n');
  console.log(report.checks);
  const selected = report.observations.importedTemplate;
  assert.deepEqual([selected.selectedInUI,report.observations.reloadedTemplate],
    [selected.saved,selected.saved],'v2のテンプレ選択を設定JSON再取込・ページ再読込の双方で復元する');
} finally { await browser.close(); }
