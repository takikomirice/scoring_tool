// 採点用デジタル型紙 GAS サーバーサイド

/** デバッグモード（true のとき _debug をレスポンスに含める） */
const DEBUG_MODE = false;
const CONFIG_BACKUP_KEY = 'CONFIG_BACKUP_LATEST';

/** 対象スプレッドシート ID（必要に応じて書き換え） */
const SPREADSHEET_ID = 'PUT_YOUR_SPREADSHEET_ID_HERE';

/** 現在の採点対象スプレッドシートIDを取得（プロパティ優先、なければ定数） */
function getTargetSpreadsheetId_() {
  var props = getScriptProps_();
  var savedId = props.getProperty('TARGET_SPREADSHEET_ID');
  if (savedId && savedId.trim()) {
    return savedId.trim();
  }
  return SPREADSHEET_ID;
}

/** 設定用スプレッドシートIDを取得（コンテナ優先、なければScriptProperties） */
function getConfigSpreadsheetId_() {
  // 第一候補（ベストエフォート）: コンテナスプシ
  try {
    var active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) {
      return active.getId();
    }
  } catch (e) {
    // Webアプリ実行ではActiveが取れないケースがあるため、フォールバックへ
  }
  // フォールバック: ScriptProperties
  var props = getScriptProps_();
  var savedId = props.getProperty('CONFIG_SPREADSHEET_ID');
  if (savedId && savedId.trim()) {
    return savedId.trim();
  }
  // Webアプリ実行時でもコンテナスプシを取得できるよう、nullを返す（エラーを投げない）
  // 呼び出し側でgetActiveSpreadsheet()を再試行できるようにする
  return null;
}

/** URLまたはIDからスプレッドシートIDを抽出 */
function extractSpreadsheetId_(urlOrId) {
  if (!urlOrId || typeof urlOrId !== 'string') {
    throw new Error('URLまたはIDが空です');
  }
  var str = urlOrId.trim();
  // URL形式: https://docs.google.com/spreadsheets/d/{ID}/edit または /d/{ID}/
  var match = str.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) {
    return match[1];
  }
  // クエリパラメータ形式: ?id={ID}
  match = str.match(/[?&]id=([a-zA-Z0-9-_]+)/);
  if (match) {
    return match[1];
  }
  // そのままIDとして扱う（32文字程度の英数字とハイフン/アンダースコア）
  if (/^[a-zA-Z0-9-_]{20,}$/.test(str)) {
    return str;
  }
  throw new Error('スプレッドシートIDを抽出できませんでした: ' + str);
}

/** 設定のデフォルト値 */
function getDefaultConfig_() {
  return {
    ruleTemplateId: '',
    sheetName: '', // 空なら先頭シート
    startRow: 2,
    // 表示ヘッダ行（採点画面上段の見出しに使用）。未指定は 1 行目。
    headerRow: 1,
    nameCol: 'B',
    nameHeader: '',
    displayCols: ['N', 'O', 'Q', '', ''],
    displayHeaders: ['', '', '', '', ''],
    charCountCols: [],
    scoreCols: ['AA', 'AB', 'AC', 'AD', 'AE'],
    scoreHeaders: ['', '', '', '', ''],
    // 旧互換用。v1.0.0候補の公開仕様では使用しない。
    mergeRules: {},
    // スコア入力ロック（列チェック）
    colChecks: [false, false, false, false, false],
    // 末行から開始
    startFromLastRow: false,
    // UI上部の項目名（スロット1〜5）。未設定なら空文字。
    // ※旧キー scoreLabels は互換性なし（assertNoDeprecatedKeys_で拒否）
    slotLabels: ['', '', '', '', ''],
    commentCol: 'AI',
    commentHeader: '',
    /**
     * ルール出力先（講評/改善点など）のスロット（最大3）
     * - target: `_rules.target` のサブグループ名
     * - col: 書き込み先列（A1形式の列記号）
     * - enabled: true のとき読み取り/書き込み/編集対象とする（UI側の「編集有効化」に連動）
     *
     * 後方互換:
     * - 旧configは commentCol のみを保持している想定
     * - UI側で commentCol → slot1 へ移行・反映する
     */
    ruleOutputSlots: [],
    flushShortcut: 'Ctrl+S',
    commentTemplate: {
      type: 'byTotal',
      highThreshold: 24,
      midThreshold: 12
    }
  };
}

/**
 * ruleOutputSlots を正規化（最大3、型ブレ対策）
 * @param {*} slots
 * @return {Array<{target:string,col:string,enabled:boolean}>}
 */
function normalizeRuleOutputSlots_(slots) {
  var out = [];
  if (!Array.isArray(slots)) {
    return out;
  }
  for (var i = 0; i < slots.length && out.length < 3; i++) {
    var s = slots[i];
    if (!s || typeof s !== 'object') s = {};
    var target = String(s.target == null ? '' : s.target).trim();
    var col = String(s.col == null ? '' : s.col).trim().toUpperCase();
    var header = String(s.header == null ? '' : s.header).trim();
    var enabled = !!s.enabled;
    // 空スロットは除外（enabledだけtrueでtarget/colが空などはUIで警告する想定だが、保存自体は許可）

    out.push({ target: target, col: col, enabled: enabled, header: header });
  }
  return out;
}

/** HTML を返す */
function doGet(e) {
  const editor = e && e.parameter && e.parameter.page === 'templates';
  return HtmlService.createHtmlOutputFromFile(editor ? 'Templates' : 'Index')
    .setTitle(editor ? '採点テンプレ' : '採点くん');
}

/** ScriptProperties 取得 */
function getScriptProps_() {
  return PropertiesService.getScriptProperties();
}

/** 列記号 "AA" → 1始まり列番号 */
function colA1ToIndex_(col) {
  col = String(col || '').toUpperCase().trim();
  if (!col) throw new Error('列記号が空です');
  var sum = 0;
  for (var i = 0; i < col.length; i++) {
    var c = col.charCodeAt(i);
    if (c < 65 || c > 90) throw new Error('不正な列記号: ' + col);
    sum = sum * 26 + (c - 64);
  }
  return sum;
}

/** 列番号 (1始まり) → 列記号 "AA" */
function indexToColA1_(index) {
  var n = Number(index);
  if (!isFinite(n) || n < 1) throw new Error('列番号が不正です: ' + index);
  var s = '';
  while (n > 0) {
    var mod = (n - 1) % 26;
    s = String.fromCharCode(65 + mod) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function normalizeStringArrayFixed_(arr, len) {
  var out = [];
  if (Array.isArray(arr)) {
    out = arr.map(function (v) { return v == null ? '' : String(v); });
  } else if (typeof arr === 'string') {
    out = [String(arr)];
  }
  if (len) {
    if (out.length > len) out = out.slice(0, len);
    while (out.length < len) out.push('');
  }
  return out;
}

function normalizeColArrayFixed_(arr, len) {
  var out = [];
  if (Array.isArray(arr)) {
    out = arr.map(function (v) { return v == null ? '' : String(v).trim().toUpperCase(); });
  } else if (typeof arr === 'string') {
    out = [String(arr).trim().toUpperCase()];
  }
  if (len) {
    if (out.length > len) out = out.slice(0, len);
    while (out.length < len) out.push('');
  }
  return out;
}

function parseHeaderLabel_(label) {
  var s = String(label == null ? '' : label).trim();
  if (!s) return null;
  var m = s.match(/^(.*)\s*\((\d+)\)$/);
  if (m) {
    var base = String(m[1] || '').trim();
    var nth = Number(m[2] || 0);
    if (!base || !isFinite(nth) || nth < 1) return null;
    return { base: base, nth: nth };
  }
  return { base: s, nth: 1 };
}

function buildHeaderMeta_(headerValues) {
  var map = {};
  var labelByIndex = {};
  var list = [];
  var counts = {};
  var values = Array.isArray(headerValues) ? headerValues : [];
  for (var i = 0; i < values.length; i++) {
    var base = String(values[i] == null ? '' : values[i]).trim();
    if (!base) continue;
    counts[base] = (counts[base] || 0) + 1;
    var nth = counts[base];
    var label = base + (nth > 1 ? ' (' + nth + ')' : '');
    var colIndex = i + 1;
    if (!map[base]) map[base] = [];
    map[base].push(colIndex);
    labelByIndex[colIndex] = label;
    list.push({ col: indexToColA1_(colIndex), header: base, label: label });
  }
  return { map: map, labelByIndex: labelByIndex, list: list };
}

function resolveColIndexByHeaderLabel_(label, headerMap) {
  if (!label || !headerMap) return null;
  var parsed = parseHeaderLabel_(label);
  if (!parsed) return null;
  var list = headerMap[parsed.base];
  if (!list || !list.length) return null;
  var idx = parsed.nth || 1;
  if (idx < 1 || idx > list.length) return null;
  return list[idx - 1];
}

function applyHeaderResolutionToConfig_(cfg, headerMeta) {
  if (!cfg || !headerMeta) return;
  var headerMap = headerMeta.map || {};
  var labelByIndex = headerMeta.labelByIndex || {};

  cfg.displayCols = normalizeColArrayFixed_(cfg.displayCols, 5);
  cfg.displayHeaders = normalizeStringArrayFixed_(cfg.displayHeaders, 5);
  cfg.scoreCols = normalizeColArrayFixed_(cfg.scoreCols, 5);
  cfg.scoreHeaders = normalizeStringArrayFixed_(cfg.scoreHeaders, 5);

  cfg.nameHeader = String(cfg.nameHeader || '').trim();
  cfg.commentHeader = String(cfg.commentHeader || '').trim();

  function resolveCol_(label) {
    var idx = resolveColIndexByHeaderLabel_(label, headerMap);
    return idx ? indexToColA1_(idx) : '';
  }

  if (cfg.nameHeader) {
    var nc = resolveCol_(cfg.nameHeader);
    if (nc) cfg.nameCol = nc;
  }
  for (var i = 0; i < cfg.displayHeaders.length; i++) {
    var dc = cfg.displayHeaders[i] ? resolveCol_(cfg.displayHeaders[i]) : '';
    if (dc) cfg.displayCols[i] = dc;
  }
  for (var s = 0; s < cfg.scoreHeaders.length; s++) {
    var sc = cfg.scoreHeaders[s] ? resolveCol_(cfg.scoreHeaders[s]) : '';
    if (sc) cfg.scoreCols[s] = sc;
  }
  if (cfg.commentHeader) {
    var cc = resolveCol_(cfg.commentHeader);
    if (cc) cfg.commentCol = cc;
  }

  if (Array.isArray(cfg.ruleOutputSlots)) {
    for (var r = 0; r < cfg.ruleOutputSlots.length; r++) {
      var slot = cfg.ruleOutputSlots[r];
      if (!slot || typeof slot !== 'object') continue;
      var header = String(slot.header || '').trim();
      if (!header) continue;
      var rc = resolveCol_(header);
      if (rc) slot.col = rc;
    }
  }

  function fillHeaderByCol_(col, current) {
    if (current) return current;
    if (!col) return current;
    try {
      var idx = colA1ToIndex_(col);
      var label = labelByIndex[idx];
      if (label) return label;
    } catch (e) {}
    return current;
  }

  cfg.nameHeader = fillHeaderByCol_(cfg.nameCol, cfg.nameHeader);
  for (var i2 = 0; i2 < cfg.displayCols.length; i2++) {
    cfg.displayHeaders[i2] = fillHeaderByCol_(cfg.displayCols[i2], cfg.displayHeaders[i2]);
  }
  for (var s2 = 0; s2 < cfg.scoreCols.length; s2++) {
    cfg.scoreHeaders[s2] = fillHeaderByCol_(cfg.scoreCols[s2], cfg.scoreHeaders[s2]);
  }
  cfg.commentHeader = fillHeaderByCol_(cfg.commentCol, cfg.commentHeader);

  if (Array.isArray(cfg.ruleOutputSlots)) {
    for (var r2 = 0; r2 < cfg.ruleOutputSlots.length; r2++) {
      var slot2 = cfg.ruleOutputSlots[r2];
      if (!slot2 || typeof slot2 !== 'object') continue;
      slot2.header = fillHeaderByCol_(slot2.col, String(slot2.header || '').trim());
    }
  }
}

function applyHeaderResolutionForSheet_(cfg, sheet) {
  if (!cfg || !sheet) return;
  var headerRow = Number(cfg && cfg.headerRow);
  if (!isFinite(headerRow) || headerRow < 1) headerRow = 1;
  var lastCol = sheet.getLastColumn();
  var headerValuesAll = lastCol > 0 ? sheet.getRange(headerRow, 1, 1, lastCol).getValues()[0] : [];
  var headerMeta = buildHeaderMeta_(headerValuesAll);
  try {
    scoringResolveSaveConfig_(cfg, headerMeta);
  } catch (error) {
    return {error:String(error.message || error), headerRow:headerRow, allHeaders:headerMeta.list};
  }
  const identity = {spreadsheetId:sheet.getParent().getId(), sheetId:sheet.getSheetId(), configRevision:scoringConfigRevision_(cfg)};
}

/**
 * HTML Service へ返すためのセル値正規化
 * - Date はそのままだと google.script.run の戻り値として不正になるため文字列化
 * - null/undefined は空文字
 */
function toClientCellValue_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    var dt = Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    return / 00:00:00$/.test(dt) ? dt.replace(/ 00:00:00$/, '') : dt;
  }
  return v;
}

/**
 * 採点列（scoreCols）の重複を禁止する。
 * 空欄は未使用枠として無視する。
 * @param {Array<string>} scoreCols
 */
function assertUniqueScoreCols_(scoreCols) {
  var seen = {};
  var dups = [];
  var cols = Array.isArray(scoreCols) ? scoreCols : [];
  for (var i = 0; i < cols.length; i++) {
    var c = String(cols[i] == null ? '' : cols[i]).trim().toUpperCase();
    if (!c) continue;
    if (seen[c]) {
      if (dups.indexOf(c) < 0) dups.push(c);
    } else {
      seen[c] = true;
    }
  }
  if (dups.length) {
    throw new Error('採点値入力列が重複しています: ' + dups.join(', '));
  }
}

/** シート取得（なければエラー） */
function getSheetByName_(sheetName) {
  var ssId = getTargetSpreadsheetId_();
  var ss = SpreadsheetApp.openById(ssId);
  if (!sheetName) {
    var first = ss.getSheets().find(function(candidate) { return isScoringSheet_(candidate.getName()); });
    if (!first) throw new Error('シートが存在しません');
    return first;
  }
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error('シートが見つかりません: ' + sheetName);
  return sheet;
}

/** 旧設定キー検出（互換性なし） */
function assertNoDeprecatedKeys_(obj) {
  if (!obj || typeof obj !== 'object') return;
  var deprecatedKeys = ['ruleInputCols', 'ruleInputSlots', 'enableTotal', 'scoreLabels'];
  var foundDeprecated = [];
  for (var i = 0; i < deprecatedKeys.length; i++) {
    if (obj.hasOwnProperty(deprecatedKeys[i])) {
      foundDeprecated.push(deprecatedKeys[i]);
    }
  }
  if (foundDeprecated.length > 0) {
    throw new Error('旧設定キーが検出されました。再設定が必要です。検出されたキー: ' + foundDeprecated.join(', '));
  }
}

/** 設定取得（デフォルトとマージ） */
function apiGetConfig() {
  var props = getScriptProps_();
  var json = props.getProperty('CONFIG');
  var base = getDefaultConfig_();
  if (!json) return base;
  try {
    var saved = JSON.parse(json);
    // 浅いマージ（必要十分）
    for (var k in base) {
      if (saved.hasOwnProperty(k)) base[k] = saved[k];
    }
    // ruleTemplateId が存在しない場合は空文字として扱う（未選択状態）
    if (saved.templateFormat !== 2 || !saved.hasOwnProperty('ruleTemplateId')) {
      base.ruleTemplateId = '';
    }
    // commentTemplate も中身をマージ
    if (saved.commentTemplate) {
      base.commentTemplate = base.commentTemplate || {};
      var t = saved.commentTemplate;
      for (var kk in t) {
        if (t.hasOwnProperty(kk)) base.commentTemplate[kk] = t[kk];
      }
    }
    // 8個設定を5個にトリム（互換性のため）
    if (Array.isArray(base.scoreCols) && base.scoreCols.length === 8) {
      base.scoreCols = base.scoreCols.slice(0, 5);
    }
    
    // 旧キー検出でエラー（互換性なし）
    assertNoDeprecatedKeys_(saved);
    
    return base;
  } catch (e) {
    // 壊れた設定は無視してデフォルト
    return base;
  }
}

/** 設定保存 */
function apiSetConfig(config) {
  if (!config) throw new Error('config が空です');
  
  // 旧キー検出でエラー（互換性なし）
  assertNoDeprecatedKeys_(config);

  // 必要項目の正規化
  var out = getDefaultConfig_();
  var ruleTemplateIdRaw = String(config.ruleTemplateId == null ? '' : config.ruleTemplateId).trim();
  // ruleTemplateId が空文字の場合は保存しない（未選択状態）
  if (ruleTemplateIdRaw) {
    out.ruleTemplateId = ruleTemplateIdRaw;
  }
  // 空文字の場合は out.ruleTemplateId を設定しない（デフォルト値も使わない）
  out.sheetName = String(config.sheetName || '').trim();
  out.startRow = Number(config.startRow) || 2;
  // headerRow: 未指定/不正は 1。開始行とは独立。
  out.headerRow = Number(config.headerRow);
  if (!isFinite(out.headerRow) || out.headerRow < 1) out.headerRow = 1;
  out.nameCol = (config.nameCol || '').toString().trim().toUpperCase();
  out.nameHeader = String(config.nameHeader || '').trim();

  // カンマ区切りの入力（半角, 全角， 日本語、）を配列へ正規化
  function splitList_(s) {
    var str = String(s == null ? '' : s);
    if (!str.trim()) return [];
    return str.split(/[,，、]/).map(function (x) { return String(x || '').trim(); }).filter(function (x) { return x; });
  }

  function parseColArray(val, expected) {
    var out = [];
    if (Array.isArray(val)) {
      val.forEach(function (v) {
        out = out.concat(String(v == null ? '' : v).trim() ? splitList_(v) : ['']);
      });
      return out;
    }
    if (typeof val === 'string') {
      return splitList_(val);
    }
    return [];
  }

  function parseStringArray(val) {
    var out = [];
    if (Array.isArray(val)) {
      out = val.map(function (v) { return v == null ? '' : String(v); });
      return out;
    }
    if (typeof val === 'string') {
      return splitList_(val);
    }
    return [];
  }

  function parseBoolArray(val, expected) {
    var out = [];
    if (Array.isArray(val)) {
      for (var i = 0; i < val.length; i++) {
        out.push(!!val[i]);
      }
    }
    if (expected) {
      while (out.length < expected) out.push(false);
      if (out.length > expected) out = out.slice(0, expected);
    }
    return out;
  }

  function normalizeMergeRules_(mr) {
    var outMr = {};
    if (!mr || typeof mr !== 'object') return outMr;
    for (var kk in mr) {
      if (!mr.hasOwnProperty(kk)) continue;
      var key = String(kk || '').trim().toUpperCase();
      if (!key) continue;
      var val = mr[kk];
      if (val == null) continue;
      var rule = String(val).trim();
      if (!rule) continue;
      outMr[key] = rule;
    }
    return outMr;
  }

  out.displayCols = parseColArray(config.displayCols, null).map(function (c) { return c.toUpperCase(); });
  out.displayHeaders = parseStringArray(config.displayHeaders);
  // charCountCols: DISPLAY_COLS と同じパーサーでOK（カンマ区切り、空は除外、大文字化）
  // A方式なので、displayColsに無い列を弾く（server側で防御）
  var charCountColsRaw = parseColArray(config.charCountCols, null).map(function (c) { return c.toUpperCase(); });
  out.charCountCols = charCountColsRaw.filter(function (c) { return c && out.displayCols.indexOf(c) >= 0; });
  out.scoreCols = parseColArray(config.scoreCols, 5).map(function (c) { return c.toUpperCase(); });
  out.scoreHeaders = parseStringArray(config.scoreHeaders);
  out.colChecks = parseBoolArray(config.colChecks, 5);
  out.startFromLastRow = !!config.startFromLastRow;
  // UI上部の項目名（スロット1〜5）
  out.slotLabels = parseStringArray(config.slotLabels);
  out.commentCol = (config.commentCol || '').toString().trim().toUpperCase();
  out.commentHeader = String(config.commentHeader || '').trim();
  out.ruleOutputSlots = normalizeRuleOutputSlots_(config.ruleOutputSlots);
  out.flushShortcut = String(config.flushShortcut || out.flushShortcut || 'Ctrl+S').trim();
  
  // 旧互換用。v1.0.0候補の公開仕様では使用しない。
  out.mergeRules = normalizeMergeRules_(config.mergeRules);

  // displayCols / displayHeaders を5に正規化
  if (out.displayCols.length > 5) {
    out.displayCols = out.displayCols.slice(0, 5);
  }
  while (out.displayCols.length < 5) {
    out.displayCols.push('');
  }
  if (out.displayHeaders.length > 5) {
    out.displayHeaders = out.displayHeaders.slice(0, 5);
  }
  while (out.displayHeaders.length < 5) {
    out.displayHeaders.push('');
  }

  // 正規化：可変長（0..5）を受け入れ、5にパディング
  // 過剰は切り捨て（8個互換含む）
  if (out.scoreCols.length > 5) {
    out.scoreCols = out.scoreCols.slice(0, 5);
  }
  
  // 不足は空で補完
  while (out.scoreCols.length < 5) {
    out.scoreCols.push('');
  }
  // 統合ルールは廃止。採点列の重複は保存時エラー。
  assertUniqueScoreCols_(out.scoreCols);

  // scoreHeaders も 5 に正規化
  if (out.scoreHeaders.length > 5) {
    out.scoreHeaders = out.scoreHeaders.slice(0, 5);
  }
  while (out.scoreHeaders.length < 5) {
    out.scoreHeaders.push('');
  }

  // colChecks も 5 に正規化（不足はfalseで補完、過剰は切り捨て）
  if (out.colChecks.length > 5) {
    out.colChecks = out.colChecks.slice(0, 5);
  }
  while (out.colChecks.length < 5) {
    out.colChecks.push(false);
  }

  // slotLabels も 5 に正規化（不足は空で補完、過剰は切り捨て）
  if (out.slotLabels.length > 5) {
    out.slotLabels = out.slotLabels.slice(0, 5);
  }
  while (out.slotLabels.length < 5) {
    out.slotLabels.push('');
  }

  // commentTemplate（合計点3段階）の検証・デフォルト補完
  var def = getDefaultConfig_().commentTemplate;
  var tmpl = config.commentTemplate || {};
  out.commentTemplate = {
    type: tmpl.type || def.type,
    highThreshold: Number(tmpl.highThreshold || def.highThreshold),
    midThreshold: Number(tmpl.midThreshold || def.midThreshold)
  };

  var props = getScriptProps_();

  // ruleTemplateId が空文字の場合は未選択状態として保存対象から除外する
  if (!ruleTemplateIdRaw) {
    delete out.ruleTemplateId;
  }
  
  props.setProperty('CONFIG', JSON.stringify(Object.assign({templateFormat:2}, out)));
  return out;
}

/**
 * slotLabels（UI上部の項目名）だけを更新する
 * - 設定モーダルの未保存変更を巻き込まないための専用API
 * @param {Array<string>|string} slotLabels - 5枠分（配列推奨、文字列の場合はカンマ区切り）
 * @return {Object} 更新後のconfig
 */
function apiSetSlotLabels(slotLabels) {
  var props = getScriptProps_();
  var existingJson = props.getProperty('CONFIG');
  var existing = null;
  try {
    existing = existingJson ? JSON.parse(existingJson) : null;
  } catch (e) {
    existing = null;
  }
  if (!existing || typeof existing !== 'object') {
    existing = {};
  }
  // 旧キー検出でエラー（互換性なし）
  assertNoDeprecatedKeys_(existing);

  // slotLabels のみ更新（他のキーは一切触らない）
  if (Array.isArray(slotLabels)) {
    existing.slotLabels = slotLabels.map(function (v) { return v == null ? '' : String(v); });
  } else {
    existing.slotLabels = String(slotLabels == null ? '' : slotLabels).split(',').map(function (s) { return String(s).trim(); });
  }
  // 長さ5に正規化
  if (existing.slotLabels.length > 5) existing.slotLabels = existing.slotLabels.slice(0, 5);
  while (existing.slotLabels.length < 5) existing.slotLabels.push('');

  props.setProperty('CONFIG', JSON.stringify(existing));
  return apiGetConfig();
}

/** シート名一覧 */
function apiGetSheets() {
  var ssId = getTargetSpreadsheetId_();
  var ss = SpreadsheetApp.openById(ssId);
  var sheets = ss.getSheets();
  return sheets.map(function (s) { return s.getName(); }).filter(isScoringSheet_);
}

/** スプレッドシートURL/IDを設定 */
function apiSetSpreadsheetUrl(urlOrId) {
  try {
    var ssId = extractSpreadsheetId_(urlOrId);
    // 実際に開けるか確認
    var ss = SpreadsheetApp.openById(ssId);
    // 成功したら保存
    var props = getScriptProps_();
    props.setProperty('TARGET_SPREADSHEET_ID', ssId);
    return { ok: true, spreadsheetId: ssId };
  } catch (e) {
    throw new Error('スプレッドシートの設定に失敗しました: ' + (e.message || e));
  }
}

/** 採点対象スプレッドシートIDをクリア（未設定状態に戻す） */
function apiClearTargetSpreadsheet() {
  try {
    var props = getScriptProps_();
    props.deleteProperty('TARGET_SPREADSHEET_ID');
    return { ok: true };
  } catch (e) {
    throw new Error('クリアに失敗しました: ' + (e.message || e));
  }
}

/**
 * 採点対象スプシ（TARGET_SPREADSHEET_ID）の編集URLを返す
 * - 可能なら指定シート（なければ config.sheetName）の gid を付与
 * @param {{sheetName?:string}=} params
 * @return {string}
 */
function apiGetTargetSpreadsheetEditUrl(params) {
  var ssId = getTargetSpreadsheetId_();
  if (!ssId) {
    throw new Error('採点対象スプレッドシートが未設定です');
  }

  var baseUrl = 'https://docs.google.com/spreadsheets/d/' + ssId + '/edit';
  var sheetName = '';
  try {
    sheetName = params && params.sheetName ? String(params.sheetName) : '';
  } catch (e) {
    sheetName = '';
  }
  sheetName = sheetName.trim();

  // sheetNameが未指定なら、config.sheetName を使う（可能なら gid まで付ける）
  if (!sheetName) {
    try {
      var cfg = apiGetConfig();
      sheetName = cfg && cfg.sheetName ? String(cfg.sheetName).trim() : '';
    } catch (e) {
      sheetName = '';
    }
  }

  try {
    var ss = SpreadsheetApp.openById(ssId);
    if (sheetName) {
      var sheet = ss.getSheetByName(sheetName);
      if (sheet) {
        return baseUrl + '#gid=' + sheet.getSheetId();
      }
    }
  } catch (e) {
    // 権限や一時エラー時はトップURLにフォールバック
  }
  return baseUrl;
}

function apiGetRulesEditUrl() {
  return withScoringTemplateLock_(function (ss) {
    let sheet = ss.getSheetByName('採点テンプレ');
    if (!sheet && !PropertiesService.getScriptProperties().getProperty(scoringTemplateRecoveryKey_(ss))) {
      sheet = scoringEnsureTemplateTable_(ss);
    }
    return ss.getUrl().split('#')[0] + (sheet ? '#gid=' + sheet.getSheetId() : '');
  });
}

function apiEnsureRuleSheets() {
  return scoringEnsureRuleSheets();
}

function apiGetTemplateEditorUrl() {
  const url = ScriptApp.getService().getUrl();
  if (!url) throw new Error('Webアプリをデプロイしてからテンプレート編集を開いてください。');
  return url + '?page=templates';
}

function isScoringSheet_(name) {
  return !['採点テンプレ', '_templates', '_rules'].includes(name);
}

/**
 * 初期データ取得
 * @param {{sheetName:string,startRow:number}} params
 */
function apiGetInitData(params) {
  var cfg = apiGetConfig();
  var sheetName = params && params.sheetName ? params.sheetName : (cfg.sheetName || '');
  var startRow = params && params.startRow ? Number(params.startRow) : cfg.startRow || 2;
  if (startRow < 1) startRow = 1;

  // 表示ヘッダ行（未指定/不正は 1）。開始行とは独立。
  var headerRow = Number(cfg && cfg.headerRow);
  if (!isFinite(headerRow) || headerRow < 1) headerRow = 1;
  // 応答内の config と整合させる（旧設定が headerRow を持たない場合の互換・表示用）
  cfg.headerRow = headerRow;

  if (!isScoringSheet_(sheetName)) throw new Error('採点対象のシートを確認してください。');
  var sheet = getSheetByName_(sheetName);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  var headerValuesAll = lastCol > 0 ? sheet.getRange(headerRow, 1, 1, lastCol).getValues()[0] : [];
  var headerMeta = buildHeaderMeta_(headerValuesAll);

  // ルール出力枠を正規化してから、ヘッダ名→列記号の解決を行う
  try {
    scoringResolveSaveConfig_(cfg, headerMeta);
  } catch (error) {
    return {error:String(error.message || error), headerRow:headerRow, allHeaders:headerMeta.list};
  }
  const identity = {spreadsheetId:sheet.getParent().getId(), sheetId:sheet.getSheetId(), configRevision:scoringConfigRevision_(cfg)};

  if (lastRow < startRow) {
    return {
      ...identity, sheetName: sheet.getName(),
      startRow: startRow,
      headerRow: headerRow,
      rows: [],
      config: cfg,
      headers: [],
      allHeaders: headerMeta && headerMeta.list ? headerMeta.list : []
    };
  }

  // 必要列のインデックス算出
  var indices = [];
  var colMap = { nameCol: null, display: [], score: [], commentCol: null, ruleOutputs: [] };

  if (cfg.nameCol) {
    var idxName = colA1ToIndex_(cfg.nameCol);
    colMap.nameCol = idxName;
    indices.push(idxName);
  }
  cfg.displayCols.forEach(function (c) {
    if (c && c.trim()) {
      var idx = colA1ToIndex_(c);
      colMap.display.push(idx);
      indices.push(idx);
    } else {
      // 未使用枠はnullとして記録（位置合わせ用）
      colMap.display.push(null);
    }
  });
  cfg.scoreCols.forEach(function (c) {
    if (c && c.trim()) {
      var idx = colA1ToIndex_(c);
      colMap.score.push(idx);
      indices.push(idx);
    } else {
      // 未使用枠（空文字）はnullとして記録
      colMap.score.push(null);
    }
  });
  if (cfg.commentCol) {
    var idxCom = colA1ToIndex_(cfg.commentCol);
    colMap.commentCol = idxCom;
    indices.push(idxCom);
  }

  // ルール出力スロット（最大3）。col 指定があるものを読み取る。
  // - enabled は「編集可否（UI表示）」であり、データの読み取り/書き込み可否とは切り離す
  // ※返却する row.ruleOutputs はスロット数（最大3）に合わせて配列化し、未使用は '' とする。
  var ruleSlots = normalizeRuleOutputSlots_(cfg.ruleOutputSlots);
  // cfgに正規化結果を反映（UI側の型ブレ対策）
  cfg.ruleOutputSlots = ruleSlots;
  for (var rs = 0; rs < 3; rs++) {
    if (ruleSlots[rs] && ruleSlots[rs].col) {
      var idxRule = colA1ToIndex_(ruleSlots[rs].col);
      colMap.ruleOutputs.push(idxRule);
      indices.push(idxRule);
    } else {
      colMap.ruleOutputs.push(null);
    }
  }

  indices.sort(function (a, b) { return a - b; });
  
  // 空のindicesリストに対応（すべてのスコア列が未使用等）
  if (indices.length === 0) {
    return {
      ...identity, sheetName: sheet.getName(),
      startRow: startRow,
      headerRow: headerRow,
      rows: [],
      config: cfg,
      headers: [],
      allHeaders: headerMeta && headerMeta.list ? headerMeta.list : []
    };
  }
  
  var minCol = indices[0];
  var maxCol = indices[indices.length - 1];
  var width = maxCol - minCol + 1;

  var headerValues = headerValuesAll.slice(minCol - 1, minCol - 1 + width);
  var dataValues = sheet.getRange(startRow, minCol, lastRow - startRow + 1, width).getValues();

  // 末尾の空行をトリム（すべて空の行を後ろから削る）
  var end = dataValues.length;
  outer: while (end > 0) {
    var row = dataValues[end - 1];
    for (var i = 0; i < row.length; i++) {
      if (row[i] !== '' && row[i] !== null) break outer;
    }
    end--;
  }
  dataValues = dataValues.slice(0, end);

  function pickCols(row, idxArray) {
    return idxArray.map(function (cIdx) {
      // nullは未使用枠として空文字を返す
      if (cIdx === null) return '';
      // 0 / false を空扱いにしない（null/undefinedのみ空）
      var v = row[cIdx - minCol];
      return toClientCellValue_(v);
    });
  }

  var effectiveDisplayIdxs = [];
  var effectiveDisplayCols = [];
  for (var d = 0; d < colMap.display.length; d++) {
    if (colMap.display[d] != null) {
      effectiveDisplayIdxs.push(colMap.display[d]);
      effectiveDisplayCols.push(cfg.displayCols[d]);
    }
  }

  var rows = dataValues.map(function (row, i) {
    var rowNumber = startRow + i;
    var name = '';
    if (colMap.nameCol) {
      var vName = row[colMap.nameCol - minCol];
      name = toClientCellValue_(vName);
    }
    var displays = pickCols(row, effectiveDisplayIdxs);
    var scores = pickCols(row, colMap.score);
    var comment = '';
    if (colMap.commentCol) {
      var vCom = row[colMap.commentCol - minCol];
      comment = toClientCellValue_(vCom);
    }
    var ruleOutputs = pickCols(row, colMap.ruleOutputs);
    // 後方互換: commentCol 未指定だが ruleOutputs[0] がある場合は comment に反映
    if (!colMap.commentCol && ruleOutputs && ruleOutputs.length) {
      comment = ruleOutputs[0];
    }
    var rowData = {
      rowNumber: rowNumber,
      name: name,
      displays: displays,
      scores: scores,
      comment: comment,
      ruleOutputs: ruleOutputs
    };
    return rowData;
  });

  // 表示用ヘッダ（DISPLAY_COLS 分だけ）
  var headers = effectiveDisplayCols.map(function (c, idx) {
    var colIdx = effectiveDisplayIdxs[idx];
    var headerText = '';
    if (colIdx != null) {
      headerText = toClientCellValue_(headerValues[colIdx - minCol]);
    }
    return { col: c, header: headerText };
  });

  return {
    ...identity, sheetName: sheet.getName(),
    startRow: startRow,
    headerRow: headerRow,
    rows: rows,
    config: cfg,
    headers: headers,
    allHeaders: headerMeta && headerMeta.list ? headerMeta.list : []
  };
}

function apiSaveRows(payload) {
  return saveScoringRows_(payload);
}

function apiSaveRow(payload) {
  return saveScoringRows_(Object.assign({}, payload, {rows:[payload]}));
}

function apiExportConfig() {
  var cfg = apiGetConfig();
  return {
    meta: {
      version: 'v0.1.0',
      exportedAt: new Date().toISOString(),
      type: 'screen-config', templateFormat: 2
    },
    config: cfg
  };
}

function getConfigSpreadsheetForRules_() {
  var ssId = getConfigSpreadsheetId_();
  if (!ssId) {
    try {
      var active = SpreadsheetApp.getActiveSpreadsheet();
      if (active) return active;
    } catch (e) {}
    throw new Error('設定用スプレッドシートIDが取得できませんでした');
  }
  try {
    return SpreadsheetApp.openById(ssId);
  } catch (e2) {
    throw new Error('設定用スプレッドシートを開けませんでした: ' + (e2 && e2.message ? e2.message : e2));
  }
}

function isValidColA1OrEmpty_(v) {
  var s = String(v == null ? '' : v).trim();
  return s === '' || /^[A-Za-z]+$/.test(s);
}

function ensureString_(v, key) {
  if (typeof v !== 'string') {
    throw new Error('インポートデータが不正です: ' + key + ' は文字列で指定してください');
  }
}

function ensureBool_(v, key) {
  if (typeof v !== 'boolean') {
    throw new Error('インポートデータが不正です: ' + key + ' は true/false で指定してください');
  }
}

function ensureNumberMin_(v, key, minValue) {
  if (typeof v !== 'number' || !isFinite(v) || v < minValue) {
    throw new Error('インポートデータが不正です: ' + key + ' は ' + minValue + ' 以上の数値で指定してください');
  }
}

function ensureStringArray_(arr, key, len) {
  if (!Array.isArray(arr)) {
    throw new Error('インポートデータが不正です: ' + key + ' は配列で指定してください');
  }
  if (typeof len === 'number' && arr.length !== len) {
    throw new Error('インポートデータが不正です: ' + key + ' は長さ ' + len + ' で指定してください');
  }
  for (var i = 0; i < arr.length; i++) {
    if (typeof arr[i] !== 'string') {
      throw new Error('インポートデータが不正です: ' + key + '[' + i + '] は文字列で指定してください');
    }
  }
}

function ensureColArray_(arr, key, len) {
  ensureStringArray_(arr, key, len);
  for (var i = 0; i < arr.length; i++) {
    if (!isValidColA1OrEmpty_(arr[i])) {
      throw new Error('インポートデータが不正です: ' + key + '[' + i + '] は列記号（A, AA など）で指定してください');
    }
  }
}

function validateMergeRulesStrict_(mergeRules) {
  if (!isPlainObject_(mergeRules)) {
    throw new Error('インポートデータが不正です: mergeRules はオブジェクトで指定してください');
  }
  for (var col in mergeRules) {
    if (!mergeRules.hasOwnProperty(col)) continue;
    if (!isValidColA1OrEmpty_(col) || !String(col).trim()) {
      throw new Error('インポートデータが不正です: mergeRules のキーは列記号で指定してください');
    }
    if (typeof mergeRules[col] !== 'string' || !String(mergeRules[col]).trim()) {
      throw new Error('インポートデータが不正です: mergeRules["' + col + '"] は空でない文字列で指定してください');
    }
  }
}

function validateRuleOutputSlotsStrict_(slots) {
  if (!Array.isArray(slots)) {
    throw new Error('インポートデータが不正です: ruleOutputSlots は配列で指定してください');
  }
  if (slots.length > 3) {
    throw new Error('インポートデータが不正です: ruleOutputSlots は最大3件です');
  }
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i];
    if (!isPlainObject_(s)) {
      throw new Error('インポートデータが不正です: ruleOutputSlots[' + i + '] はオブジェクトで指定してください');
    }
    var allowed = { target: true, col: true, enabled: true, header: true };
    for (var key in s) {
      if (s.hasOwnProperty(key) && !allowed[key]) {
        throw new Error('インポートデータが不正です: ruleOutputSlots[' + i + '].' + key + ' は許可されていません');
      }
    }
    ensureString_(s.target, 'ruleOutputSlots[' + i + '].target');
    ensureString_(s.col, 'ruleOutputSlots[' + i + '].col');
    ensureString_(s.header, 'ruleOutputSlots[' + i + '].header');
    ensureBool_(s.enabled, 'ruleOutputSlots[' + i + '].enabled');
    if (!isValidColA1OrEmpty_(s.col)) {
      throw new Error('インポートデータが不正です: ruleOutputSlots[' + i + '].col は列記号（A, AA など）で指定してください');
    }
  }
}

function validateCommentTemplateStrict_(commentTemplate) {
  if (!isPlainObject_(commentTemplate)) {
    throw new Error('インポートデータが不正です: commentTemplate はオブジェクトで指定してください');
  }
  var allowed = { type: true, highThreshold: true, midThreshold: true };
  for (var key in commentTemplate) {
    if (commentTemplate.hasOwnProperty(key) && !allowed[key]) {
      throw new Error('インポートデータが不正です: commentTemplate.' + key + ' は許可されていません');
    }
  }
  ensureString_(commentTemplate.type, 'commentTemplate.type');
  ensureNumberMin_(commentTemplate.highThreshold, 'commentTemplate.highThreshold', 0);
  ensureNumberMin_(commentTemplate.midThreshold, 'commentTemplate.midThreshold', 0);
}

function validateImportedConfigStrict_(cfg) {
  if (!isPlainObject_(cfg)) {
    throw new Error('インポートデータが不正です: config はオブジェクトで指定してください');
  }
  assertNoDeprecatedKeys_(cfg);

  var defaults = getDefaultConfig_();
  var allowedKeys = {};
  for (var k in defaults) {
    if (defaults.hasOwnProperty(k)) allowedKeys[k] = true;
  }

  for (var key in cfg) {
    if (cfg.hasOwnProperty(key) && !allowedKeys[key]) {
      throw new Error('インポートデータが不正です: config.' + key + ' は許可されていません');
    }
  }
  for (var req in allowedKeys) {
    if (allowedKeys.hasOwnProperty(req) && !cfg.hasOwnProperty(req)) {
      throw new Error('インポートデータが不正です: config.' + req + ' がありません');
    }
  }

  ensureString_(cfg.ruleTemplateId, 'config.ruleTemplateId');
  ensureString_(cfg.sheetName, 'config.sheetName');
  ensureNumberMin_(cfg.startRow, 'config.startRow', 1);
  ensureNumberMin_(cfg.headerRow, 'config.headerRow', 1);
  ensureString_(cfg.nameCol, 'config.nameCol');
  ensureString_(cfg.nameHeader, 'config.nameHeader');
  ensureColArray_(cfg.displayCols, 'config.displayCols', 5);
  ensureStringArray_(cfg.displayHeaders, 'config.displayHeaders', 5);
  ensureColArray_(cfg.charCountCols, 'config.charCountCols');
  ensureColArray_(cfg.scoreCols, 'config.scoreCols', 5);
  assertUniqueScoreCols_(cfg.scoreCols);
  ensureStringArray_(cfg.scoreHeaders, 'config.scoreHeaders', 5);
  validateMergeRulesStrict_(cfg.mergeRules);
  if (!Array.isArray(cfg.colChecks) || cfg.colChecks.length !== 5) {
    throw new Error('インポートデータが不正です: config.colChecks は長さ5の配列で指定してください');
  }
  for (var i = 0; i < cfg.colChecks.length; i++) {
    ensureBool_(cfg.colChecks[i], 'config.colChecks[' + i + ']');
  }
  ensureBool_(cfg.startFromLastRow, 'config.startFromLastRow');
  ensureStringArray_(cfg.slotLabels, 'config.slotLabels', 5);
  ensureString_(cfg.commentCol, 'config.commentCol');
  ensureString_(cfg.commentHeader, 'config.commentHeader');
  if (!isValidColA1OrEmpty_(cfg.nameCol)) {
    throw new Error('インポートデータが不正です: config.nameCol は列記号（A, AA など）で指定してください');
  }
  if (!isValidColA1OrEmpty_(cfg.commentCol)) {
    throw new Error('インポートデータが不正です: config.commentCol は列記号（A, AA など）で指定してください');
  }
  validateRuleOutputSlotsStrict_(cfg.ruleOutputSlots);
  ensureString_(cfg.flushShortcut, 'config.flushShortcut');
  validateCommentTemplateStrict_(cfg.commentTemplate);
}

function backupCurrentConfig_() {
  var props = getScriptProps_();
  var current = props.getProperty('CONFIG');
  if (current && String(current).trim()) {
    props.setProperty(CONFIG_BACKUP_KEY, current);
  }
}

/**
 * 画面上設定をインポート（CONFIGを上書き）
 * @param {{meta?:Object, config:Object}} payload
 * @return {Object} 保存後の設定
 */
function apiImportConfig(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('インポートデータが不正です');
  }

  var imported = null;
  if (payload.config && typeof payload.config === 'object') {
    if (payload.meta !== undefined && !isPlainObject_(payload.meta)) {
      throw new Error('インポートデータが不正です: meta はオブジェクトで指定してください');
    }
    for (var topKey in payload) {
      if (!payload.hasOwnProperty(topKey)) continue;
      if (topKey !== 'meta' && topKey !== 'config') {
        throw new Error('インポートデータが不正です: top-level の ' + topKey + ' は許可されていません');
      }
    }
    imported = payload.config;
  } else {
    // 互換: 旧形式やconfigラッパーなしのオブジェクト
    imported = payload;
  }
  if (!imported || typeof imported !== 'object') {
    throw new Error('config が見つかりません');
  }

  validateImportedConfigStrict_(imported);
  backupCurrentConfig_();
  var props = getScriptProps_();
  props.setProperty('CONFIG', JSON.stringify(Object.assign({}, imported, {templateFormat:payload.meta && payload.meta.templateFormat === 2 ? 2 : 1})));
  return apiGetConfig();
}

/**
 * 直近バックアップから画面上設定を復元
 * @return {Object} 復元後の設定
 */
function apiRestoreLatestConfigBackup() {
  var props = getScriptProps_();
  var backup = props.getProperty(CONFIG_BACKUP_KEY);
  if (!backup || !String(backup).trim()) {
    throw new Error('復元可能なバックアップがありません');
  }
  var parsed = null;
  try {
    parsed = JSON.parse(backup);
  } catch (e) {
    throw new Error('バックアップが破損しています');
  }
  const config = Object.assign({}, parsed);
  delete config.templateFormat;
  if (!config.ruleTemplateId) config.ruleTemplateId = '';
  validateImportedConfigStrict_(config);
  props.setProperty('CONFIG', JSON.stringify(parsed));
  return apiGetConfig();
}
/** ヘッダ行（1行目）つきテーブルを Object 配列として読み取る */
function readSheetObjects_(sheet) {
  var range = sheet.getDataRange();
  var values = range.getValues();
  if (!values || values.length === 0) {
    return { headers: [], rows: [] };
  }

  var headers = values[0].map(function (h) { return String(h || '').trim(); });
  if (values.length < 2) {
    return { headers: headers, rows: [] };
  }

  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var rowVals = values[r];
    var isEmpty = true;
    for (var c0 = 0; c0 < rowVals.length; c0++) {
      if (rowVals[c0] !== '' && rowVals[c0] !== null) {
        isEmpty = false;
        break;
      }
    }
    if (isEmpty) continue;

    var obj = { _rowNumber: r + 1 };
    for (var c = 0; c < headers.length; c++) {
      var key = headers[c];
      if (!key) continue;
      obj[key] = rowVals[c];
    }
    rows.push(obj);
  }
  return { headers: headers, rows: rows };
}
function isPlainObject_(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}


function onOpen() {
  SpreadsheetApp.getUi().createMenu('採点アプリ')
    .addItem('採点テンプレ作成画面へ', 'openTemplateEditorFromMenu_')
    .addToUi();
}

function openTemplateEditorFromMenu_() {
  const url = apiGetTemplateEditorUrl();
  const html = HtmlService.createTemplate('<a href="<?= url ?>" target="_blank" rel="noopener">採点テンプレ作成画面を開く</a>');
  html.url = url;
  SpreadsheetApp.getUi().showModalDialog(html.evaluate(), '採点テンプレ');
}
