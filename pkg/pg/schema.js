// Schema identifier validation and safe PostgreSQL quoting helpers.
import { ERR_CONFIG, pgErr } from './pgErr.js'

const SCHEMA_RE = /^[a-z][a-z0-9_]{0,62}$/

export const schemaAssert = (name) => {
    if (typeof name !== 'string' || !SCHEMA_RE.test(name) || name.startsWith('pg_'))
      throw pgErr(ERR_CONFIG, 'invalid schema name: ' + String(name))
    return name
  },
  identQuote = (name) => '"' + String(name).replaceAll('"', '""') + '"',
  schemaTable = (schema, table) => identQuote(schemaAssert(schema)) + '.' + identQuote(table)
