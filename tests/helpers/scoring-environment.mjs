import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { answerRows, scoringConfig } from './scoring-contract.mjs';

export function createPageTemplate(source) {
  return {
    evaluate() {
      const code = source.split(/<\?([\s\S]*?)\?>/).map((part, index) =>
        index % 2 ? part : 'html += ' + JSON.stringify(part) + ';').join('\n');
      const content = vm.runInNewContext('let html = "";\n' + code + '\nhtml;', {editor: this.editor});
      return {setTitle: title => ({getContent: () => content, getTitle: () => title})};
    }
  };
}

export function scoringEnvironment() {
  const io = [];
  let nextId = 100;
  function workbook(id) {
    const sheets = new Map();
    const book = {
      getId: () => id, getUrl: () => 'https://docs.google.com/spreadsheets/d/' + id + '/edit',
      getSheets: () => [...sheets.values()], getSheetByName: name => sheets.get(name) ?? null,
      getSpreadsheetTimeZone: () => 'Asia/Tokyo',
      insertSheet(name, rows = []) {
        const sheetId = nextId++;
        const sheet = {
          rows, getSheetId: () => sheetId, getName: () => name, getParent: () => book,
          getLastRow: () => rows.length, getLastColumn: () => Math.max(0, ...rows.map(r => r.length)),
          getRange(row, col, height = 1, width = 1) {
            function read() {
              io.push({op:'read', id, sheetId, row, col, height, width});
              return Array.from({length:height}, (_, i) =>
                Array.from({length:width}, (_, j) => rows[row+i-1]?.[col+j-1] ?? ''));
            }
            return {
              getValues: read, getDisplayValues: () => read().map(r => r.map(String)),
              setValues(values) {
                io.push({op:'write', id, sheetId, row, col, height, width});
                sheet.beforeWrite?.(row, col, values);
                values.forEach((r,i) => r.forEach((v,j) => {
                  rows[row+i-1] ??= [];
                  rows[row+i-1][col+j-1] = v;
                }));
                return this;
              }
            };
          }
        };
        sheets.set(name, sheet);
        return sheet;
      }
    };
    return book;
  }
  const [settings, target, other] = ['settings', 'sourceA', 'sourceB'].map(key => workbook(key.padEnd(32,'0')));
  const answer = target.insertSheet('回答', answerRows());
  other.insertSheet('回答', answerRows());
  const props = new Map(Object.entries({CONFIG:JSON.stringify(scoringConfig),TARGET_SPREADSHEET_ID:target.getId()}));
  const propertyApi = {
    getProperty: k => props.get(k) ?? null, setProperty: (k,v) => props.set(k,String(v)),
    deleteProperty: k => props.delete(k), getProperties: () => Object.fromEntries(props)
  };
  const context = vm.createContext({
    console, PropertiesService:{getScriptProperties:() => propertyApi},
    ScriptApp:{getService:() => ({getUrl:() => null})},
    HtmlService:{createTemplateFromFile: name =>
      createPageTemplate(readFileSync(new URL('../../' + name + '.html', import.meta.url), 'utf8'))},
    LockService:{getScriptLock:() => ({waitLock(){},releaseLock(){}})},
    SpreadsheetApp:{getActiveSpreadsheet:() => settings, flush(){}, openById(id){
      const book = [settings,target,other].find(candidate => candidate.getId() === id);
      if (!book) throw Error('unknown workbook');
      return book;
    }}
  });
  vm.runInContext(readFileSync(new URL('../../Code.gs', import.meta.url), 'utf8'), context, {filename:'Code.gs'});
  return {context, io, props, settings, target, other, answer};
}
