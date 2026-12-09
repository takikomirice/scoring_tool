import { scoringEnvironment } from './scoring-environment.mjs';
import { scoringConfig } from './scoring-contract.mjs';

export function saveFixture(config = {}) {
  const env = scoringEnvironment(['Code.gs', 'ScoringSave.gs']);
  const {context, answer, target, props} = env;
  props.set('CONFIG', JSON.stringify({...scoringConfig, ...config}));
  const cfg = context.apiGetConfig();
  context.scoringResolveSaveConfig_(cfg, context.buildHeaderMeta_(answer.rows[cfg.headerRow-1]));
  const revision = context.scoringConfigRevision_(cfg);
  const row = (rowNumber, edits = {}) => ({
    rowNumber, configRevision: revision, scores: [0, '', '', '', ''], ...edits
  });
  const save = (rows, overrides = {}) => context.saveScoringRows_({
    spreadsheetId: target.getId(), sheetId: answer.getSheetId(), sheetName: answer.getName(),
    rows, refreshDisplays: true, ...overrides
  });
  return {...env, row, save};
}
