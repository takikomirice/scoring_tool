import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

function client() {
  const html = readFileSync(new URL('../Index.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const store = new Map();
  const localStorage = { getItem:k=>store.get(k) ?? null, setItem:(k,v)=>store.set(k,v), removeItem:k=>store.delete(k), key:i=>[...store.keys()][i], get length(){return store.size;} };
  const window = {__SCORING_TOOL_ENABLE_TEST_HOOKS__:true};
  const calls=[]; let success, failure;
  const run={withSuccessHandler(fn){success=fn;return this},withFailureHandler(fn){failure=fn;return this},apiSaveRows(payload){calls.push({payload,success,failure})}};
  const google={script:{run}};
  runInNewContext(script, {window, localStorage, google, document:{readyState:'loading',addEventListener(){}}, console, setTimeout:()=>0, clearTimeout:()=>{}});
  return {hooks:window.__scoringToolTestHooks, store, calls, testWindow:window};
}

test('同じ行が送信中に再編集された場合は新しい下書きを残す', () => {
  const {hooks,store}=client();
  store.set('draft', JSON.stringify({'2':{scores:['0'],configRevision:'a'}}));
  const sent=JSON.parse(store.get('draft'))['2'];
  store.set('draft', JSON.stringify({'2':{scores:['1'],configRevision:'a'}}));
  hooks.removeSentDraft_('draft',2,sent);
  assert.equal(JSON.parse(store.get('draft'))['2'].scores[0], '1');
  hooks.removeSentDraft_('draft',2,JSON.parse(store.get('draft'))['2']);
  assert.equal(store.has('draft'),false);
});

test('保存先と列の版が揃った下書きだけを送信対象とする', () => {
  const {hooks}=client();
  assert.equal(hooks.isDraftForTarget_({spreadsheetId:'book',sheetId:4,configRevision:'r'},'book',4,'r'),true);
  assert.equal(hooks.isDraftForTarget_({spreadsheetId:'book',sheetId:4},'book',4,'r'),false);
  assert.equal(hooks.isDraftForTarget_({spreadsheetId:'book',sheetId:4,configRevision:'r'},'other',4,'r'),false);
});
test('保存応答は送信後の再編集を残し、対象識別子を含め、全件再取得しない', () => {
  const {hooks,store,calls}=client();
  const state=hooks.state, els=hooks.els;
  Object.assign(state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[],dirty:false});
  const key='gradingDraft:book:回答';
  const first={spreadsheetId:'book',sheetId:4,configRevision:'r',scores:['0'],comment:'',ruleOutputs:['','','']};
  store.set(key,JSON.stringify({'2':first}));
  hooks.flushPendingEdits(false);
  assert.equal(calls.length,1);
  assert.equal(calls[0].payload.sheetId,4);
  assert.equal(calls[0].payload.rows[0].scores[0],'0');
  store.set(key,JSON.stringify({'2':{...first,scores:['1']}}));
  calls[0].success({results:[{rowNumber:2,ok:true}],displayRefresh:{columns:[],rows:[]}});
  assert.equal(JSON.parse(store.get(key))['2'].scores[0],'1');
  assert.equal(calls.length,1);
});
test('保存中に別シートへ移動したら遅い応答はその表示を更新しない', () => {
  const {hooks,store,calls}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答A',spreadsheetId:'book',sheetId:1,configRevision:'r',rows:[],dirty:false});
  const key='gradingDraft:book:回答A';
  store.set(key,JSON.stringify({'2':{spreadsheetId:'book',sheetId:1,configRevision:'r',scores:['0'],comment:'',ruleOutputs:['','','']}}));
  hooks.flushPendingEdits(false);
  Object.assign(hooks.state,{currentSheet:'回答B',sheetId:2,rows:[{rowNumber:2,displays:['別シート']}]});
  calls[0].success({results:[{rowNumber:2,ok:true}],displayRefresh:{columns:['B'],rows:[{rowNumber:2,displays:['保存前のシート']}]}});
  assert.equal(hooks.state.rows[0].displays[0],'別シート');
  assert.equal(store.has(key),false);
});

test('旧下書きは確認前は変更せず、確認後に対象IDと列の版を付けて復元する', () => {
  const {hooks,store,testWindow}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[]});
  const key='gradingDraft:unknown:回答', old={scores:['0'],comment:'元の講評'};
  store.set(key,JSON.stringify({'2':old}));
  hooks.els.studentName={};hooks.els.rowIndex={};hooks.els.answers={};hooks.els.scoreInputs=[];hooks.els.ruleOutInputs=[];
  testWindow.confirm=()=>false;
  hooks.restoreLegacyDrafts_();
  assert.equal(store.has('gradingDraft:book:回答'),false);
  testWindow.confirm=()=>true;
  hooks.restoreLegacyDrafts_();
  const restored=JSON.parse(store.get('gradingDraft:book:回答'))['2'];
  assert.equal(restored.spreadsheetId,'book'); assert.equal(restored.sheetId,4); assert.equal(restored.configRevision,'r');
  assert.equal(restored.scores[0],'0'); assert.equal(JSON.parse(store.get(key))['2'].comment,'元の講評');
});
test('保存応答直前に入力中の同じ行はブラウザに退避してから送信済み差分を照合する', () => {
  const {hooks,store,calls}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:2}],currentIndex:0,dirty:false});
  hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'1'}));
  hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'手修正'}));
  const key='gradingDraft:book:回答';
  store.set(key,JSON.stringify({'2':{spreadsheetId:'book',sheetId:4,configRevision:'r',scores:['0'],comment:'',ruleOutputs:['','','']}}));
  hooks.flushPendingEdits(false);
  hooks.state.dirty=true;
  calls[0].success({results:[{rowNumber:2,ok:true}]});
  const pending=JSON.parse(store.get(key))['2'];
  assert.equal(pending.scores[0],'1'); assert.equal(pending.comment,'手修正');
});
