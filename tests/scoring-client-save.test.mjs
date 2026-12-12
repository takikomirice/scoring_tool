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
  const calls=[], timers=[]; let success, failure;
  const run={withSuccessHandler(fn){success=fn;return this},withFailureHandler(fn){failure=fn;return this},apiSaveRows(payload){calls.push({method:'apiSaveRows',payload,success,failure})},apiSetConfig(payload){calls.push({method:'apiSetConfig',payload,success,failure})},apiGetInitData(payload){calls.push({method:'apiGetInitData',payload,success,failure})}};
  const google={script:{run}};
  const document = {readyState:'loading',addEventListener(){},createElement:()=>({}),createDocumentFragment:()=>({})};
  runInNewContext(script, {window, localStorage, google, document, console:{...console,error(){}}, setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length}, clearTimeout:()=>{}});
  return {hooks:window.__scoringToolTestHooks, store, calls, testWindow:window, localStorage, timers};
}

test('制限外の点数と古い講評を下書きにも送信対象にもせず、修正後に保存できる', () => {
  const {hooks:{state,els,handleScoresChanged,flushPendingEdits},store,calls}=client();
  Object.assign(state,{config:{ruleTemplateId:'A'},currentSheet:'回答',spreadsheetId:'book',sheetId:4,
    configRevision:'r',rows:[{rowNumber:2}],currentIndex:0,currentRules:[],
    currentRulesResult:{ok:true,scorePolicy:[{mode:'list',values:[0,1]}]}});
  els.statusText={style:{}};
  els.scoreInputs=['9','','','',''].map(value=>({value}));
  els.ruleOutInputs=[{value:'前の講評',style:{}}];
  handleScoresChanged();
  flushPendingEdits(false);
  assert.equal(calls.length,0);
  assert.equal(store.has('gradingDraft:book:回答'),false);
  assert.match(els.statusText.textContent,/枠1/);
  assert.equal(state.dirty,true);
  assert.equal(els.scoreInputs[0].value,'9');
  assert.equal(els.ruleOutInputs[0].value,'前の講評');
  els.scoreInputs[0].value='0';
  handleScoresChanged();
  flushPendingEdits(false);
  assert.equal(calls[0].payload.rows[0].scores[0],'0');
});

test('得点列だけを変更しても現在行と旧列の下書きを保持し、新しい版で次の採点を送る', () => {
  const {hooks:{state,els,saveConfig,flushPendingEdits},store,calls}=client();
  const config={startRow:2,headerRow:1,displayCols:['','','','',''],scoreCols:['C','','','',''],
    scoreHeaders:['旧','','','',''],ruleOutputSlots:[1,2,3].map(i=>({target:'出力'+i,col:'',header:'',enabled:false}))};
  Object.assign(state,{config,currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'old',
    rows:[{rowNumber:3}],currentIndex:0,dirty:false,allHeaders:[{col:'C',label:'旧'},{col:'D',label:'新'}]});
  Object.assign(els,{startRowInput:{value:'2'},settingsStatus:{style:{}},statusText:{style:{}},
    scoreHeaderSelects:[{value:'新',appendChild(){}}],studentName:{},rowIndex:{},answers:{appendChild(){}},
    scoreInputs:['7','','','',''].map(value=>({value,focus(){},select(){}})),ruleOutInputs:[]});
  const key='gradingDraft:book:回答';
  const old={spreadsheetId:'book',sheetId:4,configRevision:'old',scores:['8','','','','']};
  store.set(key,JSON.stringify({2:old}));
  saveConfig();
  assert.equal(calls[0].payload.scoreCols[0],'D');
  calls[0].success(calls[0].payload);
  assert.deepEqual(calls.map(c=>c.method),['apiSetConfig','apiGetInitData']);
  calls[1].success({spreadsheetId:'book',sheetId:4,sheetName:'回答',configRevision:'new',config:calls[0].payload,
    rows:[{rowNumber:2,displays:[],scores:['1']},{rowNumber:3,displays:[],scores:['2']}]});
  assert.equal(els.rowIndex.textContent,'3');
  assert.equal(els.scoreInputs[0].value,'2');
  els.scoreInputs[0].value='6';
  state.dirty=true;
  flushPendingEdits(false);
  assert.deepEqual(Array.from(calls[2].payload.rows,r=>[r.rowNumber,r.configRevision,r.scores[0]]),[[3,'new','6']]);
  assert.deepEqual(JSON.parse(store.get(key))[2],old);
});

test('編集中の得点を退避できなければ旧列の設定を維持し、修正後に旧版で退避する', () => {
  const {hooks:{state,els,saveConfig},store,calls}=client();
  Object.assign(state,{config:{scoreCols:['C','','','','']},currentSheet:'回答',spreadsheetId:'book',sheetId:4,
    configRevision:'old',rows:[{rowNumber:2}],currentIndex:0,dirty:true,allHeaders:[{col:'D',label:'新'}]});
  Object.assign(els,{startRowInput:{value:'2'},settingsStatus:{style:{}},statusText:{style:{}},
    scoreHeaderSelects:[{value:'新'}],scoreInputs:['不正','','','',''].map(value=>({value})),ruleOutInputs:[]});
  saveConfig();
  assert.equal(calls.length,0);
  assert.equal(state.config.scoreCols[0],'C');
  assert.equal(els.scoreInputs[0].value,'不正');
  els.scoreInputs[0].value='7';
  saveConfig();
  assert.equal(calls[0].payload.scoreCols[0],'D');
  const draft=JSON.parse(store.get('gradingDraft:book:回答'))[2];
  assert.equal(draft.configRevision,'old');
  assert.equal(draft.scores[0],'7');
});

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
  assert.equal(restored.scores[0],'0'); assert.equal(store.has(key),false);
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

test('別ブックや別シートと判明する下書きは候補にも保存要求にも含めない', () => {
  const {hooks,store,calls,testWindow}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'new',rows:[]});
  hooks.els.studentName={};hooks.els.rowIndex={};hooks.els.answers={};hooks.els.scoreInputs=[];hooks.els.ruleOutInputs=[];
  store.set('gradingDraft:other:回答',JSON.stringify({'2':{scores:['1'],comment:'別ブック旧キー'}}));
  store.set('gradingDraft:book:回答',JSON.stringify({'3':{spreadsheetId:'book',sheetId:5,configRevision:'old',scores:['2'],comment:'別シート'}}));
  store.set('gradingDraft:unknown:回答',JSON.stringify({'4':{spreadsheetId:'other',sheetId:4,configRevision:'old',scores:['3'],comment:'別ブックID'},'5':{scores:['0'],comment:'特定不能'}}));
  let message='';testWindow.confirm=m=>{message=m;return true}; hooks.restoreLegacyDrafts_();
  assert.doesNotMatch(message,/別ブック旧キー|別シート|別ブックID/);
  assert.match(message,/特定不能/);
  const target=JSON.parse(store.get('gradingDraft:book:回答'));
  assert.deepEqual(Object.keys(target).sort(),['3','5']);
  hooks.flushPendingEdits(false);
  assert.equal(calls.length,1);
  assert.deepEqual(Array.from(calls[0].payload.rows,r=>r.rowNumber),[5]);
  assert.equal(calls[0].payload.spreadsheetId,'book');assert.equal(calls[0].payload.sheetId,4);
});

test('旧下書きを復元して送信した後に再実行しても二重送信しない', () => {
  const {hooks,store,calls,testWindow}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[]});
  hooks.els.studentName={};hooks.els.rowIndex={};hooks.els.answers={};hooks.els.scoreInputs=[];hooks.els.ruleOutInputs=[];
  store.set('gradingDraft:unknown:回答',JSON.stringify({'2':{scores:['0'],comment:'旧'}}));
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);
  calls[0].success({results:[{rowNumber:2,ok:true}]});
  hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);
  assert.equal(calls.length,1);
});

test('同じ行の古い列版と編集中の値を両方保持して復旧できる', () => {
  const {hooks,store,testWindow}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'new',rows:[{rowNumber:2}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'9'}));
  hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'編集中'}));
  const key='gradingDraft:book:回答';
  store.set(key,JSON.stringify({'2':{spreadsheetId:'book',sheetId:4,configRevision:'old',scores:['1'],comment:'旧下書き'}}));
  hooks.flushPendingEdits(false);
  assert.match(hooks.els.statusText.textContent,/下書き.*照合.*復元/);
  assert.equal(hooks.els.scoreInputs[0].value,'9');
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();
  assert.equal(hooks.els.scoreInputs[0].value,'9');
  assert.equal(JSON.parse(store.get(key))['2'].scores[0],'9');
  assert.ok([...store.values()].some(v=>v.includes('旧下書き')));
});

test('署名のstartRowだけ異なる正規旧版は新しい列版と同じ対象として扱う', () => {
  const {hooks}=client();
  const rev=JSON.stringify([1,['C'],['点'],['E'],['講評']]);
  const old=JSON.stringify([1,2,['C'],['点'],['E'],['講評']]);
  const draft={spreadsheetId:'book',sheetId:4,configRevision:old};
  assert.equal(hooks.isDraftForTarget_(draft,'book',4,rev),true);
  assert.equal(hooks.isDraftForTarget_({...draft,configRevision:' '+old},'book',4,rev),false);
  assert.equal(hooks.isDraftForTarget_({...draft,configRevision:JSON.stringify([1,0,['C'],['点'],['E'],['講評']])},'book',4,rev),false);
  assert.equal(hooks.isDraftForTarget_({...draft,configRevision:JSON.stringify([1,2,['D'],['点'],['E'],['講評']])},'book',4,rev),false);
});
test('編集中の入力を送信後、保管した旧下書きも復元でき、再復元では再送されない', () => {
  const {hooks,store,calls,testWindow}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'new',rows:[{rowNumber:2}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'9'}));
  hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'編集中'}));
  const key='gradingDraft:book:回答';store.set(key,JSON.stringify({'2':{spreadsheetId:'book',sheetId:4,configRevision:'old',scores:['1'],comment:'旧下書き'}}));
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);
  assert.equal(calls[0].payload.rows[0].scores[0],'9');calls[0].success({results:[{rowNumber:2,ok:true}]});
  hooks.state.rows=[];hooks.els.studentName={};hooks.els.rowIndex={};hooks.els.answers={};
  hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);
  assert.equal(calls[1].payload.rows[0].scores[0],'1');calls[1].success({results:[{rowNumber:2,ok:true}]});
  hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);assert.equal(calls.length,2);
});

test('新旧の同じ保存列の署名を持つ行はどちらも送信できる', () => {
  const {hooks,store,calls}=client();
  const rev=JSON.stringify([1,['C'],['点'],['E'],['講評']]), old=JSON.stringify([1,2,['C'],['点'],['E'],['講評']]);
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:rev,rows:[],dirty:false});
  store.set('gradingDraft:book:回答',JSON.stringify({'2':{spreadsheetId:'book',sheetId:4,configRevision:old,scores:['0']},'3':{spreadsheetId:'book',sheetId:4,configRevision:rev,scores:['1']}}));
  hooks.flushPendingEdits(false);
  assert.deepEqual(Array.from(calls[0].payload.rows,r=>r.rowNumber),[2,3]);
  assert.equal(calls[0].payload.rows[0].configRevision,old);assert.equal(calls[0].payload.rows[1].configRevision,rev);
});
test('破損した下書きデータを新規扱いして上書きしない', () => {
  const {hooks,store}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:2}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},()=>({value:'7'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'入力'}));
  const key='gradingDraft:book:回答';store.set(key,'{broken');hooks.flushPendingEdits(false);
  assert.equal(store.get(key),'{broken');assert.equal(hooks.els.scoreInputs[0].value,'7');
});
test('ローカル保存に一度失敗して復元を再試行しても保管下書きが重複しない', () => {
  const {hooks,store,testWindow,localStorage}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'new',rows:[{rowNumber:2}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'9'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'編集中'}));
  const key='gradingDraft:book:回答';store.set(key,JSON.stringify({'2':{spreadsheetId:'book',sheetId:4,configRevision:'old',scores:['1'],comment:'旧'}}));
  const originalSet=localStorage.setItem;let fail=true;localStorage.setItem=(k,v)=>{if(k===key && fail){fail=false;throw Error('書込失敗');}originalSet(k,v)};
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();hooks.restoreLegacyDrafts_();
  assert.equal([...store.keys()].filter(k=>k.startsWith('gradingDraftRecovery:')).length,1);
  assert.equal(JSON.parse(store.get(key))['2'].scores[0],'9');
});
test('元の旧下書きの削除が失敗しても二重送信せず、安全に後続処理を再試行できる', () => {
  const {hooks,store,calls,testWindow,localStorage}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[],dirty:false});
  hooks.els.studentName={};hooks.els.rowIndex={};hooks.els.answers={};hooks.els.scoreInputs=[];hooks.els.ruleOutInputs=[];
  const source='gradingDraft:unknown:回答';store.set(source,JSON.stringify({'2':{scores:['0'],comment:'旧'}}));
  const originalRemove=localStorage.removeItem;let failures=2;localStorage.removeItem=k=>{if(k===source && failures-- > 0)throw Error('削除失敗');originalRemove(k)};
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);
  assert.equal(calls.length,0);
  hooks.flushPendingEdits(false);assert.equal(calls.length,1);calls[0].success({results:[{rowNumber:2,ok:true}]});
  hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);assert.equal(calls.length,1);
});
test('既存の非数値得点を変更せず講評だけ修正した場合は得点を書き戻さない', () => {
  const {hooks,calls}=client();
  Object.assign(hooks.state,{config:{ruleTemplateId:''},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:2,scores:['欠'],_sheetScores:['欠']}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'欠'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'手修正'}));
  hooks.flushPendingEdits(false);
  assert.equal(calls.length,1);assert.equal(calls[0].payload.rows[0].scores[0],'');assert.equal(calls[0].payload.rows[0].comment,'手修正');
  assert.equal(hooks.els.scoreInputs[0].value,'欠');
});

test('利用者が新たに入力した非数値得点は送信せず入力を保持する', () => {
  const {hooks,calls}=client();
  Object.assign(hooks.state,{config:{ruleTemplateId:''},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:2,scores:['欠'],_sheetScores:['欠']}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'不正'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'手修正'}));
  hooks.flushPendingEdits(false);
  assert.equal(calls.length,0);assert.match(hooks.els.statusText.textContent,/数値/);assert.equal(hooks.els.scoreInputs[0].value,'不正');
});

test('テンプレ未読込でも空の出力枠を詰めず出力3の列を維持する',()=>{
  const {hooks}=client();
  hooks.state.currentRulesResult=null;
  const slots=hooks.resolveRuleOutputSlots_({ruleOutputSlots:[{target:'',col:'',enabled:false},{target:'',col:'',enabled:false},{target:'出力3',col:'F',enabled:true}]},[],[]);
  assert.equal(slots[0].col,'');assert.equal(slots[1].col,'');assert.equal(slots[2].col,'F');
});
test('開始行を変更した場合は入力を退避し、設定の保存成功後に一度だけ再取得する',()=>{
  const {hooks,store,calls}=client();
  Object.assign(hooks.state,{config:{startRow:2},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:2}],currentIndex:0,dirty:true});
  hooks.els.startRowInput={value:'3'};hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'1'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'未送信'}));
  hooks.persistStartRow_();
  assert.equal(calls.length,1);assert.equal(calls[0].method,'apiSetConfig');assert.equal(JSON.parse(store.get('gradingDraft:book:回答'))['2'].comment,'未送信');
  calls[0].success({startRow:3});assert.equal(calls.length,2);assert.equal(calls[1].method,'apiGetInitData');assert.equal(calls[1].payload.startRow,3);
});

test('開始行保存中の追加入力は失敗時に消えず、再取得は行わない',()=>{
  const {hooks,calls}=client();
  Object.assign(hooks.state,{config:{startRow:2},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:2}],currentIndex:0,dirty:false});
  hooks.els.startRowInput={value:'3'};hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},()=>({value:''}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:''}));
  hooks.persistStartRow_();hooks.els.scoreInputs[0].value='4';hooks.state.dirty=true;calls[0].failure(new Error('通信失敗'));
  assert.equal(calls.length,1);assert.equal(hooks.els.scoreInputs[0].value,'4');assert.match(hooks.els.statusText.textContent,/通信失敗/);
});
test('既存の文字を数値へ変更して保存した後、元の文字を新規入力すると拒否する',()=>{
  const {hooks,calls}=client();
  Object.assign(hooks.state,{config:{ruleTemplateId:''},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:2,scores:['欠'],_sheetScores:['欠']}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'0'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'講評'}));
  hooks.flushPendingEdits(false);calls[0].success({results:[{rowNumber:2,ok:true}]});
  hooks.els.scoreInputs[0].value='欠';hooks.state.dirty=true;hooks.flushPendingEdits(false);
  assert.equal(calls.length,1);assert.match(hooks.els.statusText.textContent,/数値/);
});

test('開始行が変更されていなければ設定保存せず一度だけ再取得する',()=>{
  const {hooks,calls}=client();
  Object.assign(hooks.state,{config:{startRow:2},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[],dirty:false});
  hooks.els.startRowInput={value:'2'};hooks.persistStartRow_();
  assert.deepEqual(calls.map(c=>c.method),['apiGetInitData']);
});

test('テンプレ未読込の設定保存は空の出力1と出力3の列をそのまま送る',()=>{
  const {hooks,calls}=client();
  Object.assign(hooks.state,{config:{startRow:2,ruleOutputSlots:[{target:'',col:'',enabled:false},{target:'',col:'',enabled:false},{target:'出力3',col:'F',enabled:true}]},allHeaders:[{col:'F',label:'改善'}],rows:[]});
  hooks.els.startRowInput={value:'2'};hooks.els.settingsStatus={style:{}};hooks.els.ruleOutColInputs=[{value:''},{value:''},{value:'改善'}];hooks.els.ruleOutEnableInputs=[{checked:false},{checked:false},{checked:true}];
  hooks.saveConfig();
  assert.equal(calls[0].method,'apiSetConfig');assert.equal(calls[0].payload.ruleOutputSlots.length,3);assert.equal(calls[0].payload.ruleOutputSlots[0].col,'');assert.equal(calls[0].payload.ruleOutputSlots[2].col,'F');
});
test('開始行の保存応答を待つ間に入力された内容も再取得前に退避する',()=>{
  const {hooks,store,calls}=client();
  Object.assign(hooks.state,{config:{startRow:2},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:2}],currentIndex:0,dirty:false});
  hooks.els.startRowInput={value:'3'};hooks.els.scoreInputs=Array.from({length:5},()=>({value:''}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:''}));
  hooks.persistStartRow_();hooks.els.scoreInputs[0].value='4';hooks.els.ruleOutInputs[0].value='遅延中の入力';hooks.state.dirty=true;
  calls[0].success({startRow:3});
  assert.equal(JSON.parse(store.get('gradingDraft:book:回答'))['2'].comment,'遅延中の入力');assert.deepEqual(calls.map(c=>c.method),['apiSetConfig','apiGetInitData']);
});

test('再取得応答までの追加入力が保全できない場合、表示中の入力を上書きしない',()=>{
  const {hooks,store,calls}=client();
  Object.assign(hooks.state,{config:{startRow:2},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'new',rows:[{rowNumber:2}],currentIndex:0,dirty:false});
  hooks.els.startRowInput={value:'2'};hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'7'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'編集中'}));
  store.set('gradingDraft:book:回答',JSON.stringify({'2':{spreadsheetId:'book',sheetId:4,configRevision:'old',scores:['1']}}));
  hooks.persistStartRow_();hooks.state.dirty=true;calls[0].success({rows:[],sheetName:'回答'});
  assert.equal(hooks.els.scoreInputs[0].value,'7');assert.equal(hooks.state.rows[0].rowNumber,2);assert.match(hooks.els.statusText.textContent,/復元/);
});
test('出力3だけに列がある場合、古いcommentColを空の出力1へ戻さない',()=>{
  const {hooks}=client();
  const slots=hooks.resolveRuleOutputSlots_({commentCol:'D',commentHeader:'古い',ruleOutputSlots:[{col:'',header:'',enabled:false},{col:'',header:'',enabled:false},{target:'出力3',col:'F',enabled:true}]},[],[]);
  assert.equal(slots[0].col,'');assert.equal(slots[0].header,'');assert.equal(slots[2].col,'F');
});
test('旧下書きとの衝突中も新しく入力した不正得点を送信可能な下書きにしない',()=>{
  const {hooks,store,calls,testWindow}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'new',rows:[{rowNumber:2,scores:['1'],_sheetScores:['1']}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'不正'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'手修正'}));
  const key='gradingDraft:book:回答';store.set(key,JSON.stringify({'2':{spreadsheetId:'book',sheetId:4,configRevision:'old',scores:['1'],comment:'旧'}}));
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);
  assert.equal(calls.length,0);assert.equal(hooks.els.scoreInputs[0].value,'不正');assert.match(hooks.els.statusText.textContent,/数値/);assert.equal(JSON.parse(store.get(key))['2'].comment,'旧');
});
test('同じ行に既存の未送信編集がある場合は旧下書きで上書きしない',()=>{
  const {hooks,store,testWindow}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[],dirty:false});
  hooks.els.statusText={style:{}};hooks.els.studentName={};hooks.els.rowIndex={};hooks.els.answers={};hooks.els.scoreInputs=[];hooks.els.ruleOutInputs=[];
  const current={spreadsheetId:'book',sheetId:4,configRevision:'r',scores:['7'],comment:'新しい未送信'};
  store.set('gradingDraft:book:回答',JSON.stringify({'2':current}));store.set('gradingDraft:unknown:回答',JSON.stringify({'2':{scores:['1'],comment:'古い未送信'}}));
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();
  assert.equal(JSON.parse(store.get('gradingDraft:book:回答'))['2'].comment,'新しい未送信');
  assert.equal(JSON.parse(store.get('gradingDraft:unknown:回答'))['2'].comment,'古い未送信');
});
test('既存の文字得点を保持しながら別の枠を変えても自動講評を評価できる',()=>{
  const {hooks}=client();
  Object.assign(hooks.state,{config:{ruleTemplateId:'A',ruleOutputSlots:[{col:'D',enabled:true},{enabled:false},{enabled:false}]},currentSheet:'回答',rows:[{rowNumber:2,scores:['欠',''],_sheetScores:['欠','']}],currentIndex:0,
    currentRulesResult:{ok:true,tableFormat:true,scorePolicy:Array.from({length:5},()=>({mode:'any'}))},currentRules:[{target:'出力1',message:'生成 {枠2}',_rowNumber:2,_tableConditions:[{op:'any'},{op:'=',value:1},{op:'any'},{op:'any'},{op:'any'}]}],currentRulesHeaders:[]});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i===0?'欠':i===1?'1':''}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'旧',style:{}}));
  hooks.handleScoresChanged();hooks.finishPendingFeedback_();
  assert.equal(hooks.els.ruleOutInputs[0].value,'生成 1');assert.equal(hooks.els.scoreInputs[0].value,'欠');
});
test('復旧保管データも識別子が異なる場合は復元しない',()=>{
  const {hooks,store,calls,testWindow}=client();
  Object.assign(hooks.state,{config:{},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[],dirty:false});
  hooks.els.statusText={style:{}};let asked=false;testWindow.confirm=()=>{asked=true;return true};
  store.set('gradingDraftRecovery:collision',JSON.stringify({spreadsheetId:'book',sheetId:4,sheetName:'回答',rowNumber:2,draft:{spreadsheetId:'other',sheetId:4,scores:['1']}}));
  hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);
  assert.equal(asked,false);assert.equal(calls.length,0);
});

test('同名シートの旧IDの下書きがあっても現在の編集を保存し、両IDの下書きを復元できる',()=>{
  const {hooks,store,calls,testWindow}=client(); const key='gradingDraft:book:回答';
  Object.assign(hooks.state,{config:{startRow:2},startRow:2,currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:3}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'4'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'現在の行'}));
  store.set(key,JSON.stringify({'3':{spreadsheetId:'book',sheetId:5,configRevision:'r',scores:['7'],comment:'旧シート'}}));
  hooks.flushPendingEdits(false);
  assert.equal(calls.length,1);assert.equal(calls[0].payload.sheetId,4);assert.equal(calls[0].payload.rows[0].scores[0],'4');
  assert.ok([...store.values()].some(v=>v.includes('旧シート') && v.includes('"sheetId":5')));
  calls[0].success({results:[{rowNumber:3,ok:true}]});
  Object.assign(hooks.state,{sheetId:5,rows:[],dirty:false});hooks.els.studentName={};hooks.els.rowIndex={};hooks.els.answers={};hooks.els.scoreInputs=[];hooks.els.ruleOutInputs=[];
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);
  assert.equal(calls.length,2);assert.equal(calls[1].payload.sheetId,5);assert.equal(calls[1].payload.rows[0].scores[0],'7');
});

test('別ID下書きの保管に失敗した場合は旧下書きと編集中の入力を保持する',()=>{
  const {hooks,store,calls,localStorage}=client();const key='gradingDraft:book:回答';
  Object.assign(hooks.state,{config:{startRow:2},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:3}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'4'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'入力'}));
  const old=JSON.stringify({'3':{spreadsheetId:'book',sheetId:5,configRevision:'r',scores:['7'],comment:'旧'}});store.set(key,old);
  const set=localStorage.setItem;localStorage.setItem=(k,v)=>{if(k.startsWith('gradingDraftRecovery:'))throw Error('quota');set(k,v)};
  hooks.flushPendingEdits(false);assert.equal(calls.length,0);assert.equal(store.get(key),old);assert.equal(hooks.els.scoreInputs[0].value,'4');assert.equal(hooks.state.dirty,true);
});

test('開始行より前は送信せず理由を示して保持し、開始行を戻せば保存できる',()=>{
  const {hooks,store,calls}=client();const key='gradingDraft:book:回答';
  Object.assign(hooks.state,{config:{startRow:4},startRow:4,currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[],dirty:false});hooks.els.statusText={style:{}};
  store.set(key,JSON.stringify({'3':{spreadsheetId:'book',sheetId:4,configRevision:'r',scores:['5']},'4':{spreadsheetId:'book',sheetId:4,configRevision:'r',scores:['8']}}));
  hooks.flushPendingEdits(false);assert.deepEqual(Array.from(calls[0].payload.rows,r=>r.rowNumber),[4]);
  calls[0].success({results:[{rowNumber:4,ok:true}]});assert.match(hooks.els.statusText.textContent,/3行.*開始行/);assert.match(hooks.els.statusText.textContent,/戻/);
  hooks.flushPendingEdits(false);assert.equal(calls.length,1);assert.ok(JSON.parse(store.get(key))['3']);
  hooks.state.startRow=2;hooks.state.config.startRow=2;hooks.flushPendingEdits(false);assert.equal(calls.length,2);assert.equal(calls[1].payload.rows[0].rowNumber,3);
});

test('サーバの行別失敗理由と行番号を表示し、下書きは残す',()=>{
  const {hooks,store,calls}=client();const key='gradingDraft:book:回答';
  Object.assign(hooks.state,{config:{startRow:2},startRow:2,currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[],dirty:false});hooks.els.statusText={style:{}};
  store.set(key,JSON.stringify({'4':{spreadsheetId:'book',sheetId:4,configRevision:'r',scores:['5']}}));hooks.flushPendingEdits(false);
  calls[0].success({results:[{rowNumber:4,ok:false,error:'書込拒否'}]});assert.match(hooks.els.statusText.textContent,/4行.*書込拒否/);assert.ok(JSON.parse(store.get(key))['4']);
});
test('未送信のまま同名シートを切り替えて旧IDの下書きを復元しても両方の編集を保持する',()=>{
  const {hooks,store,calls,testWindow}=client(),key='gradingDraft:book:回答';
  Object.assign(hooks.state,{config:{startRow:2},startRow:2,currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:3}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'4'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'シート4'}));
  store.set(key,JSON.stringify({'3':{spreadsheetId:'book',sheetId:5,configRevision:'r',scores:['7'],comment:'シート5'}}));
  hooks.flushPendingEdits(false);assert.equal(calls.length,1);
  // 通信失敗時も現在シートの未送信編集と他シートの保管分を保持する。
  calls[0].failure(new Error('通信失敗'));
  Object.assign(hooks.state,{sheetId:5,rows:[],dirty:false});hooks.els.studentName={};hooks.els.rowIndex={};hooks.els.answers={};hooks.els.scoreInputs=[];hooks.els.ruleOutInputs=[];
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();
  assert.equal(JSON.parse(store.get(key))['3'].sheetId,5);
  assert.ok([...store.values()].some(v=>v.includes('シート4') && v.includes('"sheetId":4')));
  hooks.flushPendingEdits(false);assert.equal(calls[1].payload.sheetId,5);calls[1].success({results:[{rowNumber:3,ok:true}]});
  hooks.state.sheetId=4;hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);assert.equal(calls[2].payload.sheetId,4);assert.equal(calls[2].payload.rows[0].scores[0],'4');
});
test('新しい下書きの書込だけが一度失敗しても旧IDは一度だけ保管され、再試行できる',()=>{
  const {hooks,store,calls,localStorage}=client(),key='gradingDraft:book:回答';
  Object.assign(hooks.state,{config:{startRow:2},startRow:2,currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:3}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'4'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'現在'}));
  const old=JSON.stringify({'3':{spreadsheetId:'book',sheetId:5,configRevision:'r',scores:['7'],comment:'旧'}});store.set(key,old);
  const set=localStorage.setItem;let fail=true;localStorage.setItem=(k,v)=>{if(k===key && fail){fail=false;throw Error('quota');}set(k,v)};
  hooks.flushPendingEdits(false);assert.equal(calls.length,0);assert.equal(store.get(key),old);assert.equal(hooks.els.scoreInputs[0].value,'4');
  hooks.flushPendingEdits(false);assert.equal(calls.length,1);assert.equal(calls[0].payload.sheetId,4);
  assert.equal([...store.keys()].filter(k=>k.startsWith('gradingDraftRecovery:')).length,1);
});
test('別IDと競合中に復元する場合も新規の不正得点は保管・送信せず入力を保持する',()=>{
  const {hooks,store,calls,testWindow}=client(), key='gradingDraft:book:回答';
  Object.assign(hooks.state,{config:{startRow:2},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:3,scores:['1'],_sheetScores:['1']}],currentIndex:0,dirty:true});
  hooks.els.statusText={style:{}};hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'不正'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'入力'}));
  const foreign=JSON.stringify({'3':{spreadsheetId:'book',sheetId:5,configRevision:'r',scores:['7'],comment:'別ID'}});store.set(key,foreign);
  store.set('gradingDraftRecovery:old',JSON.stringify({spreadsheetId:'book',sheetId:4,sheetName:'回答',rowNumber:3,draft:{spreadsheetId:'book',sheetId:4,configRevision:'old',scores:['1']}}));
  testWindow.confirm=()=>true;hooks.restoreLegacyDrafts_();hooks.flushPendingEdits(false);
  assert.equal(calls.length,0);assert.equal(store.get(key),foreign);assert.equal(hooks.els.scoreInputs[0].value,'不正');assert.match(hooks.els.statusText.textContent,/数値/);
});
test('範囲外の下書きだけが残っていても現在の編集中の行は自動保存の対象になる',()=>{
  const {hooks,store,timers}=client();
  Object.assign(hooks.state,{config:{startRow:4},startRow:4,currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:4}],currentIndex:0,dirty:true});
  store.set('gradingDraft:book:回答',JSON.stringify({'3':{spreadsheetId:'book',sheetId:4,configRevision:'r',scores:['1']}}));
  hooks.resetAutoFlushTimer();assert.equal(timers.length,1);assert.equal(timers[0].ms,60000);
});
test('別IDの復元元が残るときは保管前に整理し、元の曖昧な下書きを他IDへ再復元させない',()=>{
  const {hooks,store,calls}=client(),source='gradingDraft:unknown:回答',key='gradingDraft:book:回答';
  Object.assign(hooks.state,{config:{startRow:2},currentSheet:'回答',spreadsheetId:'book',sheetId:4,configRevision:'r',rows:[{rowNumber:3}],currentIndex:0,dirty:true});
  hooks.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'4'}));hooks.els.ruleOutInputs=Array.from({length:3},()=>({value:'現在'}));
  const old={scores:['7'],comment:'旧'};store.set(source,JSON.stringify({'3':old}));
  store.set(key,JSON.stringify({'3':{spreadsheetId:'book',sheetId:5,configRevision:'r',scores:['7'],comment:'旧',_recoverySource:{key:source,row:'3',value:old,archive:false}}}));
  hooks.flushPendingEdits(false);assert.equal(calls.length,1);assert.equal(store.has(source),false);
  assert.ok([...store.values()].some(v=>v.includes('"sheetId":5')));
});
