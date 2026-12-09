import assert from 'node:assert/strict';
import test from 'node:test';
import { scoringEnvironment } from './helpers/scoring-environment.mjs';

const files = ['Code.gs', 'ScoringSave.gs', 'Templates.gs'];
test('settings retain selected v2 templates on round trip and drop legacy IDs on import', () => {
  const {context:g} = scoringEnvironment(files);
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
  const {context:gas, answer, target} = scoringEnvironment(files);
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
  const {context:g,target} = scoringEnvironment(files);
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
