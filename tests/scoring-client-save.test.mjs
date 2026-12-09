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
  return {hooks:window.__scoringToolTestHooks, store, calls};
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
