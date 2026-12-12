import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {samplePack} from './helpers/scoring-contract.mjs';
import {templateEnvironment} from './helpers/template-environment.mjs';
function hooks() {
  const script=readFileSync(new URL('../Index.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  const window={__SCORING_TOOL_ENABLE_TEST_HOOKS__:true};
  runInNewContext(script,{window,document:{readyState:'loading',addEventListener(){},getElementById(){return null}},console,setTimeout,clearTimeout});
  return window.__scoringToolTestHooks;
}
test('13列の条件で0点を判定し、出力1と3を別々の行から選ぶ',()=>{
  const h=hooks();
  const any={op:'any'}, conditions=[{op:'=',value:0},any,any,any,any];
  const policy=Array.from({length:5},()=>({mode:'any'}));
  const rules=[{target:'出力1',whenExpr:'score1==0',message:'点 {枠1}',enabled:1,_tableConditions:conditions,_scorePolicy:policy,_rowNumber:2},
    {target:'出力3',whenExpr:'score1==0',message:'合計 {合計}',enabled:1,_tableConditions:conditions,_scorePolicy:policy,_rowNumber:3}];
  const vars=h.buildRuleVars_(['0','','','','']);
  const result=h.evaluateRulesLocallyMulti_(rules,['target','whenExpr','message','enabled'],vars,[{target:'出力1'},{target:'出力2'},{target:'出力3'}]);
  assert.deepEqual(Array.from(result.outputs),['点 0','','合計 0']);
  assert.equal(result.matchedRowsByTarget['出力3'],3);
});
test('採点画面の講評とGASの試算が同梱のv2パックで一致する',()=>{
  const {c} = templateEnvironment();
  const pack = samplePack();
  const template = pack.templates[0];
  c.scoringImportTemplatePack(pack);
  const result = c.scoringGetRules({templateId:template.name});
  const h = hooks();
  h.state.currentRulesResult = result;
  const slots = [1,2,3].map(i=>({target:'出力'+i}));
  for (const scores of [[2,2,2],[1,2,2],['','','']]) {
    const actual = h.evaluateRulesLocallyMulti_(result.rules,result.headers,h.buildRuleVars_(scores),slots);
    assert.deepEqual(Array.from(actual.outputs),Array.from(c.scoringPreviewTemplate({template,scores}).outputs));
  }
});
test('編集画面から戻ったら選択中のテンプレ一覧を再取得する',()=>{
  const script=readFileSync(new URL('../Index.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  let lists=0;
  const runner={withSuccessHandler(){return this},withFailureHandler(){return this},scoringGetRuleTemplates(){lists++}};
  const window={__SCORING_TOOL_ENABLE_TEST_HOOKS__:true};
  runInNewContext(script,{window,google:{script:{run:runner}},document:{readyState:'loading',addEventListener(){},getElementById(){return null}},console,setTimeout,clearTimeout});
  const h=window.__scoringToolTestHooks;
  h.state.config={ruleTemplateId:'A'};
  h.state.templateEditorOpened=true;
  h.els.ruleTemplateSelect={innerHTML:''};
  h.onTemplateEditorFocus_();
  assert.equal(lists,1);
});

test('画面タイトルはこのブラウザの設定で保持できる',()=>{
  const script=readFileSync(new URL('../Index.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  const data=new Map();
  const localStorage={getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v)};
  const window={__SCORING_TOOL_ENABLE_TEST_HOOKS__:true};
  runInNewContext(script,{window,localStorage,document:{readyState:'loading',addEventListener(){},getElementById(){return null}},console,setTimeout,clearTimeout});
  const h=window.__scoringToolTestHooks;
  h.setScreenTitle_('理科');
  assert.equal(h.loadUiPrefs_().screenTitle,'理科');
});

test('ルール遅延中に講評を手修正すると遅い応答で上書きされない',()=>{
  const script=readFileSync(new URL('../Index.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  let success;
  const runner={withSuccessHandler(f){success=f;return this},withFailureHandler(){return this},scoringGetRules(){}};
  const window={__SCORING_TOOL_ENABLE_TEST_HOOKS__:true};
  const localStorage={getItem(){return null},setItem(){}};
  runInNewContext(script,{window,localStorage,google:{script:{run:runner}},document:{readyState:'loading',addEventListener(){},getElementById(){return null}},console,setTimeout:()=>1,clearTimeout(){}});
  const h=window.__scoringToolTestHooks;
  Object.assign(h.state,{config:{ruleTemplateId:'A'},currentSheet:'回答',rows:[{rowNumber:2}],currentIndex:0});
  h.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'0'}));
  h.els.ruleOutInputs=Array.from({length:3},()=>({value:'元の講評',style:{}}));
  h.loadCurrentTemplateRules('A'); h.handleScoresChanged(); h.finishPendingFeedback_();
  h.els.ruleOutInputs[0].value='手で修正'; h.cancelPendingFeedback_();
  success({ok:true,tableFormat:true,headers:['target','whenExpr','message','enabled'],rules:[],scorePolicy:[]});
  assert.equal(h.els.ruleOutInputs[0].value,'手で修正');
});

test('編集画面のルール取得が遅れても、別シートへ移った後の講評には反映しない',()=>{
  const script=readFileSync(new URL('../Index.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  let success;
  const runner={withSuccessHandler(f){success=f;return this},withFailureHandler(){return this},scoringGetRules(){}};
  const window={__SCORING_TOOL_ENABLE_TEST_HOOKS__:true};
  const localStorage={getItem(){return null},setItem(){}};
  runInNewContext(script,{window,localStorage,google:{script:{run:runner}},document:{readyState:'loading',addEventListener(){},getElementById(){return null}},console,setTimeout:()=>1,clearTimeout(){}});
  const h=window.__scoringToolTestHooks;
  Object.assign(h.state,{config:{ruleTemplateId:'A'},currentSheet:'回答A',rows:[{rowNumber:2}],currentIndex:0});
  h.els.scoreInputs=Array.from({length:5},()=>({value:'0'}));
  h.els.ruleOutInputs=Array.from({length:3},()=>({value:'元の講評',style:{}}));
  h.loadCurrentTemplateRules('A'); h.handleScoresChanged(); h.finishPendingFeedback_();
  h.state.currentSheet='回答B'; h.els.ruleOutInputs[0].value='別シートの講評';
  success({ok:true,tableFormat:true,headers:['target','whenExpr','message','enabled'],rules:[],scorePolicy:[]});
  assert.equal(h.els.ruleOutInputs[0].value,'別シートの講評');
});
test('点数入力後にルールが到着したらその点数で講評を生成する',()=>{
  const script=readFileSync(new URL('../Index.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  let success;
  const runner={withSuccessHandler(f){success=f;return this},withFailureHandler(){return this},scoringGetRules(){}};
  const window={__SCORING_TOOL_ENABLE_TEST_HOOKS__:true};
  runInNewContext(script,{window,localStorage:{getItem(){return null},setItem(){}},google:{script:{run:runner}},document:{readyState:'loading',addEventListener(){},getElementById(){return null}},console,setTimeout:()=>1,clearTimeout(){}});
  const h=window.__scoringToolTestHooks;
  Object.assign(h.state,{config:{ruleTemplateId:'A',ruleOutputSlots:[{col:'D',enabled:true},{enabled:false},{enabled:false}]},currentSheet:'回答',rows:[{rowNumber:2}],currentIndex:0});
  h.els.scoreInputs=Array.from({length:5},(_,i)=>({value:i?'':'0'}));
  h.els.ruleOutInputs=Array.from({length:3},()=>({value:'以前の講評',style:{}}));
  h.loadCurrentTemplateRules('A'); h.handleScoresChanged(); h.finishPendingFeedback_();
  const any={op:'any'}, policy=Array.from({length:5},()=>({mode:'any'}));
  success({ok:true,tableFormat:true,headers:['target','whenExpr','message','enabled'],scorePolicy:policy,rules:[{target:'出力1',whenExpr:'score1==0',message:'点 {枠1}',enabled:1,_tableConditions:[{op:'=',value:0},any,any,any,any],_scorePolicy:policy}]});
  assert.equal(h.els.ruleOutInputs[0].value,'点 0');
});
