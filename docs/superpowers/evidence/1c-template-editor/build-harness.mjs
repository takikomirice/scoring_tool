import fs from 'node:fs';
import {createPageTemplate} from '../../../../tests/helpers/scoring-environment.mjs';
const [repo, out] = process.argv.slice(2);
const pack = JSON.parse(fs.readFileSync(repo + '/tests/helpers/turret-v2.json', 'utf8'));
let row = 2;
const response = {revision: 'rev-1', url: 'about:blank', templates: pack.templates.map(t => ({...t, rules: t.rules.map(r => ({...r, sheetRow: row++}))}))};
const stub = `<script>
// 固定応答のgoogle.script.run。保存・検査・試算の要求は window.__calls に記録する。
window.__calls=[];var __fixture=${JSON.stringify(response)};
function __match(c,v){c=String(c).trim().replace(/^=</,'<=').replace(/^=>/,'>=');if(!c)return true;if(v===''||v==null)return false;var m=c.match(/^(>=|<=|>|<|=)?\s*(.+)$/),op=m[1]||'=',x=Number(m[2]),n=Number(v);return op==='>='?n>=x:op==='<='?n<=x:op==='>'?n>x:op==='<'?n<x:n===x;}
var __handlers={
 scoringGetTemplateTable:function(){return JSON.parse(JSON.stringify(__fixture));},
 scoringSaveTemplateTable:function(p){__fixture={revision:'rev-'+(window.__calls.length+1),url:__fixture.url,templates:JSON.parse(JSON.stringify(p.templates))};return JSON.parse(JSON.stringify(__fixture));},
 scoringValidateTemplateTable:function(p){return {ok:true,complete:true,issues:[]};},
 scoringPreviewTemplate:function(p){var out=['','',''],done=[false,false,false],sum=0;p.scores.forEach(function(v){if(v!=='')sum+=Number(v);});p.template.rules.forEach(function(r){if(!r.enabled||!r.conditions.every(function(c,i){return __match(c,p.scores[i]);}))return;r.outputs.forEach(function(o,i){if(!done[i]&&o!==''){done[i]=true;out[i]=o.replace(/\{枠(\d)\}/g,function(_,k){return p.scores[k-1];}).replace(/\{合計\}/g,sum);}});});return {outputs:out};}
};
window.google={script:{get run(){var s,f,proxy;var chain={withSuccessHandler:function(x){s=x;return proxy;},withFailureHandler:function(x){f=x;return proxy;}};
 return proxy=new Proxy(chain,{get:function(o,k){return k in o?o[k]:function(p){window.__calls.push({method:k,payload:p});setTimeout(function(){try{s(__handlers[k](p));}catch(e){f(e);}},150);};}});}}};
</script>`;
const legacyFile = repo + '/Templates.html';
const file = fs.existsSync(legacyFile) ? legacyFile : repo + '/Index.html';
const page = createPageTemplate(fs.readFileSync(file, 'utf8'));
page.editor = true;
const source = page.evaluate().setTitle('採点テンプレ').getContent();
fs.writeFileSync(out + '/index.html', source.replace('<script>', stub + '\n<script>'));
