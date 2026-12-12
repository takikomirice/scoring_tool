import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import vm from 'node:vm';
import { createPageTemplate } from '../../../../tests/helpers/scoring-environment.mjs';
import { templateEnvironment } from '../../../../tests/helpers/template-environment.mjs';

export const templateName = '結合検証';
export const pack = {
  meta: { type: 'turret-grading-template-pack', version: 2 },
  templates: [{
    name: templateName,
    scorePolicy: Array.from({length: 5}, () => ({mode: 'any'})),
    rules: [{conditions: ['>=0', '', '', '', ''], outputs: ['講評生成', '', '改善生成'],
      outputVisible: [true, true, true], enabled: true}]
  }]
};

// Only GAS services cross into the fresh VM. Product globals always come from the measured commit.
export async function serve(revision, {connected = true, seedTemplates = false} = {}) {
  const sha = execFileSync('git', ['rev-parse', '--verify', revision + '^{commit}'], {encoding:'utf8'}).trim();
  const files = execFileSync('git', ['ls-tree','--name-only',sha], {encoding:'utf8'}).split(/\r?\n/);
  const source = name => execFileSync('git', ['show', sha + ':' + name], {encoding:'utf8', maxBuffer: 4 << 20});
  const pages = new Map(files.filter(file => file.endsWith('.html')).map(file => [file.slice(0,-5), source(file)]));
  const env = templateEnvironment();
  const {PropertiesService, SpreadsheetApp, Utilities, Logger, LockService} = env.c;
  const getLock = LockService.getScriptLock;
  LockService.getScriptLock = () => {
    const lock = getLock();
    lock.waitLock = () => { if (!lock.tryLock()) throw Error('fixture lock busy'); };
    return lock;
  };
  let url;
  const c = vm.createContext({console, PropertiesService, SpreadsheetApp, Utilities, Logger, LockService,
    ScriptApp: {getService: () => ({getUrl: () => url})},
    HtmlService: {
      createHtmlOutputFromFile: name => ({setTitle: () => ({getContent: () => pages.get(name)})}),
      createTemplateFromFile: name => createPageTemplate(pages.get(name))
    }
  });
  for (const name of ['Code.gs','ScoringSave.gs','Templates.gs'].filter(name => files.includes(name))) {
    vm.runInContext(source(name), c, {filename: name});
  }
  // Same legacy sheets in both versions. The integrated version must preserve these exact cells.
  env.settings.insertSheet('_templates', [['templateId','name','enabled'], [templateName,templateName,1]]);
  env.settings.insertSheet('_rules', [['templateId','target','priority','whenExpr','message','enabled','visible'],
    [templateName,'出力1',1,'score1 >= 0','講評生成',1,1],
    [templateName,'出力3',2,'score1 >= 0','改善生成',1,1]]);
  env.settings.insertSheet('保護用', [['変更禁止', '=1+1']]);
  if (!connected) env.props.delete('TARGET_SPREADSHEET_ID');
  if (seedTemplates && c.scoringImportTemplatePack) c.scoringImportTemplatePack(pack);
  const calls = [];
  const server = createServer(async (req,res) => {
    const path = new URL(req.url, url);
    if (path.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
      return res.end(c.doGet({parameter: Object.fromEntries(path.searchParams)}).getContent());
    }
    if (path.pathname !== '/rpc' || req.method !== 'POST') {
      res.writeHead(404);
      return res.end();
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = Buffer.concat(chunks);
    const {method,args} = JSON.parse(request);
    const start = env.io.length;
    let result, error;
    try {
      if (!/^(api|scoring)[A-Z]\w*$/.test(method) || method.endsWith('_')) throw Error('unknown RPC');
      result = c[method](...args);
      if (method === 'apiGetInitData') env.lastInit = result;
    } catch (e) { error = e.message; }
    const body = JSON.stringify(error ? {error} : {result});
    calls.push({method, requestBytes:request.length, responseBytes:Buffer.byteLength(body),
      io:env.io.slice(start), error});
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(body);
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  url = 'http://127.0.0.1:' + server.address().port + '/';
  return {...env, sha, url, calls, get lastInit() {return env.lastInit;}, close: () => new Promise(resolve => server.close(resolve))};
}

export function installBridge() {
  window.pendingFixtureRpc = 0;
  function runner(success, failure) {
    return new Proxy({}, {get(_, method) {
      if (method === 'withSuccessHandler') return fn => runner(fn, failure);
      if (method === 'withFailureHandler') return fn => runner(success, fn);
      return async (...args) => {
        window.pendingFixtureRpc++;
        try {
          const res = await fetch('/rpc', {method:'POST', body:JSON.stringify({method,args})});
          const data = await res.json();
          if (data.error) { if (failure) failure(new Error(data.error)); else throw Error(data.error); }
          else success?.(data.result);
        } finally { window.pendingFixtureRpc--; }
      };
    }});
  }
  window.google = {script:{run:runner()}};
}

export function metrics(calls, bookId) {
  const operations = calls.flatMap(call => call.io);
  function count(io) {
    const cells = kind => io.filter(op => op.op === kind).reduce((n,op) => n + op.height * op.width, 0);
    return {reads:io.filter(op => op.op === 'read').length, readCells:cells('read'),
      writes:io.filter(op => op.op === 'write').length, writtenCells:cells('write')};
  }
  return {
    rpc: calls.map(call => call.method),
    requestBytes: calls.reduce((n,call) => n + call.requestBytes, 0),
    responseBytes: calls.reduce((n,call) => n + call.responseBytes, 0),
    ...count(operations.filter(op => op.id === bookId)),
    otherBooks: count(operations.filter(op => op.id !== bookId))
  };
}
