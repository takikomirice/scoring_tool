import test from 'node:test';
import assert from 'node:assert/strict';
import {saveFixture} from './helpers/scoring-save-fixture.mjs';

const plain = value => JSON.parse(JSON.stringify(value));
// Signature issued by c39b458 for the unmodified scoring fixture, including startRow.
const legacyRevision = '[1,2,["C","","","",""],["得点","","","",""],["E","","F"],["講評","","改善点"]]';

test('bootstrap returns the standalone config and target URL even when the target is unset', () => {
  const {context, target, props} = saveFixture();
  const boot = context.apiGetBootstrap();
  assert.deepEqual(Object.keys(boot).sort(), ['config','spreadsheetId','url']);
  assert.equal(boot.spreadsheetId, target.getId());
  assert.ok(boot.url.startsWith(target.getUrl()));
  assert.equal(boot.config.sheetName, '回答');
  props.delete('TARGET_SPREADSHEET_ID');
  assert.deepEqual(plain(context.apiGetBootstrap()), {config:plain(boot.config), spreadsheetId:'', url:''});
});

test('requires both target identifiers and the sheet name even if two books contain the same tab', () => {
  const {save, row, target, other, props, io} = saveFixture();
  for (const invalid of [{spreadsheetId:other.getId()}, {spreadsheetId:''}, {sheetId:null},
    {sheetId:other.getSheets()[0].getSheetId()}, {sheetName:''}, {sheetName:'改名'}]) {
    assert.throws(() => save([row(2)], invalid), /対象|保存先|シート/);
  }
  props.set('TARGET_SPREADSHEET_ID', other.getId());
  assert.throws(() => save([row(2)]), /対象|保存先/);
  assert.equal(io.some(op => op.op === 'write'), false);
  props.set('TARGET_SPREADSHEET_ID', target.getId());
});

test('a missing or old revision, header and out-of-range row have separate results; oversized batches write nothing', () => {
  const {save, row, io} = saveFixture({startRow:4, headerRow:2});
  const edits = [row(4, {configRevision:''}), row(4, {configRevision:'old'}), row(2),
    row(3), row(4.5), row(302), row(4,{scores:[]}), row(5)];
  assert.throws(() => save(Array(101).fill(row(4))), /100/);
  assert.equal(io.length, 0);
  const result = save(edits);
  assert.deepEqual(Array.from(result.results, r => r.ok), [false,false,false,false,false,false,false,true]);
  assert.ok(result.results.slice(0,-1).every(r => r.error));
  assert.deepEqual(io.filter(op => op.op === 'write').map(op => op.row), [5]);
});

test('changing only startRow keeps the column revision and checks each current or legacy draft against the new bounds', () => {
  const {context, row, answer, io} = saveFixture();
  const {spreadsheetId, sheetId, sheetName, configRevision} = context.apiGetInitData({sheetName:'回答'});
  const edits = [2,3,4,5].map(n => row(n, {
    configRevision:n % 2 === 0 ? legacyRevision : configRevision, scores:[9,'','','','']
  }));
  context.apiSetConfig({...context.apiGetConfig(), startRow:4});
  const reloaded = context.apiGetInitData({sheetName});
  assert.equal(reloaded.configRevision, configRevision);
  assert.deepEqual(JSON.parse(configRevision), [1,['C','','','',''],['得点','','','',''],['E','','F'],['講評','','改善点']]);
  const result = context.apiSaveRows({spreadsheetId, sheetId, sheetName, rows:edits, refreshDisplays:true});
  assert.equal(result.ok, false);
  assert.deepEqual(Array.from(result.results, r => r.ok), [false,false,true,true]);
  result.results.slice(0,2).forEach(r => assert.match(r.error, /範囲外/));
  assert.deepEqual(Array.from(result.displayRefresh.rows, r => r.rowNumber), [4,5]);
  assert.deepEqual(answer.rows.slice(1,5).map(cells => cells[2]), [0,'',9,9]);
  assert.deepEqual(io.filter(op => op.op === 'write').map(op => [op.row,op.height]), [[4,2]]);
});

test('legacy revisions require the original signature format and both destination identifiers', () => {
  const {save, row, io, other} = saveFixture();
  const old = JSON.parse(legacyRevision);
  const invalid = ['', null, '{}', ' ' + legacyRevision, JSON.stringify([...old,'extra']),
    ...[null,0,-1,2.5,'2',Number.MAX_SAFE_INTEGER + 1].map(start => JSON.stringify([old[0],start,...old.slice(2)])),
    ...[0,2,3,4,5].map(i => JSON.stringify(old.map((v,j) => j === i ? (i === 0 ? 2 : v.slice().reverse()) : v)))
  ];
  const result = save(invalid.map(configRevision => row(4,{configRevision})));
  assert.ok(result.results.every(r => !r.ok && /列設定/.test(r.error)));
  const edit = row(4,{configRevision:legacyRevision});
  assert.throws(() => save([edit],{spreadsheetId:other.getId()}), /採点対象/);
  assert.throws(() => save([edit],{sheetId:other.getSheets()[0].getSheetId()}), /採点対象/);
  assert.equal(io.some(op => op.op === 'write'), false);
});

test('changing the physical destination invalidates drafts, missing named headers cannot fall back to their old columns', () => {
  const {save, row, answer, props, io} = saveFixture({scoreHeaders:['得点']});
  const edit = row(2);
  const drafts = [edit, row(3,{configRevision:legacyRevision})];
  [answer.rows[0][2],answer.rows[0][3]] = [answer.rows[0][3],answer.rows[0][2]];
  assert.ok(save(drafts).results.every(r => !r.ok && /列設定/.test(r.error)));
  answer.rows[0][3] = '別の見出し';
  assert.throws(() => save([edit]), /得点/);
  const cfg = JSON.parse(props.get('CONFIG'));
  cfg.scoreHeaders = [];
  cfg.scoreCols[0] = 'G';
  props.set('CONFIG',JSON.stringify(cfg));
  assert.ok(save(drafts).results.every(r => !r.ok && /列設定/.test(r.error)));
  assert.equal(io.some(op => op.op === 'write'), false);
});

test('an inferred write header changing invalidates the draft even for a positional column', () => {
  const {save, row, answer, io} = saveFixture();
  answer.rows[0][2] = '新しい質問';
  assert.equal(save([row(2)]).results[0].ok, false);
  assert.equal(io.some(op => op.op === 'write'), false);
});

test('the settings book can also hold answers, but internal tabs cannot be used as targets', () => {
  const {save, row, settings, answer, props, io} = saveFixture();
  props.set('TARGET_SPREADSHEET_ID', settings.getId());
  const tab = settings.insertSheet('回答', structuredClone(answer.rows));
  const target = {spreadsheetId:settings.getId(),sheetId:tab.getSheetId()};
  const refresh = save([row(3)], target);
  assert.equal(refresh.ok, true);
  assert.equal(tab.rows[2][2], 0);
  assert.equal(answer.rows[2][2], '');
  for (const name of ['_rules','_templates','採点テンプレ']) {
    const internal = settings.insertSheet(name, structuredClone(answer.rows));
    assert.throws(() => save([row(3)], {...target,sheetId:internal.getSheetId(),sheetName:name}), /シート/);
    assert.equal(io.some(op => op.op === 'write' && op.sheetId === internal.getSheetId()), false);
  }
});

test('overlapping score and output columns fail before writes and release the save lock', () => {
  const {context, save, row, io, props} = saveFixture();
  const cfg = JSON.parse(props.get('CONFIG'));
  cfg.ruleOutputSlots[2].col = 'C';
  props.set('CONFIG', JSON.stringify(cfg));
  let locked = false;
  context.LockService.getScriptLock = () => ({
    waitLock() { locked = true; }, releaseLock() { locked = false; }
  });
  assert.throws(() => save([row(2)]), /重複/);
  assert.equal(locked, false);
  assert.equal(io.some(op => op.op === 'write'), false);
  cfg.commentCol = 'c';
  cfg.ruleOutputSlots = [];
  props.set('CONFIG', JSON.stringify(cfg));
  assert.throws(() => save([row(2)]), /重複/);
});

test('empty display configuration and refresh opt-out do not read answer cells', () => {
  const {save, row, io} = saveFixture({displayCols:[]});
  assert.deepEqual(plain(save([row(2)]).displayRefresh), {columns:[],rows:[{rowNumber:2,displays:[]}]});
  assert.equal(save([row(2)],{refreshDisplays:false}).displayRefresh, undefined);
  assert.equal(io.some(op => op.op === 'read' && op.row > 1), false);
});

test('position of empty slots, zero, omitted feedback and literal feedback survive saving', () => {
  const {save, row, answer} = saveFixture({ruleOutputSlots:[{col:'E'}, {}, {col:'F'}]});
  answer.rows[1].splice(2,4,9,'=1+1','before','third');
  const result = save([row(2,{scores:['','','','',''], ruleOutputs:['',null,'=1+1']}), row(3)]);
  assert.equal(result.ok, true);
  assert.deepEqual(answer.rows[1].slice(2), [9,'=1+1','',"'=1+1"]);
  assert.equal(answer.rows[2][2], 0);
  assert.equal(save([row(2,{comment:'new'})]).ok, true);
  assert.deepEqual(answer.rows[1].slice(4), ['new',"'=1+1"]);
});

test('output three alone does not write to an unused comment column; old config uses commentCol', () => {
  const sparse = saveFixture({ruleOutputSlots:[{},{},{col:'F'}]});
  sparse.answer.rows[1][4] = '=1+1';
  assert.equal(sparse.save([sparse.row(2,{comment:'',ruleOutputs:['','','three']})]).ok, true);
  assert.deepEqual(sparse.answer.rows[1].slice(4), ['=1+1', 'three']);
  const legacy = saveFixture({ruleOutputSlots:[]});
  assert.equal(legacy.save([legacy.row(2,{comment:'old config'})]).ok, true);
  assert.equal(legacy.answer.rows[1][4], 'old config');
});

test('duplicate row edits retain input order and a blank score preserves the preceding edit', () => {
  const {save, row, answer} = saveFixture();
  const result = save([row(9,{comment:'first'}), row(2), row(9,{scores:['','','','',''],comment:'last'})]);
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.results, r => r.rowNumber), [9,2,9]);
  assert.deepEqual(Array.from(result.displayRefresh.rows, r => r.rowNumber), [2,9]);
  assert.deepEqual(answer.rows[8].slice(2,5), [0,'=1+1','last']);
});

test('a failed later column segment identifies its row and retry completes it', () => {
  const {save, row, answer, io} = saveFixture();
  answer.beforeWrite = (r,c,values) => {
    if (c === 5 && r <= 3 && 3 < r + values.length) throw Error('write failed');
  };
  const edits = [2,3,4].map(n => row(n,{comment:'saved'}));
  const result = save(edits);
  assert.deepEqual(Array.from(result.results, r => r.ok), [true,false,true]);
  assert.match(result.results[1].error, /write failed/);
  assert.deepEqual(Array.from(result.displayRefresh.rows, r => r.rowNumber), [2,4]);
  assert.deepEqual(io.filter(op => op.op === 'read' && op.row > 1).map(op => op.row).sort(), [2,2,4,4]);
  delete answer.beforeWrite;
  assert.equal(save([edits[1]]).ok, true);
  assert.deepEqual(answer.rows.slice(1,4).map(r => r.slice(2,5)), Array(3).fill([0,'=1+1','saved']));
});

test('refresh failure leaves confirmed writes successful and a commit failure marks them retryable', () => {
  const {save, row, context, answer} = saveFixture();
  const getRange = answer.getRange;
  answer.getRange = (r,c,...rest) => {
    const range = getRange(r,c,...rest);
    if (r > 1 && c === 2) range.getValues = () => { throw Error('read failed'); };
    return range;
  };
  const result = save([row(3)]);
  assert.equal(result.ok, true);
  assert.equal(result.results[0].ok, true);
  assert.equal(answer.rows[2][2], 0);
  assert.deepEqual(plain(result.displayRefresh), {error:'read failed'});
  context.SpreadsheetApp.flush = () => {throw Error('flush failed');};
  const failed = save([row(3)]);
  assert.equal(failed.results[0].ok, false);
  assert.match(failed.results[0].error, /flush failed/);
});
