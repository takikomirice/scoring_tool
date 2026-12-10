import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInContext } from 'node:vm';
import { samplePack } from './helpers/scoring-contract.mjs';
import { templateEnvironment as scoringEnvironment } from './helpers/template-environment.mjs';
const plain = (value) => JSON.parse(JSON.stringify(value));
const template = (rules = []) => ({
  name: '化学',
  scorePolicy: [[1, 2, 3], [1, 2, 3], [0], [0], [0]].map((values) => ({ mode: 'list', values })),
  rules
});
const rule = (a, b, outputs) => ({
  conditions: [a, b, '', '', ''],
  outputs,
  enabled: true,
  outputVisible: [true, true, true]
});

test('the unchanged turret v2 sample round-trips between two configuration books', () => {
  const { c, ss, other, target, props, io } = scoringEnvironment();
  const pack = samplePack();
  const fixtureFile = new URL('./helpers/turret-v2.json', import.meta.url);
  const sampleFile = new URL('../samples/template-pack-bio-basic.json', import.meta.url);
  assert.deepEqual(readFileSync(sampleFile), readFileSync(fixtureFile));
  const name = pack.templates[0].name;
  ss.insertSheet('_rules', [['old rule']]);
  ss.insertSheet('_templates', [['old template']]);
  assert.deepEqual(plain(c.scoringImportTemplatePack(pack)), { ok: true, imported: { templates: 1, rules: 2 } });
  const exported = plain(c.scoringExportTemplatePack());
  const firstRules = plain(c.scoringGetRules({ templateId: name }));
  assert.deepEqual(exported.meta, { type: 'turret-grading-template-pack', version: 2 });
  assert.deepEqual(
    exported.templates[0].rules.map(({ sheetRow, ...r }) => r),
    pack.templates[0].rules
  );
  assert.deepEqual(exported.templates[0].scorePolicy, pack.templates[0].scorePolicy);
  assert.deepEqual(plain(c.scoringGetRuleTemplates().templates), [{ templateId: name, name, enabled: 1 }]);
  const examples = [
    [[2, 2, 2], 'よくできています。'],
    [[1, 2, 2], '用語と根拠を確認して、説明を具体的にしましょう。']
  ];
  for (const [scores, expected] of examples) {
    assert.deepEqual(plain(c.scoringPreviewTemplate({ template: exported.templates[0], scores }).outputs), [
      expected,
      '',
      ''
    ]);
  }
  // In a standalone web execution the configuration spreadsheet comes from Script Properties.
  c.SpreadsheetApp.getActiveSpreadsheet = () => null;
  props.set('CONFIG_SPREADSHEET_ID', other.getId());
  assert.deepEqual(plain(c.scoringGetTemplateTable().templates), []);
  c.scoringImportTemplatePack(exported);
  const copy = plain(c.scoringExportTemplatePack());
  assert.deepEqual(copy, exported);
  assert.deepEqual(plain(c.scoringGetRules({ templateId: name })), firstRules);
  for (const [scores, expected] of examples) {
    assert.equal(c.scoringPreviewTemplate({ template: copy.templates[0], scores }).outputs[0], expected);
  }
  assert.deepEqual(ss.getSheetByName('_rules').rows, [['old rule']]);
  assert.deepEqual(ss.getSheetByName('_templates').rows, [['old template']]);
  assert.equal(target.getSheetByName('採点テンプレ'), null);
  assert.ok(!io.some((op) => op.op === 'write' && op.id === target.getId()));
});

test('rule selection parses enabled conditions once without enumerating score combinations', () => {
  const { c, ss } = scoringEnvironment();
  const t = template([rule('1', '>=2', ['先', '', '']), rule('', '', ['予備', '補足', ''])]);
  c.scoringSaveTemplateTable({ revision: c.scoringGetTemplateTable().revision, templates: [t] });
  let comparisons = 0, parsed = 0;
  const contains = c.scoringDomainContains_, parse = c.scoringParseCondition_;
  c.scoringDomainContains_ = (...args) => { comparisons++; return contains(...args); };
  c.scoringParseCondition_ = (...args) => { parsed++; return parse(...args); };
  const result = c.scoringGetRules({templateId: t.name});
  assert.equal(result.rules.length, 3);
  assert.equal(comparisons, 0);
  assert.equal(parsed, 10);
  const analysis = c.scoringValidateTemplateTable({templates: [t]});
  assert.equal(analysis.complete, true);
  assert.ok(analysis.issues.some(issue => issue.code === 'overlap'));
  assert.ok(comparisons > 0);
  ss.getSheetByName('採点テンプレ').rows[2][5] = 'broken';
  assert.throws(() => c.scoringGetRules({templateId: t.name}), /化学.*ルール2.*枠5.*条件/);
});

test('template operations wait for a brief lock, then allow a manual retry after a timeout', () => {
  const { c, io, props } = scoringEnvironment();
  const delays = [];
  let busyFor = 100, releases = 0;
  c.LockService.getScriptLock = () => ({
    tryLock(ms) { delays.push(ms); return ms >= busyFor; },
    releaseLock() { releases++; }
  });
  const pack = samplePack();
  assert.deepEqual(plain(c.scoringGetRuleTemplates().templates), []);
  assert.equal(delays.length, 1);
  assert.ok(delays[0] >= 100 && delays[0] <= 5000);
  busyFor = Infinity;
  const before = Object.fromEntries(props);
  assert.throws(() => c.scoringImportTemplatePack(pack), /別の処理.*もう一度/);
  assert.deepEqual(Object.fromEntries(props), before);
  assert.ok(!io.some(op => op.op === 'write'));
  assert.equal(releases, 1);
  busyFor = 0;
  assert.equal(c.scoringImportTemplatePack(pack).ok, true);
  assert.equal(releases, 2);
});

test('F9 links to the configuration sheet even when the header or recovery state blocks grading', () => {
  const { c, ss, props, io, target } = scoringEnvironment();
  target.insertSheet('採点テンプレ');
  const sheet = ss.insertSheet('採点テンプレ', [['壊れたヘッダ']]);
  const marker = c.scoringTemplateRecoveryKey_(ss);
  for (const interrupted of [false, true]) {
    if (interrupted) props.set(marker, '保存が中断');
    const before = Object.fromEntries(props);
    io.length = 0;
    assert.equal(c.apiGetRulesEditUrl(), ss.getUrl() + '#gid=' + sheet.getSheetId());
    assert.deepEqual(io, []);
    assert.deepEqual(Object.fromEntries(props), before);
    assert.throws(() => c.scoringGetTemplateTable(), /ヘッダ|復旧/);
  }
  ss.deleteSheet(sheet);
  assert.equal(c.apiGetRulesEditUrl(), ss.getUrl());
  assert.equal(ss.getSheetByName('採点テンプレ'), null);
  assert.ok(props.has(marker));
});

test('the documented recovery check rejects partial restores and leaves the marker for the operator', () => {
  const { c, ss, props, io } = scoringEnvironment();
  const pack = samplePack();
  c.scoringImportTemplatePack(pack);
  const sheet = ss.getSheetByName('採点テンプレ');
  const marker = c.scoringTemplateRecoveryKey_(ss);
  const key = c.scoringTemplatePolicyKey_(c.scoringTemplatePolicyPrefix_(ss), pack.templates[0].name);
  const policy = props.get(key), original = sheet.rows[1][6];
  props.set(marker, '中断');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const snippet = readme.match(/```javascript\r?\n(function checkTemplateRecovery_\(\)[\s\S]*?)\r?\n```/)[1];
  const log = [];
  c.console = { log: (...values) => log.push(values) };
  runInContext(snippet.replace('const backup = null;', () => 'const backup = ' + JSON.stringify(pack) + ';'), c);
  io.length = 0;
  sheet.rows[1][6] = '別の講評';
  assert.throws(() => c.checkTemplateRecovery_(), /一致しません/);
  sheet.rows[1][6] = original;
  props.delete(key);
  assert.throws(() => c.checkTemplateRecovery_(), /一致しません/);
  props.set(key, policy);
  assert.doesNotThrow(() => c.checkTemplateRecovery_());
  assert.deepEqual(log.filter(([message]) => message === '照合完了'), [['照合完了']]);
  assert.equal(props.get(marker), '中断');
  assert.throws(() => c.scoringGetRules({templateId: pack.templates[0].name}), /復旧/);
  assert.ok(!io.some(op => op.op === 'write'));
});

test('duplicate names, invalid conditions and non-v2 packs fail before writing', () => {
  const { c, io, props } = scoringEnvironment();
  c.scoringImportTemplatePack(samplePack());
  const stored = plain(c.scoringExportTemplatePack()),
    settings = Object.fromEntries(props);
  const pack = samplePack();
  const invalid = samplePack();
  invalid.templates[0].name = '新規';
  invalid.templates[0].rules[0].conditions[0] = '?';
  io.length = 0;
  for (const entry of [
    pack,
    invalid,
    ...[1, '2', null].map((version) => ({ ...pack, meta: { ...pack.meta, version } })),
    { ...pack, meta: { type: 'scoring-tool-template-pack', version: 2 } }
  ]) {
    assert.throws(() => c.scoringImportTemplatePack(entry), /同名|条件|バージョン2/);
  }
  assert.ok(!io.some((op) => op.op === 'write'));
  assert.deepEqual(Object.fromEntries(props), settings);
  assert.deepEqual(plain(c.scoringExportTemplatePack()), stored);
});

test('template, rule and policy size limits and the analysis work limit', () => {
  const { c } = scoringEnvironment();
  const make = (i, count) => ({ name: String(i), rules: Array(count).fill(rule('1', '', ['A', '', ''])) });
  for (const [templates, error] of [
    [Array.from({ length: 101 }, (_, i) => make(i, 0)), /100/],
    [[make(0, 501)], /500/],
    [Array.from({ length: 5 }, (_, i) => make(i, 401)), /2000/],
    [
      [
        {
          ...make(0, 1),
          scorePolicy: [
            { mode: 'list', values: Array.from({ length: 21 }, (_, i) => i) },
            ...Array(4).fill({ mode: 'any' })
          ]
        }
      ],
      /20/
    ]
  ])
    assert.throws(() => c.scoringValidateTemplateTable({ templates }), error);
  const heavy = make(0, 201);
  heavy.scorePolicy = [10, 10, 10, 5, 5].map((n) => ({
    mode: 'list',
    values: Array.from({ length: n }, (_, i) => i)
  }));
  const result = c.scoringValidateTemplateTable({ templates: [heavy] });
  assert.equal(result.complete, false);
  assert.ok(result.issues.some((issue) => issue.code === 'analysis-limit'));
});

test('all five slots, total, numeric zero and hidden outputs are generated', () => {
  const { c } = scoringEnvironment(),
    t = {
      name: '差込',
      rules: [
        { ...rule('0', '<0', [0, '', '{枠1}/{枠2}/{枠3}/{枠4}/{枠5}/{合計}']), outputVisible: [true, true, false] }
      ]
    };
  assert.deepEqual(plain(c.scoringPreviewTemplate({ template: t, scores: [0, -0.5, '', 2, 3] }).outputs), [
    '0',
    '',
    '0/-0.5//2/3/4.5'
  ]);
});

test('comparison cells preserve blanks and zero and accept inclusive aliases', () => {
  const { c } = scoringEnvironment();
  assert.equal(c.scoringParseCondition_('').op, 'any');
  assert.equal(c.scoringConditionMatches_(c.scoringParseCondition_('<=1'), null), false);
  assert.equal(c.scoringConditionMatches_(c.scoringParseCondition_('=<1'), 0), true);
  assert.equal(c.scoringConditionMatches_(c.scoringParseCondition_('>1'), 1), false);
  assert.equal(c.scoringConditionMatches_(c.scoringParseCondition_('3'), 3), true);
  assert.throws(() => c.scoringParseCondition_('>'), /数値|条件/);
  assert.throws(() => c.scoringParseCondition_('score1+score2'), /条件/);
});

test('first match is per output; a blank output skips it and zero is emitted', () => {
  const { c } = scoringEnvironment(),
    t = template([
      rule('>=2', '', ['', '先行', '']),
      rule('3', '3', ['0', '後続', '合計{合計}／{枠1}']),
      rule('', '', ['予備', '', ''])
    ]);
  assert.deepEqual(plain(c.scoringPreviewTemplate({ template: t, scores: [3, 3, '', '', ''] }).outputs), [
    '0',
    '先行',
    '合計6／3'
  ]);
  assert.deepEqual(plain(c.scoringPreviewTemplate({ template: t, scores: ['', 3, '', '', ''] }).outputs), [
    '予備',
    '',
    ''
  ]);
});

test('validator identifies per-output overlap, unreachable rules, impossible conditions and gaps', () => {
  const { c } = scoringEnvironment(),
    t = template([
      rule('>=2', '', ['A', '', '']),
      rule('3', '', ['B', '', '']),
      rule('>3', '', ['C', '', '']),
      rule('>=2', '', ['', '別出力', ''])
    ]);
  const result = c.scoringValidateTemplateTable({ templates: [t] });
  assert.ok(result.issues.some((i) => i.code === 'overlap' && i.output === 1 && i.example[0] === 3));
  assert.ok(result.issues.some((i) => i.code === 'unreachable' && i.rule === 2));
  assert.ok(result.issues.some((i) => i.code === 'impossible' && i.rule === 3));
  assert.ok(result.issues.some((i) => i.code === 'gap' && i.output === 1));
  assert.ok(!result.issues.some((i) => i.code === 'overlap' && i.output === 2));
});

test('sheet and editor round-trip, reject stale revision, retain foreign sheets', () => {
  const e = scoringEnvironment(),
    before = e.c.scoringGetTemplateTable();
  const t = template([rule('3', '3', ['5', 'よい', ''])]);
  const saved = e.c.scoringSaveTemplateTable({ revision: before.revision, templates: [t] });
  assert.equal(saved.templates[0].name, '化学');
  const sheet = e.sheets.get('採点テンプレ');
  assert.equal(sheet.rows[0][1], '枠1');
  assert.equal(sheet.rows[1][6], '5');
  sheet.rows[1][7] = '直接編集';
  assert.equal(e.c.scoringGetTemplateTable().templates[0].rules[0].outputs[1], '直接編集');
  assert.throws(() => e.c.scoringSaveTemplateTable({ revision: saved.revision, templates: [t] }), /変更|再読込/);
  assert.equal(sheet.rows[1][7], '直接編集');
  assert.equal(e.target.getSheetByName('採点テンプレ'), null);
  assert.equal(e.isLocked(), false);
});

test('invalid sheet conditions stop grading instead of silently using partial rules', () => {
  const e = scoringEnvironment(),
    t = template([rule('3', '', ['', '', 'コメント'])]);
  e.c.scoringSaveTemplateTable({ revision: e.c.scoringGetTemplateTable().revision, templates: [t] });
  const rules = e.c.scoringGetRules({ templateId: '化学' });
  assert.equal(rules.ok, true);
  assert.equal(rules.rules[0].target, '出力3');
  e.sheets.get('採点テンプレ').rows[1][1] = 'oops';
  assert.throws(() => e.c.scoringGetRules({ templateId: '化学' }), /条件/);
});

test('validation reports incomplete analysis rather than claiming complete coverage', () => {
  const { c } = scoringEnvironment(),
    t = template([rule('', '', ['fallback', '', ''])]);
  t.scorePolicy = Array.from({ length: 5 }, () => ({
    mode: 'list',
    values: Array.from({ length: 20 }, (_, i) => i)
  }));
  const result = c.scoringValidateTemplateTable({ templates: [t] });
  assert.equal(result.complete, false);
  assert.ok(result.issues.some((i) => i.code === 'analysis-limit'));
});

test('disabled rules, separate outputs, fallback and collective shadowing are checked correctly', () => {
  const { c } = scoringEnvironment(),
    t = template([
      rule('1', '', ['one', '', '']),
      rule('>=2', '', ['two', '', '']),
      rule('', '', ['fallback', '', '']),
      rule('', '', ['', 'other', ''])
    ]);
  const result = c.scoringValidateTemplateTable({ templates: [t] });
  assert.ok(result.issues.some((i) => i.code === 'unreachable' && i.rule === 3));
  assert.ok(!result.issues.some((i) => i.code === 'gap'));
  t.rules[2].enabled = false;
  assert.ok(!c.scoringValidateTemplateTable({ templates: [t] }).issues.some((i) => i.code === 'overlap'));
});

test('saving shorter tables clears trailing rules and failures preserve old content and release locks', () => {
  const e = scoringEnvironment(),
    t = template([rule('1', '', ['a', '', '']), rule('2', '', ['b', '', ''])]);
  let result = e.c.scoringSaveTemplateTable({ revision: e.c.scoringGetTemplateTable().revision, templates: [t] });
  const sheet = e.sheets.get('採点テンプレ');
  sheet.beforeWrite = () => {
    throw Error('write failed');
  };
  assert.throws(() => e.c.scoringSaveTemplateTable({ revision: result.revision, templates: [] }), /write failed/);
  assert.equal(sheet.rows[2][6], 'b');
  assert.equal(e.isLocked(), false);
  delete sheet.beforeWrite;
  result = e.c.scoringSaveTemplateTable({
    revision: result.revision,
    templates: [template([rule('1', '', ['new', '', ''])])]
  });
  assert.equal(sheet.getLastRow(), 2);
  assert.equal(result.templates[0].rules.length, 1);
});

test('invalid output flags and malformed headers never overwrite the sheet', () => {
  const e = scoringEnvironment(),
    t = template([rule('1', '', ['a', '', '']), rule('2', '', ['b', '', ''])]);
  e.c.scoringSaveTemplateTable({ revision: e.c.scoringGetTemplateTable().revision, templates: [t] });
  const sheet = e.sheets.get('採点テンプレ');
  sheet.rows[2][11] = 'invalid';
  assert.throws(() => e.c.scoringGetTemplateTable(), /表示/);
  sheet.rows[2][11] = '';
  sheet.rows[0][1] = 'score1';
  assert.throws(() => e.c.scoringGetTemplateTable(), /ヘッダ/);
});

test('old sixteen and seventeen column sheets fail closed without being changed', () => {
  for (const width of [16, 17]) {
    const e = scoringEnvironment(),
      headers = [
        'テンプレート名',
        '枠1',
        '枠2',
        '枠3',
        '枠4',
        '枠5',
        '出力1',
        '出力2',
        '出力3',
        '使用する',
        '採点画面に表示',
        '枠1の点数',
        '枠2の点数',
        '枠3の点数',
        '枠4の点数',
        '枠5の点数'
      ];
    if (width === 17) headers.push('テンプレートを使用');
    const sheet = e.ss.insertSheet('採点テンプレ', [headers, ['旧版', ...Array(width - 1).fill('')]]);
    const rows = plain(sheet.rows),
      props = plain([...e.props]);
    for (const action of [
      () => e.c.scoringGetTemplateTable(),
      () => e.c.scoringEnsureRuleSheets(),
      () => e.c.scoringSaveTemplateTable({ revision: 'old', templates: [] })
    ])
      assert.throws(action, /バックアップ.*作り直/);
    assert.deepEqual(sheet.rows, rows);
    assert.deepEqual(plain([...e.props]), props);
  }
});

test('template flags never bypass validation, but rule use and visibility flags remain effective', () => {
  const e = scoringEnvironment(),
    t = template([rule('bad', '', ['文言', '', ''])]);
  t.enabled = false;
  assert.equal(e.c.scoringValidateTemplateTable({ templates: [t] }).ok, false);
  t.rules[0].enabled = false;
  t.rules.push(rule('3', '', ['有効', '', '']));
  t.rules[1].outputVisible = [false, true, true];
  e.c.scoringSaveTemplateTable({ revision: e.c.scoringGetTemplateTable().revision, templates: [t] });
  const rules = e.c.scoringGetRules({ templateId: t.name }).rules;
  assert.equal(rules.length, 1);
  assert.equal(rules[0].visible, 0);
});
