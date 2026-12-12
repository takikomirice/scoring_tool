import { createHash } from 'node:crypto';
import { scoringEnvironment } from './scoring-environment.mjs';

// Extend the shared scoring fixture with the grid formatting and lock APIs used by the table.
function enableTemplateSheets(book) {
  const sheets = new Map(book.getSheets().map((sheet) => [sheet.getName(), sheet]));
  const insert = book.insertSheet;
  book.getSheets = () => [...sheets.values()];
  book.getSheetByName = (name) => sheets.get(name) ?? null;
  book.deleteSheet = (sheet) => sheets.delete(sheet.getName());
  book.insertSheet = (name, rows = []) => {
    const sheet = insert(name, rows);
    sheets.set(name, sheet);
    let notes = [],
      maxRows = 1000,
      maxColumns = 26;
    sheet.getLastRow = () => {
      let last = rows.length;
      while (last && rows[last - 1].every((value) => value === '' || value == null)) last--;
      return last;
    };
    sheet.getMaxRows = () => maxRows;
    sheet.getMaxColumns = () => maxColumns;
    sheet.insertRowsAfter = (_, count) => {
      maxRows += count;
    };
    sheet.insertColumnsAfter = (_, count) => {
      maxColumns += count;
    };
    sheet.setFrozenRows = sheet.setColumnWidths = () => sheet;
    sheet.getDataRange = () =>
      sheet.getRange(1, 1, Math.max(1, sheet.getLastRow()), Math.max(1, sheet.getLastColumn()));
    const getRange = sheet.getRange;
    sheet.getRange = (...args) => {
      const range = getRange(...args);
      const read = range.getValues;
      range.getFormulas = () =>
        read().map((row) => row.map((v) => (typeof v === 'string' && v.startsWith('=') ? v : '')));
      // Sheets returns escaped literal text without its leading apostrophe.
      range.getValues = () =>
        read().map((row) => row.map((v) => (typeof v === 'string' && v.startsWith("'=") ? v.slice(1) : v)));
      range.getDisplayValues = () => range.getValues().map((row) => row.map(String));
      range.setNotes = (values) => {
        notes = values;
        return range;
      };
      range.getNotes = () => notes;
      range.setNumberFormat = range.setFontWeight = range.setBackground = range.setWrap = () => range;
      return range;
    };
    return sheet;
  };
  return sheets;
}

export function templateEnvironment() {
  const env = scoringEnvironment();
  const c = env.context;
  let locked = false;
  c.LockService.getScriptLock = () => ({
    waitLock() {
      if (!this.tryLock()) throw Error('already locked');
    },
    tryLock() {
      if (locked) return false;
      locked = true;
      return true;
    },
    releaseLock() {
      locked = false;
    }
  });
  c.Utilities = {
    DigestAlgorithm: { SHA_256: 'sha256' },
    Charset: { UTF_8: 'utf8' },
    computeDigest: (algorithm, data) => Array.from(createHash(algorithm).update(data).digest())
  };
  c.Logger = console;
  const sheets = enableTemplateSheets(env.settings);
  enableTemplateSheets(env.other);
  return { ...env, c, ss: env.settings, sheets, isLocked: () => locked };
}
