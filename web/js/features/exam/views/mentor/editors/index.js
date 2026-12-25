/**
 * Question editors per kind (QuestionKind.id, model/question-kinds.js). Each
 * has the same shape, so the question editor never switches on the type:
 *
 *   fields(q, {readOnly, ui, datasets})   markup of the type-specific part
 *   bind(root, {question, update, app, roomId, readOnly, ui, rerender, flush, openDatasets})  returns cleanup
 */
import { questionKind } from '../../../model/question-kinds.js';
import { bindCodingFields, codingFields } from './coding-editor.js';
import { bindMcqFields, mcqFields } from './mcq-editor.js';
import { bindQueryFields, queryFields } from './query-editor.js';

const EDITORS = Object.freeze({
  mcq: { fields: mcqFields, bind: bindMcqFields },
  coding: { fields: codingFields, bind: bindCodingFields },
  query: { fields: queryFields, bind: bindQueryFields },
});

/** @returns {{fields: Function, bind: Function}} */
export const editorFor = (type) => EDITORS[questionKind(type).id];
