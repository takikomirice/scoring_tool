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
        const rowBlocks = scoringRowBlocks_(edit, scores, outputs, result);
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
function scoringRowBlocks_(edit, scores, outputs, result) {
  if (!Array.isArray(edit.scores) || edit.scores.length !== scores.length) {
    throw new Error('得点の枠数が採点設定と一致しません。');
  }
  const cells = [];
  scores.forEach(function(col, i) {
    const value = edit.scores[i];
    if (!col || value == null || String(value).trim() === '') return;
    if (!['number','string'].includes(typeof value) || !Number.isFinite(Number(value))) {
      throw new Error('得点には数値を入力してください。');
    }
    cells.push({col:col, value:Number(value)});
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
