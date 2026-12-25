/**
 * The user's own collections (pure rules): parsing an uploaded file, naming,
 * limits, and picking the ones a query references. They are sent with each
 * query as Extended JSON and shadow practice collections of the same name.
 */

export const MAX_CUSTOM_COLLECTIONS = 20;
export const MAX_SENT_DOCUMENTS = 5000;
/** Same rule as the server (mongo_playground domain/ast.py). */
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,119}$/;
const BARE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class DatasetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DatasetError';
  }
}

/**
 * Parse an uploaded dataset: a JSON array, a single JSON object, or
 * newline-delimited JSON (mongoexport's default).
 * @param {string} text
 * @returns {object[]} documents
 */
export function parseDataset(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!source) throw new DatasetError('The file is empty.');
  let documents;
  try {
    const value = JSON.parse(source);
    documents = Array.isArray(value) ? value : [value];
  } catch {
    documents = parseLines(source);
  }
  if (!documents.length) throw new DatasetError('The file contains no documents.');
  const bad = documents.findIndex((doc) => !doc || typeof doc !== 'object' || Array.isArray(doc));
  if (bad >= 0) throw new DatasetError(`Item ${bad + 1} is not a JSON object. A dataset must be a list of objects.`);
  if (documents.length > MAX_SENT_DOCUMENTS) {
    throw new DatasetError(`The dataset has ${documents.length.toLocaleString()} documents; at most ${MAX_SENT_DOCUMENTS.toLocaleString()} are supported.`);
  }
  return documents;
}

function parseLines(source) {
  return source.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new DatasetError(`Line ${index + 1} is not valid JSON. Use a JSON array, one object, or one object per line.`);
    }
  });
}

/** A collection name suggested from a file name ("My Data.json" -> "My_Data"). */
export function suggestName(fileName) {
  const base = String(fileName ?? '').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1');
  return (base || 'dataset').slice(0, 120);
}

/** @returns {string|null} a problem with the name, or null */
export function validateCollectionName(name, { existing = [] } = {}) {
  const value = String(name ?? '').trim();
  if (!NAME.test(value) || value.startsWith('system.') || value.includes('..')) {
    return 'Use letters, digits, "_", "." or "-", starting with a letter or underscore (at most 120 characters, not "system.").';
  }
  if (!existing.includes(value) && existing.length >= MAX_CUSTOM_COLLECTIONS) return `You can keep at most ${MAX_CUSTOM_COLLECTIONS} custom collections.`;
  return null;
}

/**
 * Custom collections a query mentions (db.name, db["name"], getCollection("name"), $lookup from: "name").
 * Sending only these keeps requests small.
 * @param {string} query
 * @param {Record<string, object[]>} custom
 */
export function referencedCollections(query, custom) {
  const text = String(query ?? '');
  const picked = {};
  for (const [name, documents] of Object.entries(custom ?? {})) {
    const pattern = new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExp(name)}(?![A-Za-z0-9_$-])`);
    if (pattern.test(text)) picked[name] = documents;
  }
  return picked;
}

/** How a query addresses a collection: db.name, or db.getCollection("na-me") when it is not a bare identifier. */
export const collectionRef = (name) => (BARE.test(name) ? `db.${name}` : `db.getCollection(${JSON.stringify(name)})`);

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Total documents across collections (the server caps what one query may send). */
export const documentCount = (collections) => Object.values(collections).reduce((sum, docs) => sum + docs.length, 0);
