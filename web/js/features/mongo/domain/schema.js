/**
 * Schema facts for the explorer (pure): inferred field types of custom
 * collections, and the documented joins between practice collections.
 */

const TYPE_NAMES = {
  null: 'Null', boolean: 'Boolean', string: 'String', array: 'Array', object: 'Object', objectid: 'ObjectId', date: 'Date',
};

function bsonType(value) {
  if (value === null || value === undefined) return TYPE_NAMES.null;
  if (Array.isArray(value)) return TYPE_NAMES.array;
  if (typeof value === 'number') return Number.isInteger(value) ? 'Int32' : 'Double';
  if (typeof value === 'object') {
    if ('$oid' in value) return TYPE_NAMES.objectid;
    if ('$date' in value) return TYPE_NAMES.date;
    if ('$numberDecimal' in value) return 'Decimal128';
    if ('$numberLong' in value) return 'Int64';
    return TYPE_NAMES.object;
  }
  return TYPE_NAMES[typeof value] ?? typeof value;
}

const isPlainObject = (value) => value && typeof value === 'object' && !Array.isArray(value)
  && !('$oid' in value) && !('$date' in value) && !('$numberDecimal' in value) && !('$numberLong' in value);

/**
 * Field paths ("a.b") and the types seen for them, from up to `sample` documents.
 * @returns {Record<string, string[]>}
 */
export function inferSchema(documents, { sample = 100 } = {}) {
  const fields = new Map();
  const visit = (value, prefix) => {
    for (const [key, child] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (!fields.has(path)) fields.set(path, new Set());
      fields.get(path).add(bsonType(child));
      if (isPlainObject(child)) visit(child, path);
    }
  };
  for (const doc of (documents ?? []).slice(0, sample)) if (isPlainObject(doc)) visit(doc, '');
  return Object.fromEntries([...fields].map(([path, types]) => [path, [...types].sort()]));
}

/** Documented relationships of the bundled practice data (old app's RELATIONS / ER dialog). */
export const RELATIONS = Object.freeze({
  orders: [
    { field: 'userId', to: 'users.userId', cardinality: 'Many-to-One', note: 'The customer who placed the order.' },
    { field: 'items[].sku', to: 'inventory.sku', cardinality: 'Many-to-One', note: 'Stock profile of each ordered item.' },
  ],
  shipments: [{ field: 'orderId', to: 'orders.orderId', cardinality: 'One-to-One', note: 'The order being delivered.' }],
  users: [{ field: 'userId', to: 'orders.userId', cardinality: 'One-to-Many', note: 'All orders a customer placed.' }],
  inventory: [{ field: 'sku', to: 'orders.items.sku', cardinality: 'One-to-Many', note: 'Order lines for this product.' }],
  elite: [{ field: 'userId', to: 'users.userId', cardinality: 'Many-to-One', note: 'Customer profile of the elite transaction.' }],
});
