// 採点用デジタル型紙 GAS サーバーサイド

/** デバッグモード（true のとき _debug をレスポンスに含める） */
const DEBUG_MODE = false;
const CONFIG_BACKUP_KEY = 'CONFIG_BACKUP_LATEST';
const WEB_APP_URL_KEY = 'LAST_WEB_APP_URL';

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
  const page = HtmlService.createTemplateFromFile('Index');
  page.editor = editor;
  const html = page.evaluate().setTitle(editor ? '採点テンプレ' : '採点くん');
  rememberPublishedWebAppUrl_();
  return html;
}

/** 公開デプロイのベースURLを取得する。 */
function publishedWebAppUrl_(url) {
  const base = String(url || '').trim().split(/[?#]/, 1)[0];
  return /^https:\/\/script\.google\.com\/(?:macros\/(?:u\/\d+\/)?|a\/macros\/[A-Za-z0-9.-]+\/)s\/[\w-]+\/exec$/.test(base)
    ? base : '';
}

function rememberPublishedWebAppUrl_() {
  try {
    const url = publishedWebAppUrl_(ScriptApp.getService().getUrl());
    if (!url) return;
    const props = getScriptProps_();
    if (props.getProperty(WEB_APP_URL_KEY) !== url) {
      props.setProperty(WEB_APP_URL_KEY, url);
    }
  } catch (error) {
    console.warn('公開 Web アプリの URL を保存できませんでした。', error);
  }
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
  const ui = SpreadsheetApp.getUi();
  const base = publishedWebAppUrl_(getScriptProps_().getProperty(WEB_APP_URL_KEY)) ||
    publishedWebAppUrl_(ScriptApp.getService().getUrl());
  if (!base) {
    ui.alert('Apps Script で Web アプリをデプロイし、表示された公開 URL（/exec）を一度開いてください。');
    return;
  }
  const html = HtmlService.createTemplate(`
    <a id="templateEditorLink" href="<?= url ?>" target="_blank" rel="noopener">採点テンプレ作成画面を開く</a>
    <script>
      const link = document.getElementById('templateEditorLink');
      const tab = window.open('about:blank', '_blank');
      if (tab) {
        tab.opener = null;
        tab.location.replace(link.href);
        google.script.host.close();
      }
    </script>`);
  html.url = base + '?page=templates';
  ui.showModalDialog(html.evaluate(), '採点テンプレ');
}

// 採点データの起動・保存
/** 起動時の設定と接続先。未設定でもテンプレート編集に進める。 */
function apiGetBootstrap() {
  const id = getTargetSpreadsheetId_();
  const spreadsheetId = id && id !== 'PUT_YOUR_SPREADSHEET_ID_HERE' ? id : '';
  return {
    config: apiGetConfig(),
    spreadsheetId: spreadsheetId,
    url: spreadsheetId ? 'https://docs.google.com/spreadsheets/d/' + spreadsheetId + '/edit' : ''
  };
}

/** 初期読込と保存で同じ見出し解決を使う。空の出力枠も位置を保つ。 */
function scoringResolveSaveConfig_(cfg, headerMeta) {
  cfg.commentCol = String(cfg.commentCol || '').trim().toUpperCase();
  cfg.ruleOutputSlots = Array.from((cfg.ruleOutputSlots || []).slice(0, 3), function(slot) {
    return normalizeRuleOutputSlots_([slot])[0] || {target:'', col:'', enabled:false, header:''};
  });
  if (cfg.ruleOutputSlots.some(slot => slot.col || slot.header)) {
    // 新形式の comment は出力1の別名。出力3だけを使う場合も独立の講評列を作らない。
    cfg.commentCol = cfg.ruleOutputSlots[0].col;
    cfg.commentHeader = cfg.ruleOutputSlots[0].header;
  }
  const headers = [cfg.nameHeader, cfg.commentHeader].concat(cfg.displayHeaders || [],
    cfg.scoreHeaders || [], cfg.ruleOutputSlots.map(slot => slot.header));
  for (const header of headers.filter(Boolean)) {
    if (!resolveColIndexByHeaderLabel_(header, headerMeta.map)) {
      throw new Error('設定した見出しがありません: ' + header + '。列設定を確認してください。');
    }
  }
  applyHeaderResolutionToConfig_(cfg, headerMeta);
  assertUniqueScoreCols_(cfg.scoreCols);
  const used = new Set(cfg.scoreCols.filter(Boolean));
  for (const col of scoringOutputCols_(cfg).filter(Boolean)) {
    if (used.has(col)) throw new Error('採点値・講評の書込列が重複しています: ' + col);
    used.add(col);
  }
  return cfg;
}

function scoringOutputCols_(cfg) {
  const cols = cfg.ruleOutputSlots.map(slot => slot.col);
  return cols.some(Boolean) ? cols : [cfg.commentCol || ''];
}

/** 表示列などの変更は下書きの保存先に影響しない。クライアントはこの値をそのまま返す。 */
function scoringConfigRevision_(resolvedConfig) {
  const cfg = resolvedConfig;
  const outputs = scoringOutputCols_(cfg);
  const outputHeaders = outputs.map((col,i) =>
    col ? (cfg.ruleOutputSlots[i]?.header || (i === 0 ? cfg.commentHeader : '') || '') : '');
  return JSON.stringify([Number(cfg.headerRow), cfg.scoreCols, cfg.scoreHeaders, outputs, outputHeaders]);
}

function scoringRevisionMatches_(submitted, current) {
  if (submitted === current) return true;
  if (typeof submitted !== 'string') return false;
  // 旧版にだけ含まれる開始行を除く。保存できる行範囲は現在の設定で行ごとに検査する。
  let legacy;
  try { legacy = JSON.parse(submitted); }
  catch (error) { return false; }
  if (!Array.isArray(legacy) || legacy.length !== 6 || !Number.isSafeInteger(legacy[1]) ||
      legacy[1] < 1 || JSON.stringify(legacy) !== submitted) return false;
  legacy.splice(1, 1);
  return JSON.stringify(legacy) === current;
}

function saveScoringRows_(payload) {
  if (!payload || !Array.isArray(payload.rows) || payload.rows.length > 100) {
    throw new Error('保存する回答行は1回につき100件以内で指定してください。');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const targetId = getTargetSpreadsheetId_();
    if (!payload.spreadsheetId || payload.spreadsheetId !== targetId) {
      throw new Error('採点対象のブックが変わりました。下書きの保存先を確認してください。');
    }
    if (!payload.sheetName || payload.sheetId == null ||
        ['採点テンプレ','_templates','_rules'].includes(payload.sheetName)) {
      throw new Error('採点対象のシートを確認してください。');
    }
    const sheet = SpreadsheetApp.openById(targetId).getSheetByName(payload.sheetName);
    if (!sheet || String(sheet.getSheetId()) !== String(payload.sheetId)) {
      throw new Error('採点対象のシートが変わりました。下書きの保存先を確認してください。');
    }
    const cfg = apiGetConfig();
    const width = sheet.getLastColumn();
    const headers = width ? sheet.getRange(cfg.headerRow || 1, 1, 1, width).getValues()[0] : [];
    scoringResolveSaveConfig_(cfg, buildHeaderMeta_(headers));
    const revision = scoringConfigRevision_(cfg);
    // 取得済みのスクリプトロック内で、送信された全行に同じ入力制限を適用する。
    const policy = cfg.ruleTemplateId
      ? scoringFindTemplate_(getConfigSpreadsheetForRules_(), cfg.ruleTemplateId).scorePolicy
      : [];
    const lastRow = sheet.getLastRow();
    const scores = cfg.scoreCols.map(col => col && colA1ToIndex_(col));
    const outputs = scoringOutputCols_(cfg).map(col => col && colA1ToIndex_(col));
    const results = [];
    let blocks = [];
    const seen = new Set();
    for (const edit of payload.rows) {
      const row = edit && edit.rowNumber;
      const result = {rowNumber:row == null ? null : row, ok:false};
      results.push(result);
      try {
        if (!edit || !scoringRevisionMatches_(edit.configRevision, revision)) {
          throw new Error('採点の列設定を照合できません。下書きを保持し、再読込して保存先を確認してください。');
        }
        if (!Number.isInteger(row) || row <= cfg.headerRow || row < cfg.startRow || row > lastRow) {
          throw new Error('保存する回答行が範囲外です。');
        }
        const rowBlocks = scoringRowBlocks_(edit, scores, outputs, result, policy);
        // 同じ行の次の編集は、直前の書込が済んでから適用する。
        if (seen.has(row)) {
          scoringWriteBlocks_(sheet, blocks);
          blocks = [];
          seen.clear();
        }
        blocks.push(...rowBlocks);
        seen.add(row);
      } catch (error) {
        result.error = String(error.message || error);
      }
    }
    scoringWriteBlocks_(sheet, blocks);
    if (seen.size) {
      try {
        SpreadsheetApp.flush();
      } catch (error) {
        results.forEach(result => { if (!result.error) result.error = String(error.message || error); });
      }
    }
    results.forEach(result => { result.ok = !result.error; });
    const response = {ok:results.every(result => result.ok), sheetName:sheet.getName(), results:results};
    if (payload.refreshDisplays) {
      try {
        response.displayRefresh = scoringReadSavedDisplays_(sheet, cfg.displayCols, results);
      } catch (error) {
        response.displayRefresh = {error:String(error.message || error)};
      }
    }
    return response;
  } finally {
    lock.releaseLock();
  }
}

/** 行内で実際に指定されたセルだけを、横方向の連続範囲に分ける。 */
function scoringRowBlocks_(edit, scores, outputs, result, policy) {
  if (!Array.isArray(edit.scores) || edit.scores.length !== scores.length) {
    throw new Error('得点の枠数が採点設定と一致しません。');
  }
  const cells = [];
  scores.forEach(function(col, i) {
    if (!col) return;
    const value = scoringParseScore_(edit.scores[i], i, policy[i]);
    if (value != null) cells.push({col, value});
  });
  outputs.forEach(function(col, i) {
    if (!col) return;
    const output = Array.isArray(edit.ruleOutputs) ? edit.ruleOutputs[i] : null;
    const value = output == null && i === 0 ? edit.comment : output;
    if (value == null) return;
    const literal = String(value);
    cells.push({col:col, value:literal.startsWith('=') ? "'" + literal : literal});
  });
  cells.sort((a,b) => a.col - b.col);
  const blocks = [];
  let block;
  for (const cell of cells) {
    if (!block || cell.col !== block.col + block.values.length) {
      block = {col:cell.col, row:edit.rowNumber, values:[], result:result};
      blocks.push(block);
    }
    block.values.push(cell.value);
  }
  return blocks;
}

/** 同じ列・幅の連続行をまとめ、失敗した範囲だけを行単位で再実行する。 */
function scoringWriteBlocks_(sheet, blocks) {
  blocks.sort((a,b) => a.col - b.col || a.values.length - b.values.length || a.row - b.row);
  function write(group) {
    const first = group[0];
    sheet.getRange(first.row, first.col, group.length, first.values.length)
      .setValues(group.map(block => block.values));
  }
  for (let i = 0; i < blocks.length;) {
    const first = blocks[i];
    let end = i + 1;
    while (end < blocks.length && blocks[end].row === blocks[end-1].row + 1 &&
           blocks[end].col === first.col && blocks[end].values.length === first.values.length) end++;
    const group = blocks.slice(i, end);
    try {
      write(group);
    } catch (error) {
      if (group.length === 1) first.result.error = String(error.message || error);
      else for (const block of group) {
        try { write([block]); }
        catch (rowError) { block.result.error = String(rowError.message || rowError); }
      }
    }
    i = end;
  }
}

function scoringConsecutiveRanges_(numbers) {
  const ranges = [];
  for (const number of Array.from(new Set(numbers)).sort((a,b) => a-b)) {
    const last = ranges[ranges.length-1];
    if (last && number === last.start + last.length) last.length++;
    else ranges.push({start:number, length:1});
  }
  return ranges;
}

/** 成功した行と表示対象列の交点だけを読み、重複を含め設定順で返す。 */
function scoringReadSavedDisplays_(sheet, displayCols, results) {
  const columns = displayCols.filter(Boolean);
  const indices = columns.map(colA1ToIndex_);
  const columnRanges = scoringConsecutiveRanges_(indices);
  const rowRanges = scoringConsecutiveRanges_(results.filter(result => result.ok).map(result => result.rowNumber));
  const rows = [];
  for (const range of rowRanges) {
    const cells = Array.from({length:range.length}, () => new Map());
    for (const cols of columnRanges) {
      const values = sheet.getRange(range.start, cols.start, range.length, cols.length).getValues();
      values.forEach((row,i) => row.forEach((value,j) => cells[i].set(cols.start+j, toClientCellValue_(value))));
    }
    cells.forEach((row,i) => rows.push({rowNumber:range.start+i, displays:indices.map(col => row.get(col))}));
  }
  return {columns:columns, rows:rows};
}

// 採点テンプレートの読込・編集・検査
function scoringGetRuleTemplates() {
  return withScoringTemplateLock_(scoringTableTemplateList_);
}
function scoringGetRules(params) {
  return withScoringTemplateLock_(function (ss) {
    return scoringTableRules_(ss, params);
  });
}
function scoringExportTemplatePack() {
  return withScoringTemplateLock_(scoringBuildTemplatePack_);
}
function scoringBuildTemplatePack_(ss) {
  return {
    meta: { type: 'turret-grading-template-pack', version: 2 },
    templates: scoringReadTemplateTable_(ss).templates
  };
}
function scoringEnsureRuleSheets() {
  return withScoringTemplateLock_(function (ss) {
    scoringEnsureTemplateTable_(ss);
    return { ok: true };
  });
}
function scoringImportTemplatePack(payload) {
  return withScoringTemplateLock_(function (ss) {
    scoringAssertTemplatePackV2_(payload);
    const current = scoringReadTemplateTable_(ss),
      incoming = scoringNormalizeTemplates_(payload.templates);
    const names = new Set(
      current.templates.map(function (t) {
        return t.name;
      })
    );
    incoming.forEach(function (t) {
      if (names.has(t.name)) throw new Error('同名のテンプレートがあります: ' + t.name);
    });
    scoringWriteTemplateTable_(ss, current.templates.concat(incoming), current.revision);
    return {
      ok: true,
      imported: {
        templates: incoming.length,
        rules: incoming.reduce(function (n, t) {
          return n + t.rules.length;
        }, 0)
      }
    };
  });
}
// ルールは13列の表、入力制限は設定用ブックとテンプレート名ごとの内部設定に保存する。
function scoringTemplateHeaders_() {
  return [
    'テンプレート名',
    '枠1',
    '枠2',
    '枠3',
    '枠4',
    '枠5',
    '出力1',
    '出力2',
    '出力3',
    '出力1を表示',
    '出力2を表示',
    '出力3を表示',
    '使用する'
  ];
}
function scoringTemplateHeaderNotes_() {
  return ['同じ名前の行が1つのテンプレートです。名前変更・複製は編集画面で行うと入力制限も引き継ぎます。']
    .concat(
      [1, 2, 3, 4, 5].map(function (i) {
        return (
          '枠' +
          i +
          'の条件。空欄は条件なし。数値の一致、>、>=、<、<= が使えます。各枠をすべて満たす行が一致します。点数未入力は0と区別し、数値条件には一致しません。入力制限は編集画面で設定します。'
        );
      })
    )
    .concat(
      [1, 2, 3].map(function (i) {
        return (
          '出力' +
          i +
          'の文言。上から最初に一致する空欄でない文言を採用します。空欄ならその出力だけ次の行へ進み、0は文言として出力します。該当なしは空欄です。{枠1}〜{枠5}、{合計}が使えます。'
        );
      })
    )
    .concat(
      [1, 2, 3].map(function (i) {
        return (
          '出力' +
          i +
          'を採点画面の条件一覧に表示するか。空欄・1・はいは表示、0・いいえは非表示。非表示でも出力の生成と保存は行います。'
        );
      })
    )
    .concat(['この行を使うか。空欄・1・はいは使用、0・いいえは不使用。不使用の行は採点に使いません。']);
}
function scoringTemplateOldFormatError_() {
  return new Error(
    '採点テンプレは旧形式、またはヘッダ構成が異なります。元のシートと設定JSONをバックアップした後、採点テンプレシートを別名で保管し、新しい13列の表を作り直してください。旧パックはバージョン2の形式で作り直してください。自動変換は行いません。'
  );
}
function scoringAssertTemplatePackV2_(payload) {
  if (
    !payload ||
    !payload.meta ||
    payload.meta.type !== 'turret-grading-template-pack' ||
    payload.meta.version !== 2
  )
    throw new Error(
      '採点テンプレパックはバージョン2を指定してください。旧形式は取り込めません。元のJSONをバックアップし、入力制限と出力別表示を含むバージョン2で作り直してください。'
    );
  if (!Array.isArray(payload.templates)) throw new Error('採点テンプレートを配列で指定してください。');
  payload.templates.forEach(function (t) {
    if (!t || !Array.isArray(t.scorePolicy))
      throw new Error('バージョン2の各テンプレートには枠1〜5の入力制限を含めてください。');
    if (
      !Array.isArray(t.rules) ||
      t.rules.some(function (r) {
        return !r || !Array.isArray(r.outputVisible);
      })
    )
      throw new Error('バージョン2の各ルールには出力1〜3の表示設定を含めてください。');
  });
}
function scoringParseCondition_(value) {
  const text = String(value == null ? '' : value)
    .trim()
    .replace(/^=</, '<=')
    .replace(/^=>/, '>=');
  if (!text) return { op: 'any' };
  const match = text.match(/^(>=|<=|>|<|=)?\s*(-?(?:\d+(?:\.\d*)?|\.\d+))$/);
  if (!match || !Number.isFinite(Number(match[2])))
    throw new Error('条件は数値、>1、>=2、<3、<=2 の形式で入力してください: ' + text);
  return { op: match[1] || '=', value: Number(match[2]) };
}
function scoringConditionMatches_(condition, value) {
  if (condition.op === 'any') return true;
  if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) return false;
  const n = Number(value),
    v = condition.value;
  return condition.op === '='
    ? n === v
    : condition.op === '>'
      ? n > v
      : condition.op === '>='
        ? n >= v
        : condition.op === '<'
          ? n < v
          : n <= v;
}
function scoringTemplateText_(text, scores) {
  return String(text).replace(/\{(枠[1-5]|合計)\}/g, function (_, key) {
    if (key === '合計')
      return String(
        scores.reduce(function (sum, v) {
          return sum + (v != null && String(v).trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : 0);
        }, 0)
      );
    const value = scores[Number(key.slice(1)) - 1];
    return value == null ? '' : String(value);
  });
}
function scoringTemplateFlag_(value, label) {
  if (value == null || String(value).trim() === '') return true;
  if (value === true || /^(1|true|はい)$/i.test(String(value).trim())) return true;
  if (value === false || /^(0|false|いいえ)$/i.test(String(value).trim())) return false;
  throw new Error(label + ' は 1（はい）または 0（いいえ）で入力してください。');
}
function scoringNormalizeScorePolicy_(policy, name) {
  if (policy === undefined)
    return Array.from({ length: 5 }, function () {
      return { mode: 'any' };
    });
  if (!Array.isArray(policy) || policy.length !== 5)
    throw new Error(name + ': 枠1〜5の入力制限を5件で指定してください。');
  return policy.map(function (p, i) {
    const label = name + ': 枠' + (i + 1) + 'の入力制限';
    if (!p || typeof p !== 'object' || Array.isArray(p) || !['any', 'list'].includes(p.mode))
      throw new Error(label + 'は任意の数値または数値一覧で指定してください。');
    if (p.mode === 'any') return { mode: 'any' };
    if (!Array.isArray(p.values) || !p.values.length || p.values.length > 20)
      throw new Error(label + 'の点数は1〜20種類で指定してください。');
    const values = p.values.map(function (v) {
      if (typeof v !== 'number' || !Number.isFinite(v))
        throw new Error(label + 'には有限の数値を指定してください。');
      return v;
    });
    if (new Set(values).size !== values.length) throw new Error(label + 'の点数が重複しています。');
    return {
      mode: 'list',
      values: values.sort(function (a, b) {
        return a - b;
      })
    };
  });
}
function scoringNormalizeTemplates_(templates) {
  if (!Array.isArray(templates) || templates.length > 100)
    throw new Error('テンプレートは100件以内で指定してください。');
  const names = new Set();
  let totalRules = 0;
  return templates.map(function (t) {
    if (!t || !String(t.name || '').trim()) throw new Error('テンプレート名が空欄です。');
    if (Object.prototype.hasOwnProperty.call(t, 'domains')) throw scoringTemplateOldFormatError_();
    const name = String(t.name).trim();
    if (name.length > 100 || names.has(name)) throw new Error('テンプレート名が重複、または長すぎます: ' + name);
    names.add(name);
    const scorePolicy = scoringNormalizeScorePolicy_(t.scorePolicy, name);
    if (!Array.isArray(t.rules) || t.rules.length > 500)
      throw new Error(name + ': ルールは500行以内で指定してください。');
    totalRules += t.rules.length;
    if (totalRules > 2000) throw new Error('表全体のルールは2000行以内で指定してください。');
    const rules = t.rules
      .map(function (r, i) {
        if (
          !r ||
          !Array.isArray(r.conditions) ||
          r.conditions.length !== 5 ||
          !Array.isArray(r.outputs) ||
          r.outputs.length !== 3
        )
          throw new Error(name + ': ルール' + (i + 1) + 'は枠5列・出力3列で指定してください。');
        if (Object.prototype.hasOwnProperty.call(r, 'visible')) throw scoringTemplateOldFormatError_();
        const conditions = r.conditions.map(function (v) {
          const text = String(v == null ? '' : v).trim();
          if (text.length > 100) throw new Error('条件は100文字以内で入力してください。');
          return text;
        });
        const outputs = r.outputs.map(function (v) {
          const text = String(v == null ? '' : v);
          if (text.length > 10000) throw new Error('出力は10000文字以内で入力してください。');
          return text;
        });
        const flags = r.outputVisible === undefined ? [true, true, true] : r.outputVisible;
        if (!Array.isArray(flags) || flags.length !== 3)
          throw new Error(name + ': 出力1〜3の表示設定を3件で指定してください。');
        return {
          conditions: conditions,
          outputs: outputs,
          outputVisible: flags.map(function (v, o) {
            return scoringTemplateFlag_(v, '出力' + (o + 1) + 'を表示');
          }),
          enabled: scoringTemplateFlag_(r.enabled, '使用する'),
          sheetRow: Number.isInteger(r.sheetRow) && r.sheetRow >= 2 ? r.sheetRow : null
        };
      })
      .filter(function (r) {
        return (
          r.conditions.some(Boolean) ||
          r.outputs.some(function (v) {
            return v !== '';
          })
        );
      });
    return { name: name, scorePolicy: scorePolicy, rules: rules };
  });
}
// 連結文字の衝突を避けるため、ブックIDと名前をそれぞれJSON化してハッシュにする。
function scoringTemplatePolicyPrefix_(ss) {
  return 'TURRET_TEMPLATE_POLICY_V2_' + scoringTemplateDigest_(ss.getId()) + '_';
}
function scoringTemplatePolicyKey_(prefix, name) {
  return prefix + scoringTemplateDigest_(name);
}
function scoringTemplateRecoveryKey_(ss) {
  return 'TURRET_TEMPLATE_RECOVERY_V2_' + scoringTemplateDigest_(ss.getId());
}
function scoringTemplatePolicySnapshot_(ss) {
  const prefix = scoringTemplatePolicyPrefix_(ss),
    all = PropertiesService.getScriptProperties().getProperties(),
    values = {};
  Object.keys(all)
    .filter(function (k) {
      return k.indexOf(prefix) === 0;
    })
    .sort()
    .forEach(function (k) {
      values[k] = all[k];
    });
  return values;
}
function scoringReadTemplatePolicies_(prefix, raw, names) {
  const policies = new Map();
  Object.keys(raw).forEach(function (key) {
    let record;
    try {
      record = JSON.parse(raw[key]);
    } catch (e) {
      throw new Error('採点テンプレの入力制限を読み取れません。設定JSONと内部設定を確認してください。');
    }
    if (
      !record ||
      typeof record.name !== 'string' ||
      !Array.isArray(record.scorePolicy) ||
      key !== scoringTemplatePolicyKey_(prefix, record.name)
    )
      throw new Error('採点テンプレの入力制限と名前が一致しません。設定JSONと内部設定を確認してください。');
    const policy = scoringNormalizeScorePolicy_(record.scorePolicy, record.name);
    if (
      !names.has(record.name) &&
      policy.some(function (p) {
        return p.mode === 'list';
      })
    )
      throw new Error(
        '入力制限があるテンプレート「' +
          record.name +
          '」がシートにありません。シートで改名・削除した場合は元の名前に戻し、編集画面で名前変更・削除してください。入力制限を別の名前へ自動で引き継ぐことはできません。'
      );
    if (names.has(record.name)) policies.set(record.name, policy);
  });
  return policies;
}
function scoringReadTemplateTable_(ss, allowInProgress) {
  const sheet = ss.getSheetByName('採点テンプレ'),
    headers = scoringTemplateHeaders_();
  const recovery = PropertiesService.getScriptProperties().getProperty(scoringTemplateRecoveryKey_(ss));
  if (recovery && allowInProgress !== true)
    throw new Error(
      '採点テンプレの保存処理中、または復旧が未完了です。保存終了後に再試行してください。表示が続く場合は管理者がREADME「テンプレ保存が中断したとき」の手順で表と点数制限を照合してください。' +
        recovery
    );
  const rawValues =
    sheet && sheet.getLastRow()
      ? sheet
          .getRange(1, 1, sheet.getLastRow(), Math.max(headers.length, sheet.getLastColumn()))
          .getDisplayValues()
      : [];
  if (
    rawValues.length &&
    (rawValues[0].slice(0, 13).join('\t') !== headers.join('\t') ||
      rawValues.some(function (r) {
        return r.slice(13).some(function (v) {
          return String(v).trim() !== '';
        });
      }))
  )
    throw scoringTemplateOldFormatError_();
  const values = rawValues.map(function (row) {
      return row.slice(0, 13);
    }),
    templates = [],
    byName = new Map();
  values.slice(1).forEach(function (row, index) {
    if (
      !row.some(function (v) {
        return String(v).trim() !== '';
      })
    )
      return;
    const name = String(row[0] || '').trim();
    if (!name) throw new Error('採点テンプレ ' + (index + 2) + '行: テンプレート名が空欄です。');
    if (!byName.has(name)) {
      const t = { name: name, rules: [] };
      byName.set(name, t);
      templates.push(t);
    }
    if (
      row.slice(1, 9).some(function (v) {
        return v !== '';
      })
    )
      byName
        .get(name)
        .rules.push({
          conditions: row.slice(1, 6),
          outputs: row.slice(6, 9),
          outputVisible: row.slice(9, 12),
          enabled: row[12],
          sheetRow: index + 2
        });
  });
  const rawPolicies = scoringTemplatePolicySnapshot_(ss),
    policies = scoringReadTemplatePolicies_(scoringTemplatePolicyPrefix_(ss), rawPolicies, new Set(byName.keys()));
  templates.forEach(function (t) {
    t.scorePolicy = policies.get(t.name);
  });
  return {
    templates: scoringNormalizeTemplates_(templates),
    revision: scoringTemplateDigest_([ss.getId(), values, rawPolicies]),
    url:
      'https://docs.google.com/spreadsheets/d/' +
      ss.getId() +
      '/edit' +
      (sheet ? '#gid=' + sheet.getSheetId() : '')
  };
}
function scoringEnsureTemplateTable_(ss, allowInProgress) {
  // 既存の旧形式を変更しない。初期化にも読込みと同じ安全検査を適用する。
  scoringReadTemplateTable_(ss, allowInProgress);
  let sheet = ss.getSheetByName('採点テンプレ');
  if (!sheet) sheet = ss.insertSheet('採点テンプレ');
  if (sheet.getMaxColumns() < 13) sheet.insertColumnsAfter(sheet.getMaxColumns(), 13 - sheet.getMaxColumns());
  if (!sheet.getLastRow()) {
    sheet.getRange(1, 1, sheet.getMaxRows(), 13).setNumberFormat('@');
    sheet
      .getRange(1, 1, 1, 13)
      .setValues([scoringTemplateHeaders_()])
      .setFontWeight('bold')
      .setBackground('#e7f0ea');
    sheet.setFrozenRows(1);
    sheet.setColumnWidths(1, 1, 180);
    sheet.setColumnWidths(2, 5, 80);
    sheet.setColumnWidths(7, 3, 240);
    sheet.setColumnWidths(10, 4, 125);
    sheet.getRange(1, 1, sheet.getMaxRows(), 13).setWrap(true);
  }
  sheet.getRange(1, 1, 1, 13).setNotes([scoringTemplateHeaderNotes_()]);
  return sheet;
}
function scoringGetTemplateTable() {
  return withScoringTemplateLock_(scoringReadTemplateTable_);
}
function scoringTemplatePolicyValues_(ss, templates) {
  const values = {},
    props = PropertiesService.getScriptProperties(),
    all = props.getProperties(),
    prefix = scoringTemplatePolicyPrefix_(ss);
  templates.forEach(function (t) {
    const key = scoringTemplatePolicyKey_(prefix, t.name),
      value = JSON.stringify({ name: t.name, scorePolicy: t.scorePolicy });
    if (scoringTemplateUtf8Bytes_(value) > 8000)
      throw new Error(t.name + ': 入力制限は8,000バイト以内にしてください。');
    values[key] = value;
  });
  const bytes =
    Object.keys(all)
      .filter(function (k) {
        return k.indexOf(prefix) !== 0;
      })
      .reduce(function (n, k) {
        return n + scoringTemplateUtf8Bytes_(k) + scoringTemplateUtf8Bytes_(all[k]);
      }, 0) +
    Object.keys(values).reduce(function (n, k) {
      return n + scoringTemplateUtf8Bytes_(k) + scoringTemplateUtf8Bytes_(values[k]);
    }, 0);
  // 改名時は新旧のキーが一時的に併存するため、その最大容量も確認する。
  const peak =
    Object.keys(all).reduce(function (n, k) {
      return n + scoringTemplateUtf8Bytes_(k) + scoringTemplateUtf8Bytes_(all[k]);
    }, 0) +
    Object.keys(values).reduce(function (n, k) {
      return (
        n +
        (Object.prototype.hasOwnProperty.call(all, k)
          ? Math.max(0, scoringTemplateUtf8Bytes_(values[k]) - scoringTemplateUtf8Bytes_(all[k]))
          : scoringTemplateUtf8Bytes_(k) + scoringTemplateUtf8Bytes_(values[k]))
      );
    }, 0);
  if (Math.max(bytes, peak) > 450000)
    throw new Error(
      '内部設定の容量が不足しています。不要なテンプレートや設定をバックアップして整理してください（450,000バイト以内）。'
    );
  return values;
}
function scoringReplaceTemplatePolicies_(ss, values) {
  const props = PropertiesService.getScriptProperties(),
    current = scoringTemplatePolicySnapshot_(ss);
  Object.keys(values).forEach(function (k) {
    if (current[k] !== values[k]) props.setProperty(k, values[k]);
  });
  Object.keys(current).forEach(function (k) {
    if (!Object.prototype.hasOwnProperty.call(values, k)) props.deleteProperty(k);
  });
  const stored = scoringTemplatePolicySnapshot_(ss),
    ordered = {};
  Object.keys(values)
    .sort()
    .forEach(function (k) {
      ordered[k] = values[k];
    });
  if (scoringTemplateDigest_(stored) !== scoringTemplateDigest_(ordered))
    throw new Error('採点テンプレの入力制限の保存を確認できません。');
}
function scoringTemplateSnapshot_(ss) {
  const sheet = ss.getSheetByName('採点テンプレ');
  const range = sheet && sheet.getDataRange();
  return {
    exists: !!sheet,
    values: range ? range.getValues() : [],
    formulas: range ? range.getFormulas() : [],
    policies: scoringTemplatePolicySnapshot_(ss)
  };
}
function scoringClearTemplateWriteMarker_(ss) {
  const props = PropertiesService.getScriptProperties(),
    key = scoringTemplateRecoveryKey_(ss);
  props.deleteProperty(key);
  if (props.getProperty(key) !== null) throw new Error('採点テンプレの保存中マーカーを解除できません。');
}
function scoringRestoreTemplateSnapshot_(ss, snapshot, revision) {
  // 書込み前に失敗した場合は、変更されていない保存先へ復元を書き込まない。
  try {
    if (scoringReadTemplateTable_(ss, true).revision === revision) {
      scoringClearTemplateWriteMarker_(ss);
      return;
    }
  } catch (readError) {}
  const failures = [];
  try {
    let sheet = ss.getSheetByName('採点テンプレ');
    if (!snapshot.exists) {
      if (sheet) ss.deleteSheet(sheet);
    } else {
      if (!sheet) sheet = ss.insertSheet('採点テンプレ');
      const height = Math.max(snapshot.values.length, sheet.getLastRow(), 1),
        width = Math.max(snapshot.values[0] ? snapshot.values[0].length : 0, sheet.getLastColumn(), 13);
      const rows = Array.from({ length: height }, function (_, r) {
        return Array.from({ length: width }, function (_, c) {
          if (snapshot.formulas[r] && snapshot.formulas[r][c]) return snapshot.formulas[r][c];
          return snapshot.values[r] && snapshot.values[r][c] != null
            ? scoringTemplateLiteral_(snapshot.values[r][c])
            : '';
        });
      });
      if (sheet.getMaxRows() < height) sheet.insertRowsAfter(sheet.getMaxRows(), height - sheet.getMaxRows());
      sheet.getRange(1, 1, height, width).setValues(rows);
    }
  } catch (e) {
    failures.push(String(e));
  }
  try {
    scoringReplaceTemplatePolicies_(ss, snapshot.policies);
  } catch (e) {
    failures.push(String(e));
  }
  if (failures.length) throw new Error(failures.join('\n'));
  if (scoringReadTemplateTable_(ss, true).revision !== revision)
    throw new Error('採点テンプレートの復元値が一致しません。');
  scoringClearTemplateWriteMarker_(ss);
}
function scoringTemplateComparable_(templates) {
  return templates.map(function (t) {
    return {
      name: t.name,
      scorePolicy: t.scorePolicy,
      rules: t.rules.map(function (r) {
        return {
          conditions: r.conditions,
          outputs: r.outputs,
          outputVisible: r.outputVisible,
          enabled: r.enabled
        };
      })
    };
  });
}
function scoringWriteTemplateTable_(ss, templates, revision) {
  const normalized = scoringNormalizeTemplates_(templates),
    validation = scoringValidateTemplateTable_({ templates: normalized });
  const errors = validation.issues.filter(function (i) {
    return i.severity === 'error';
  });
  if (errors.length)
    throw new Error(
      errors
        .slice(0, 5)
        .map(function (i) {
          return i.message;
        })
        .join('\n')
    );
  const current = scoringReadTemplateTable_(ss);
  if (typeof revision !== 'string' || revision !== current.revision)
    throw new Error('シートが変更されています。入力制限も含めて編集内容をコピーしてから再読込してください。');
  const policyValues = scoringTemplatePolicyValues_(ss, normalized),
    snapshot = scoringTemplateSnapshot_(ss),
    rows = [scoringTemplateHeaders_()];
  normalized.forEach(function (t) {
    const rules = t.rules.length
      ? t.rules
      : [
          {
            conditions: ['', '', '', '', ''],
            outputs: ['', '', ''],
            enabled: true,
            outputVisible: [true, true, true]
          }
        ];
    rules.forEach(function (r) {
      rows.push(
        [t.name].concat(
          r.conditions,
          r.outputs,
          r.outputVisible.map(function (v) {
            return v ? '1' : '0';
          }),
          [r.enabled ? '1' : '0']
        )
      );
    });
  });
  // 検査中に表が直接編集されていた場合は書き込まない。
  if (scoringReadTemplateTable_(ss).revision !== current.revision)
    throw new Error('シートが変更されています。編集内容をコピーしてから再読込してください。');
  let writeAttempted = false;
  try {
    // 両保存先の変更中は別リクエストの採点を止め、中断時にも安全側で停止する。
    const props = PropertiesService.getScriptProperties(),
      markerKey = scoringTemplateRecoveryKey_(ss),
      marker = '保存処理中です。完了しない場合はシートと入力制限をバックアップから確認してください。';
    props.setProperty(markerKey, marker);
    if (props.getProperty(markerKey) !== marker) throw new Error('採点テンプレの保存中マーカーを確認できません。');
    if (scoringReadTemplateTable_(ss, true).revision !== current.revision)
      throw new Error('シートが変更されています。編集内容をコピーしてから再読込してください。');
    writeAttempted = true;
    const sheet = scoringEnsureTemplateTable_(ss, true),
      oldRows = sheet.getLastRow();
    if (sheet.getMaxRows() < rows.length)
      sheet.insertRowsAfter(sheet.getMaxRows(), rows.length - sheet.getMaxRows());
    // 末尾の消去も一度の書込みに含める。書込み後に表と入力制限の両方を検証する。
    while (rows.length < oldRows) rows.push(Array(13).fill(''));
    sheet
      .getRange(1, 1, rows.length, 13)
      .setNumberFormat('@')
      .setValues(
        rows.map(function (row) {
          return row.map(scoringTemplateLiteral_);
        })
      );
    sheet.setFrozenRows(1);
    scoringReplaceTemplatePolicies_(ss, policyValues);
    SpreadsheetApp.flush();
    const saved = scoringReadTemplateTable_(ss, true);
    if (
      scoringTemplateDigest_(scoringTemplateComparable_(saved.templates)) !==
      scoringTemplateDigest_(scoringTemplateComparable_(normalized))
    )
      throw new Error('採点テンプレの保存結果が一致しません。');
    scoringClearTemplateWriteMarker_(ss);
    return saved;
  } catch (error) {
    try {
      if (writeAttempted) scoringRestoreTemplateSnapshot_(ss, snapshot, current.revision);
      else scoringClearTemplateWriteMarker_(ss);
    } catch (restoreError) {
      const detail = String(error) + '\n' + String(restoreError);
      try {
        PropertiesService.getScriptProperties().setProperty(
          scoringTemplateRecoveryKey_(ss),
          detail.slice(0, 1000)
        );
      } catch (markerError) {
        Logger.log(markerError);
      }
      throw new Error(
        '採点テンプレの保存に失敗し、復旧も完了していません。シートと入力制限をバックアップから確認してください。' +
          detail
      );
    }
    throw error;
  }
}
function scoringSaveTemplateTable(payload) {
  return withScoringTemplateLock_(function (ss) {
    return scoringWriteTemplateTable_(ss, payload && payload.templates, payload && payload.revision);
  });
}
function scoringValidateTemplateTable(payload) {
  return scoringValidateTemplateTable_(payload);
}
// 各枠を有限集合または数値区間として扱い、全組合せを作らずに重複を調べる。
function scoringConditionDomain_(policy, condition) {
  if (policy.mode === 'list')
    return {
      values: policy.values.filter(function (v) {
        return scoringConditionMatches_(condition, v);
      })
    };
  const d = { low: -Infinity, high: Infinity, lowClosed: false, highClosed: false, blank: condition.op === 'any' };
  if (['=', '>', '>='].includes(condition.op)) {
    d.low = condition.value;
    d.lowClosed = condition.op !== '>';
  }
  if (['=', '<', '<='].includes(condition.op)) {
    d.high = condition.value;
    d.highClosed = condition.op !== '<';
  }
  return d;
}
function scoringDomainContains_(domain, value) {
  if (domain.values) return domain.values.indexOf(value) >= 0;
  if (value === null) return domain.blank;
  return (
    (value > domain.low || (value === domain.low && domain.lowClosed)) &&
    (value < domain.high || (value === domain.high && domain.highClosed))
  );
}
function scoringDomainIntersection_(a, b) {
  if (a.values || b.values) {
    const finite = a.values ? a : b,
      other = a.values ? b : a;
    return {
      values: finite.values.filter(function (v) {
        return scoringDomainContains_(other, v);
      })
    };
  }
  const low = Math.max(a.low, b.low),
    high = Math.min(a.high, b.high);
  return {
    low: low,
    high: high,
    lowClosed: (a.low !== low || a.lowClosed) && (b.low !== low || b.lowClosed),
    highClosed: (a.high !== high || a.highClosed) && (b.high !== high || b.highClosed),
    blank: a.blank && b.blank
  };
}
function scoringDomainExample_(domain) {
  if (domain.values) return domain.values.length ? domain.values[0] : undefined;
  if (domain.low > domain.high || (domain.low === domain.high && !(domain.lowClosed && domain.highClosed)))
    return domain.blank ? null : undefined;
  if (Number.isFinite(domain.low) && domain.lowClosed) return domain.low;
  if (Number.isFinite(domain.high) && domain.highClosed) return domain.high;
  if (domain.low === -Infinity && domain.high === Infinity) return 0;
  if (domain.low === -Infinity) {
    const candidate = domain.high - Math.max(1, Math.abs(domain.high) * Number.EPSILON);
    return Number.isFinite(candidate) && scoringDomainContains_(domain, candidate) ? candidate : undefined;
  }
  if (domain.high === Infinity) {
    const candidate = domain.low + Math.max(1, Math.abs(domain.low) * Number.EPSILON);
    return Number.isFinite(candidate) && scoringDomainContains_(domain, candidate) ? candidate : undefined;
  }
  const candidate = domain.low / 2 + domain.high / 2;
  return scoringDomainContains_(domain, candidate) ? candidate : undefined;
}
function scoringDomainSubset_(a, b) {
  if (a.values)
    return a.values.every(function (v) {
      return scoringDomainContains_(b, v);
    });
  if (b.values)
    return a.low === a.high && a.lowClosed && a.highClosed && !a.blank && scoringDomainContains_(b, a.low);
  return (
    (!a.blank || b.blank) &&
    (a.low > b.low || (a.low === b.low && (!a.lowClosed || b.lowClosed))) &&
    (a.high < b.high || (a.high === b.high && (!a.highClosed || b.highClosed)))
  );
}
function scoringValidateTemplateTable_(payload) {
  const templates = scoringNormalizeTemplates_(payload && payload.templates),
    issues = [];
  let complete = true;
  templates.forEach(function (t) {
    const active = [],
      usedOutputs = new Set(),
      finite = t.scorePolicy.every(function (p) {
        return p.mode === 'list';
      });
    function issue(code, severity, r, output, message, extra) {
      issues.push(
        Object.assign(
          {
            code: code,
            severity: severity,
            template: t.name,
            rule: r ? r.index + 1 : null,
            sheetRow: r ? r.rule.sheetRow : null,
            output: output,
            message: t.name + ': ' + message
          },
          extra || {}
        )
      );
    }
    t.rules.forEach(function (rule, index) {
      if (!rule.enabled) return;
      const r = { rule: rule, index: index, sets: [], conditions: [] };
      let invalid = false;
      rule.conditions.forEach(function (cell, i) {
        try {
          r.conditions.push(scoringParseCondition_(cell));
        } catch (e) {
          invalid = true;
          issue('syntax', 'error', r, null, 'ルール' + (index + 1) + ' 枠' + (i + 1) + ' ' + e.message);
        }
      });
      rule.outputs.forEach(function (v, i) {
        if (v !== '') usedOutputs.add(i);
      });
      if (invalid) return;
      r.sets = t.scorePolicy.map(function (policy, i) {
        return scoringConditionDomain_(policy, r.conditions[i]);
      });
      if (
        r.sets.some(function (s) {
          return scoringDomainExample_(s) === undefined;
        })
      ) {
        issue('impossible', 'warning', r, null, 'ルール' + (index + 1) + 'は設定した点数では成立しません。');
        return;
      }
      if (
        !rule.outputs.some(function (v) {
          return v !== '';
        })
      )
        issue('no-output', 'warning', r, null, 'ルール' + (index + 1) + 'には出力がありません。');
      active.push(r);
    });
    let overlapCount = 0;
    const shadowed = new Set();
    for (let i = 0; i < active.length; i++)
      for (let j = i + 1; j < active.length; j++) {
        const a = active[i],
          b = active[j],
          examples = a.sets.map(function (s, k) {
            return scoringDomainExample_(scoringDomainIntersection_(s, b.sets[k]));
          });
        if (
          examples.some(function (v) {
            return v === undefined;
          })
        )
          continue;
        const covered =
          !finite &&
          b.sets.every(function (s, k) {
            return scoringDomainSubset_(s, a.sets[k]);
          });
        for (let o = 0; o < 3; o++)
          if (a.rule.outputs[o] !== '' && b.rule.outputs[o] !== '') {
            if (overlapCount++ < 200)
              issue(
                'overlap',
                'warning',
                b,
                o + 1,
                'ルール' +
                  (a.index + 1) +
                  'と' +
                  (b.index + 1) +
                  'の出力' +
                  (o + 1) +
                  'が重複します。上の行を優先します。',
                { otherRule: a.index + 1, otherSheetRow: a.rule.sheetRow, example: examples }
              );
            if (covered && !shadowed.has(b.index + ':' + o)) {
              shadowed.add(b.index + ':' + o);
              issue(
                'unreachable',
                'warning',
                b,
                o + 1,
                'ルール' +
                  (b.index + 1) +
                  'の出力' +
                  (o + 1) +
                  'は上のルール' +
                  (a.index + 1) +
                  'に覆われ、一度も使われません。'
              );
            }
          }
      }
    if (overlapCount > 200)
      issue('issue-limit', 'warning', null, null, '重複の表示は最初の200件です（全' + overlapCount + '件）。');
    if (!finite) {
      complete = false;
      issue(
        'non-exhaustive',
        'warning',
        null,
        null,
        '任意の数値を使う枠があるため、書式・条件区間の重複・単一の上位行による被覆のみを確認しました。条件漏れや複数行による被覆の網羅性は保証しません。'
      );
      return;
    }
    const domains = t.scorePolicy.map(function (p) {
        return p.values;
      }),
      count = domains.reduce(function (n, d) {
        return n * d.length;
      }, 1);
    if (count > 50000 || count * Math.max(active.length, 1) > 5000000) {
      complete = false;
      issue(
        'analysis-limit',
        'warning',
        null,
        null,
        '組合せが多いため、条件漏れと到達不能の全件検査を省略しました。点数の種類かルール数を減らしてください。'
      );
      return;
    }
    const wins = new Set(),
      gaps = {},
      scores = [];
    function visit(slot) {
      if (slot < 5) {
        domains[slot].forEach(function (v) {
          scores[slot] = v;
          visit(slot + 1);
        });
        return;
      }
      const matched = [false, false, false];
      active.forEach(function (r) {
        if (
          !r.sets.every(function (s, i) {
            return scoringDomainContains_(s, scores[i]);
          })
        )
          return;
        for (let o = 0; o < 3; o++)
          if (!matched[o] && r.rule.outputs[o] !== '') {
            matched[o] = true;
            wins.add(r.index + ':' + o);
          }
      });
      usedOutputs.forEach(function (o) {
        if (!matched[o] && !gaps[o]) gaps[o] = scores.slice();
      });
    }
    visit(0);
    active.forEach(function (r) {
      r.rule.outputs.forEach(function (v, o) {
        if (v !== '' && !wins.has(r.index + ':' + o))
          issue(
            'unreachable',
            'warning',
            r,
            o + 1,
            'ルール' + (r.index + 1) + 'の出力' + (o + 1) + 'は上のルールに覆われ、一度も使われません。'
          );
      });
    });
    Object.keys(gaps).forEach(function (o) {
      issue(
        'gap',
        'warning',
        null,
        Number(o) + 1,
        '出力' + (Number(o) + 1) + 'に当てはまるルールがない点数の組合せがあります。',
        { example: gaps[o] }
      );
    });
  });
  return {
    ok: !issues.some(function (i) {
      return i.severity === 'error';
    }),
    complete: complete,
    issues: issues
  };
}
function scoringParseScore_(value, index, policy) {
  if (value == null || (typeof value === 'string' && !value.trim())) return null;
  if (!['number', 'string'].includes(typeof value) ||
      !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(String(value).trim()) ||
      !Number.isFinite(Number(value))) {
    throw new Error('枠' + (index + 1) + 'には有限の数値を入力してください。');
  }
  const score = Number(value);
  if (policy?.mode === 'list' && !policy.values.includes(score)) {
    throw new Error('枠' + (index + 1) + 'は設定した点数から選んでください。');
  }
  return score;
}

function scoringPreviewTemplate(payload) {
  const t = scoringNormalizeTemplates_([payload.template])[0],
    scores = payload.scores === undefined ? [] : payload.scores,
    outputs = ['', '', ''],
    matched = [false, false, false];
  if (!Array.isArray(scores) || scores.length > 5)
    throw new Error('枠1〜5の点数は5要素以内の配列で指定してください。');
  const validation = scoringValidateTemplateTable_({ templates: [t] });
  if (!validation.ok)
    throw new Error(
      validation.issues.filter(function (i) {
        return i.severity === 'error';
      })[0].message
    );
  const numericScores = scores.map((value, i) => scoringParseScore_(value, i, t.scorePolicy[i]));
  t.rules.forEach(function (r) {
    if (
      !r.enabled ||
      !r.conditions.every(function (c, i) {
        return scoringConditionMatches_(scoringParseCondition_(c), numericScores[i]);
      })
    )
      return;
    r.outputs.forEach(function (v, i) {
      if (!matched[i] && v !== '') {
        outputs[i] = scoringTemplateText_(v, numericScores);
        matched[i] = true;
      }
    });
  });
  return { outputs: outputs };
}
function scoringTableTemplateList_(ss) {
  return {
    ok: true,
    headers: ['templateId', 'name', 'enabled'],
    templates: scoringReadTemplateTable_(ss).templates.map(function (t) {
      return { templateId: t.name, name: t.name, enabled: 1 };
    })
  };
}
function scoringFindTemplate_(ss, name) {
  const t = scoringReadTemplateTable_(ss).templates.find(template => template.name === name);
  if (!t) throw new Error('採点テンプレが見つかりません。');
  return t;
}
function scoringTableRules_(ss, params) {
  const name = String((params && params.templateId) || '');
  const t = scoringFindTemplate_(ss, name);
  const rules = [];
  t.rules.forEach(function (r, index) {
    if (!r.enabled) return;
    const conditions = r.conditions.map(function (cell, slot) {
      try {
        return scoringParseCondition_(cell);
      } catch (error) {
        throw new Error(name + ': ルール' + (index + 1) + ' 枠' + (slot + 1) + ' ' + error.message);
      }
    });
    r.outputs.forEach(function (message, o) {
      if (message === '') return;
      rules.push({
        target: '出力' + (o + 1),
        whenExpr: conditions
          .map(function (c, i) {
            return c.op === 'any' ? '' : 'score' + (i + 1) + (c.op === '=' ? '==' : c.op) + c.value;
          })
          .filter(Boolean)
          .join(' && '),
        whenLabel:
          r.conditions
            .map(function (c, i) {
              return c ? '枠' + (i + 1) + ' ' + c : '';
            })
            .filter(Boolean)
            .join('・') || '条件なし',
        message: message,
        enabled: 1,
        visible: r.outputVisible[o] ? 1 : 0,
        outputVisible: r.outputVisible,
        priority: index + 1,
        _rowNumber: r.sheetRow,
        _tableConditions: conditions,
        _scorePolicy: t.scorePolicy
      });
    });
  });
  return {
    ok: true,
    templateId: name,
    tableFormat: true,
    scorePolicy: t.scorePolicy,
    rules: rules,
    headers: ['target', 'whenExpr', 'whenLabel', 'message', 'enabled', 'visible', 'priority'],
    skipped: 0
  };
}
function scoringTemplateDigest_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(value), Utilities.Charset.UTF_8)
    .map(function (b) {
      return ('0' + ((b + 256) % 256).toString(16)).slice(-2);
    })
    .join('');
}
function withScoringTemplateLock_(operation) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    throw new Error('別の処理を実行中です。終了してからもう一度実行してください。');
  }
  try {
    return operation(getConfigSpreadsheetForRules_());
  } finally {
    try {
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  }
}
/** 外部サービスを使わずに UTF-8 のバイト数を数える。 */
function scoringTemplateUtf8Bytes_(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < text.length &&
      text.charCodeAt(i + 1) >= 0xdc00 &&
      text.charCodeAt(i + 1) <= 0xdfff
    ) {
      bytes += 4;
      i++;
    } else {
      // BMP 内の文字と、対応しないサロゲートを置換文字にした場合を扱う。
      bytes += 3;
    }
  }
  return bytes;
}
function scoringTemplateLiteral_(value) {
  return typeof value === 'string' && value.charAt(0) === '=' ? "'" + value : value;
}
