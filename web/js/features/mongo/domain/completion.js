/**
 * MongoDB-aware completion (pure). Given the text before the cursor it
 * suggests collections after `db.`, methods after `.`, and `$operators`.
 * The CodeMirror adapter lives in views/hint.js.
 */

/** Methods the playground understands (server: application/operations). */
export const METHODS = Object.freeze([
  ['find', 'find(filter, projection) — documents matching a filter'],
  ['findOne', 'findOne(filter) — the first matching document'],
  ['aggregate', 'aggregate(pipeline) — multi-stage aggregation'],
  ['countDocuments', 'countDocuments(filter) — count matching documents'],
  ['estimatedDocumentCount', 'estimatedDocumentCount() — fast collection size'],
  ['distinct', 'distinct(field, filter) — unique values of a field'],
  ['insertOne', 'insertOne(doc) — insert a document'],
  ['insertMany', 'insertMany([docs]) — insert several documents'],
  ['updateOne', 'updateOne(filter, update) — modify one document'],
  ['updateMany', 'updateMany(filter, update) — modify all matches'],
  ['replaceOne', 'replaceOne(filter, doc) — replace one document'],
  ['deleteOne', 'deleteOne(filter) — remove one document'],
  ['deleteMany', 'deleteMany(filter) — remove all matches'],
  ['findOneAndUpdate', 'findOneAndUpdate(filter, update) — update and return'],
  ['findOneAndReplace', 'findOneAndReplace(filter, doc) — replace and return'],
  ['findOneAndDelete', 'findOneAndDelete(filter) — delete and return'],
  ['drop', 'drop() — remove the collection (sandboxed)'],
  ['sort', 'sort(spec) — order the cursor'],
  ['limit', 'limit(n) — at most n results'],
  ['skip', 'skip(n) — skip the first n results'],
  ['project', 'project(spec) — choose the fields returned'],
  ['count', 'count() — number of results'],
  ['toArray', 'toArray() — results as an array'],
  ['pretty', 'pretty() — formatted output'],
].map(([text, description]) => ({ text, description })));

export const OPERATORS = Object.freeze([
  ['$match', 'stage — filter documents'], ['$group', 'stage — group and compute aggregates'],
  ['$project', 'stage — reshape fields'], ['$sort', 'stage — reorder documents'],
  ['$limit', 'stage — first N documents'], ['$skip', 'stage — skip N documents'],
  ['$lookup', 'stage — left outer join another collection'], ['$unwind', 'stage — one document per array item'],
  ['$addFields', 'stage — add computed fields'], ['$set', 'stage / update — set fields'],
  ['$unset', 'stage / update — remove fields'], ['$count', 'stage — count documents'],
  ['$facet', 'stage — parallel sub-pipelines'], ['$bucket', 'stage — group into ranges'],
  ['$sortByCount', 'stage — group and count by value'], ['$replaceRoot', 'stage — promote a sub-document'],
  ['$unionWith', 'stage — append another collection'],
  ['$sum', 'accumulator — total'], ['$avg', 'accumulator — average'], ['$min', 'accumulator — minimum'],
  ['$max', 'accumulator — maximum'], ['$push', 'accumulator — collect values'], ['$addToSet', 'accumulator — collect unique values'],
  ['$first', 'accumulator — first value'], ['$last', 'accumulator — last value'],
  ['$eq', 'query — equal'], ['$ne', 'query — not equal'], ['$gt', 'query — greater than'],
  ['$gte', 'query — greater or equal'], ['$lt', 'query — less than'], ['$lte', 'query — less or equal'],
  ['$in', 'query — value in array'], ['$nin', 'query — value not in array'], ['$exists', 'query — field present'],
  ['$and', 'query — all conditions'], ['$or', 'query — any condition'], ['$not', 'query — negate'],
  ['$nor', 'query — no condition'], ['$regex', 'query — pattern match'], ['$elemMatch', 'query — array element matches'],
  ['$size', 'query — array length'], ['$type', 'query — BSON type'], ['$expr', 'query — aggregation expression'],
  ['$inc', 'update — increment'], ['$mul', 'update — multiply'], ['$rename', 'update — rename a field'],
  ['$addToSet', 'update — add unique to array'], ['$pull', 'update — remove from array'],
  ['$concat', 'expression — join strings'], ['$cond', 'expression — if / then / else'],
  ['$ifNull', 'expression — fallback value'], ['$toUpper', 'expression — upper case'], ['$toLower', 'expression — lower case'],
  ['$dateToString', 'expression — format a date'], ['$multiply', 'expression — product'], ['$divide', 'expression — quotient'],
  ['$subtract', 'expression — difference'], ['$add', 'expression — sum'], ['$round', 'expression — round a number'],
].filter(([text], index, all) => all.findIndex(([other]) => other === text) === index)
  .map(([text, description]) => ({ text, description })));

const rank = (text, typed) => {
  const lower = text.toLowerCase();
  if (lower.startsWith(typed)) return 0;
  return lower.includes(typed) ? 1 : -1;
};

function filterRanked(items, typed) {
  const needle = typed.toLowerCase();
  return items
    .map((item) => ({ item, score: rank(item.text, needle) }))
    .filter(({ score }) => score >= 0)
    .sort((a, b) => a.score - b.score)
    .map(({ item }) => item);
}

/**
 * @typedef {{name: string, count?: number, custom?: boolean, description?: string}} CollectionInfo
 * @typedef {{text: string, label: string, kind: 'collection'|'method'|'operator'|'snippet'}} Completion
 */

/**
 * Suggestions for the text before the cursor.
 * @param {string} before line text up to the cursor
 * @param {{collections?: CollectionInfo[], snippets?: {prefix: string, name: string, body: string}[]}} [sources]
 * @returns {{start: number, items: Completion[]} | null} start: column where the replaced text begins
 */
export function mongoCompletions(before, { collections = [], snippets = [] } = {}) {
  const text = String(before ?? '');

  const db = text.match(/\bdb\.([\w-]*)$/);
  if (db) {
    const typed = db[1];
    const items = filterRanked(collections.map((c) => ({ ...c, text: c.name })), typed).map((c) => ({
      text: /^[A-Za-z_]\w*$/.test(c.name) ? c.name : `getCollection(${JSON.stringify(c.name)})`,
      label: `${c.name} — ${c.custom ? 'your collection' : c.description ?? 'practice collection'}${c.count != null ? ` · ${c.count} docs` : ''}`,
      kind: 'collection',
    }));
    return items.length ? { start: text.length - typed.length, items } : null;
  }

  const method = text.match(/(?:[\w\])]|"\))\.(\w*)$/);
  if (method) {
    const typed = method[1];
    const items = filterRanked(METHODS, typed).map((m) => ({ text: m.text, label: m.description, kind: 'method' }));
    return items.length ? { start: text.length - typed.length, items } : null;
  }

  const operator = text.match(/\$(\w*)$/);
  if (operator) {
    const items = filterRanked(OPERATORS, operator[0]).map((o) => ({ text: o.text, label: `${o.text} — ${o.description}`, kind: 'operator' }));
    return items.length ? { start: text.length - operator[0].length, items } : null;
  }

  const word = text.match(/(?:^|[^\w$.])([A-Za-z_]\w*)$/);
  if (word && snippets.length) {
    const typed = word[1].toLowerCase();
    const items = snippets
      .filter((s) => s.prefix && s.prefix.toLowerCase().startsWith(typed))
      .slice(0, 12)
      .map((s) => ({ text: s.body, label: `${s.prefix} — ${s.name} (snippet)`, kind: 'snippet' }));
    if ('db'.startsWith(typed)) items.unshift({ text: 'db', label: 'db — the practice database', kind: 'method' });
    if (items.length) return { start: text.length - word[1].length, items };
  }
  return null;
}
