// 試算(scoringPreviewTemplate)と採点画面の評価(evaluateRulesLocallyMulti_)の差分検証。固定シードの乱数テンプレを使う。
// 実行: node --test docs/superpowers/evidence/3-audit/parity-fuzz.mjs
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const rootUrl = new URL('../../../../', import.meta.url);
const { templateEnvironment } = await import(new URL('tests/helpers/template-environment.mjs', rootUrl));

function hooks() {
  const script = readFileSync(new URL('Index.html', rootUrl), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  const window = { __SCORING_TOOL_ENABLE_TEST_HOOKS__: true };
  runInNewContext(script, { window, document: { readyState: 'loading', addEventListener() {}, getElementById() { return null; } }, console, setTimeout, clearTimeout });
  return window.__scoringToolTestHooks;
}

let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = a => a[Math.floor(rnd() * a.length)];
const conds = ['', '', '', '0', '1', '2', '>0', '>=1', '<2', '<=1', '=<1', '=>2', '1.5', '-1', '>=0.5', '=3', '.5'];
const outs = ['', '', '講評A', '0', '{枠1}点', '合計{合計}', '{枠2}/{枠3}', ' 空白あり ', '=式ではない'];
const scoreValues = ['', '0', '1', '2', '3', '1.5', '0.5', '-1', '05', '1e0', ' 2 ', '-0', '2.0'];

test('乱数テンプレ400件で試算と採点画面の出力が一致する', () => {
  const h = hooks();
  let compared = 0, previewErrors = 0, clientErrors = 0;
  for (let n = 0; n < 400; n++) {
    const { c } = templateEnvironment();
    const finite = rnd() < 0.3;
    const scorePolicy = Array.from({ length: 5 }, () => finite && rnd() < 0.6 ? { mode: 'list', values: [0, 1, 2, 3] } : { mode: 'any' });
    const rules = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => ({
      conditions: Array.from({ length: 5 }, () => pick(conds)),
      outputs: Array.from({ length: 3 }, () => pick(outs)),
      outputVisible: Array.from({ length: 3 }, () => rnd() < 0.8),
      enabled: rnd() < 0.85
    }));
    const template = { name: 'T' + n, scorePolicy, rules };
    try { c.scoringImportTemplatePack({ meta: { type: 'turret-grading-template-pack', version: 2 }, templates: [template] }); }
    catch (e) { continue; } // 不正な条件の組合せは取込で拒否される
    const got = c.scoringGetRules({ templateId: template.name });
    const saved = c.scoringGetTemplateTable().templates[0];
    h.state.currentRulesResult = got;
    const slots = [1, 2, 3].map(i => ({ target: '出力' + i }));
    for (let k = 0; k < 6; k++) {
      const scores = Array.from({ length: 5 }, () => pick(scoreValues));
      let preview, previewError;
      try { preview = Array.from(c.scoringPreviewTemplate({ template: saved, scores }).outputs); }
      catch (e) { previewError = e.message; previewErrors++; }
      const local = h.evaluateRulesLocallyMulti_(got.rules, got.headers, h.buildRuleVars_(scores), slots);
      if (local.error) clientErrors++;
      if (previewError || local.error) {
        assert.equal(!!previewError, !!local.error, JSON.stringify({ template, scores, previewError, localError: local.error }));
        continue;
      }
      assert.deepEqual(Array.from(local.outputs), preview, JSON.stringify({ template, scores }));
      compared++;
    }
  }
  console.log({ compared, previewErrors, clientErrors });
  assert.ok(compared > 500);
});
