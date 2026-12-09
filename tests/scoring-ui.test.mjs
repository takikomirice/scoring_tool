import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
function hooks() {
  const script=readFileSync(new URL('../Index.html',import.meta.url),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  const window={__SCORING_TOOL_ENABLE_TEST_HOOKS__:true};
  runInNewContext(script,{window,document:{readyState:'loading',addEventListener(){}},console,setTimeout,clearTimeout});
  return window.__scoringToolTestHooks;
}
test('13列の条件で0点を判定し、出力1と3を別々の行から選ぶ',()=>{
  const h=hooks();
  const any={op:'any'}, conditions=[{op:'=',value:0},any,any,any,any];
  const policy=Array.from({length:5},()=>({mode:'any'}));
  const rules=[{target:'出力1',whenExpr:'score1==0',message:'点 {枠1}',enabled:1,_tableConditions:conditions,_scorePolicy:policy,_rowNumber:2},
    {target:'出力3',whenExpr:'score1==0',message:'合計 {合計}',enabled:1,_tableConditions:conditions,_scorePolicy:policy,_rowNumber:3}];
  const vars=h.buildEvalVars(h.buildRuleVars_(['0','','','','']));
  const result=h.evaluateRulesLocallyMulti_(rules,['target','whenExpr','message','enabled'],vars,[{target:'出力1'},{target:'出力2'},{target:'出力3'}]);
  assert.deepEqual(Array.from(result.outputs),['点 0','','合計 0']);
  assert.equal(result.matchedRowsByTarget['出力3'],3);
});
