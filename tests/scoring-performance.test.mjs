import test from 'node:test';
import assert from 'node:assert/strict';
import {saveFixture} from './helpers/scoring-save-fixture.mjs';

for (const count of [25,100]) {
  test(count + ' consecutive edits use one write and read only the requested display cells', () => {
    const {save, row, io, target, answer} = saveFixture({
      displayCols:['E','C','C'], ruleOutputSlots:[{col:'D'},{col:'E'}], commentCol:'D'
    });
    const result = save(Array.from({length:count}, (_, i) => row(i+2,{ruleOutputs:['first','second']})));
    assert.equal(result.ok, true);
    assert.deepEqual(io.filter(op => op.op === 'write'), [{
      op:'write', id:target.getId(), sheetId:answer.getSheetId(), row:2, col:3, height:count, width:3
    }]);
    const reads = io.filter(op => op.op === 'read' && op.row > 1);
    assert.deepEqual(reads.map(({row,col,height,width}) => [row,col,height,width]), [[2,3,count,1],[2,5,count,1]]);
    assert.deepEqual(Array.from(result.displayRefresh.columns), ['E','C','C']);
    assert.equal(result.displayRefresh.rows.length, count);
    for (const record of result.displayRefresh.rows) assert.deepEqual(Array.from(record.displays), ['second',0,0]);
  });
}

test('sparse edits skip gap rows, formula columns, and unselected books', () => {
  const {save, row, io, target, answer} = saveFixture();
  const edits = [12,2,4,3].map(n => row(n,{ruleOutputs:['note','','third']}));
  assert.equal(save(edits).ok, true);
  const dataIo = io.filter(op => op.row > 1);
  assert.ok(dataIo.every(op => op.id === target.getId()));
  for (const op of dataIo) for (let i=0; i<op.height; i++) assert.ok([2,3,4,12].includes(op.row+i));
  const writes = dataIo.filter(op => op.op === 'write');
  assert.equal(writes.length, 4);
  assert.ok(writes.every(op => (op.col === 3 && op.width === 1) || (op.col === 5 && op.width === 2)));
  assert.ok(answer.rows.slice(1).every(r => r[3] === '=1+1'));
});
