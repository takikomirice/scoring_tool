import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { scoringEnvironment } from './helpers/scoring-environment.mjs';
import { templateEnvironment } from './helpers/template-environment.mjs';
import { samplePack } from './helpers/scoring-contract.mjs';

test('保存時は設定中のテンプレの制限を再確認し、不正な行の得点も講評も書き込まない', () => {
  const {c, answer} = templateEnvironment();
  const pack = samplePack();
  pack.templates[0].scorePolicy[0].values = [0,1,2,3];
  c.scoringImportTemplatePack(pack);
  c.apiSetConfig({...c.apiGetConfig(), ruleTemplateId:pack.templates[0].name});
  const {spreadsheetId,sheetId,sheetName,configRevision} = c.apiGetInitData({sheetName:'回答'});
  const edit = (rowNumber,score) => ({rowNumber,configRevision,scores:[score,'','','',''],comment:'講評'});
  const result = c.apiSaveRows({spreadsheetId,sheetId,sheetName,rows:[edit(2,9),edit(3,'0'),edit(4,'')]});
  assert.deepEqual(Array.from(result.results,r=>r.ok),[false,true,true]);
  assert.match(result.results[0].error,/枠1/);
  assert.deepEqual(answer.rows.slice(1,4).map(r=>[r[2],r[4]]),[[0,''],[0,'講評'],[0,'講評']]);
});

test('both web routes render only their own screen from Index.html', () => {
  const {context:g} = scoringEnvironment();
  const main = g.doGet();
  const editor = g.doGet({parameter: {page: 'templates'}});
  assert.equal(main.getTitle(), '採点くん');
  assert.equal(editor.getTitle(), '採点テンプレ');
  assert.match(main.getContent(), /id="openTemplateEditorNav"/);
  assert.doesNotMatch(main.getContent(), /id="ruleGrid"/);
  assert.match(editor.getContent(), /id="ruleGrid"/);
  assert.doesNotMatch(editor.getContent(), /id="openTemplateEditorNav"/);
});

test('採点メニューは最後に開いた公開デプロイを優先する', () => {
  const {context:g, props} = scoringEnvironment();
  const original = 'https://script.google.com/macros/s/AKfy_original/exec';
  const latest = 'https://script.google.com/a/macros/example.com/s/AKfy_latest/exec';
  const testUrl = 'https://script.google.com/macros/s/AKfy_test/dev';
  let serviceUrl = testUrl;
  let dialog, alert, menuItem;
  g.ScriptApp.getService = () => ({getUrl: () => serviceUrl});
  g.SpreadsheetApp.getUi = () => ({
    createMenu: () => ({
      addItem(label, handler) {
        menuItem = {label, handler};
        return this;
      },
      addToUi() {}
    }),
    showModalDialog: content => { dialog = content; },
    alert: message => { alert = message; }
  });
  g.HtmlService.createTemplate = source => ({
    evaluate() { return source.replace('<?= url ?>', this.url); }
  });

  g.onOpen();
  assert.equal(menuItem.label, '採点テンプレ作成画面へ');
  const openMenuLink = () => g[menuItem.handler]();
  openMenuLink();
  assert.match(alert, /公開 URL/);
  assert.equal(dialog, undefined);

  serviceUrl = original;
  openMenuLink();
  assert.ok(dialog.includes(`href="${original}?page=templates"`));
  assert.equal(props.has('LAST_WEB_APP_URL'), false);

  g.doGet();
  assert.equal(props.get('LAST_WEB_APP_URL'), original);
  serviceUrl = latest;
  g.doGet({parameter: {page: 'templates'}});
  assert.equal(props.get('LAST_WEB_APP_URL'), latest);

  serviceUrl = testUrl;
  g.doGet();
  assert.equal(props.get('LAST_WEB_APP_URL'), latest);
  serviceUrl = original;
  openMenuLink();
  const href = `${latest}?page=templates`;
  assert.ok(dialog.includes(`href="${href}" target="_blank"`));

  const source = dialog.match(/<script>([\s\S]*?)<\/script>/)[1];
  const actions = [];
  const openedTab = {
    opener: {},
    location: {replace(url) {
      assert.equal(openedTab.opener, null);
      actions.push(url);
    }}
  };
  const browser = {
    document: {getElementById(id) {
      assert.ok(dialog.includes(`id="${id}" href="${href}"`));
      return {href};
    }},
    window: {open: () => null},
    google: {script: {host: {close: () => actions.push('close')}}}
  };
  runInNewContext(source, {...browser});
  assert.deepEqual(actions, []);
  browser.window.open = (url, target) => {
    assert.equal(url, 'about:blank');
    assert.equal(target, '_blank');
    return openedTab;
  };
  runInNewContext(source, {...browser});
  assert.deepEqual(actions, [href, 'close']);
});

test('settings retain selected v2 templates on round trip and drop legacy IDs on import', () => {
  const {context:g} = scoringEnvironment();
  const cfg = g.apiGetConfig();
  cfg.ruleTemplateId = '同名テンプレ';
  g.apiSetConfig(cfg);
  const exported = g.apiExportConfig();
  assert.equal(g.apiImportConfig(exported).ruleTemplateId,'同名テンプレ');
  delete exported.meta.templateFormat;
  assert.equal(g.apiImportConfig(exported).ruleTemplateId,'');
  assert.equal(g.apiRestoreLatestConfigBackup().ruleTemplateId,'同名テンプレ');
});
test('boot, read, edit and save use the selected workbook and preserve empty slot positions', () => {
  const {context:gas, answer, target} = scoringEnvironment();
  const cfg = gas.apiGetBootstrap().config;
  cfg.scoreCols = ['', '', 'C', '', ''];
  cfg.ruleOutputSlots = [{}, {}, {col:'F', enabled:true, target:'出力3'}];
  gas.apiSetConfig(cfg);
  const init = gas.apiGetInitData({sheetName:'回答'});
  assert.equal(init.spreadsheetId, target.getId());
  assert.equal(init.sheetId, answer.getSheetId());
  assert.equal(init.config.scoreCols[2], 'C');
  assert.equal(init.config.ruleOutputSlots[2].col, 'F');
  const payload = {spreadsheetId:init.spreadsheetId, sheetId:init.sheetId, sheetName:init.sheetName,
    refreshDisplays:true, rows:[{rowNumber:3, configRevision:init.configRevision,
      scores:['','',0,'',''], ruleOutputs:['','','=文字']} ]};
  const result = gas.apiSaveRows(payload);
  assert.equal(result.ok,true);
  assert.equal(result.displayRefresh.rows.length,1);
  assert.deepEqual(answer.rows[2].slice(2),[0,'=1+1','',"'=文字"]);
});

test('header mismatch returns repair information and internal tabs stay outside scoring', () => {
  const {context:g,target} = scoringEnvironment();
  target.insertSheet('採点テンプレ');
  const cfg = g.apiGetConfig();
  cfg.scoreHeaders = ['廃止','','','',''];
  g.apiSetConfig(cfg);
  assert.deepEqual(Array.from(g.apiGetSheets()),['回答']);
  const response = g.apiGetInitData({sheetName:'回答'});
  assert.match(response.error,/見出し/);
  assert.ok(response.allHeaders.length);
  assert.equal(response.configRevision,undefined);
  assert.throws(()=>g.apiGetInitData({sheetName:'採点テンプレ'}));
});
