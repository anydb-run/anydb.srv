import { workerList } from '../../../src/tpl.js'

export const GET = (query, schema, uid) => workerList(query, schema, uid)
export default (query, schema, uid) => workerList(query, schema, uid)
