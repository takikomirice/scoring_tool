import { readFileSync } from 'node:fs';

export const answerHeaders = ['名前', '回答', '得点', '数式', '講評', '改善点'];
export const scoringConfig = {
  headerRow: 1, startRow: 2, nameCol: 'A', displayCols: ['B', 'D'],
  scoreCols: ['C', '', '', '', ''], commentCol: 'E',
  ruleOutputSlots: [
    {target: '出力1', col: 'E', enabled: true},
    {target: '出力2', col: '', enabled: false},
    {target: '出力3', col: 'F', enabled: true}
  ],
  sheetName: '回答'
};

export function samplePack() {
  return JSON.parse(readFileSync(new URL('./turret-v2.json', import.meta.url)));
}

export function answerRows(count = 300) {
  return [answerHeaders, ...Array.from({length: count}, (_, i) => [
    'テスト' + (i + 1), '回答' + (i + 1), i % 2 ? '' : 0, '=1+1', '', ''
  ])];
}
