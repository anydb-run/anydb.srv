import { siteList } from '../../src/service.js'

export const GET = (query, base_schema, uid) => siteList(query, base_schema, uid)
export default (query, base_schema, uid) => siteList(query, base_schema, uid)
