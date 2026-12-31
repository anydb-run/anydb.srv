import { siteSmtpUpdate } from '../../../src/service.js'

export default (
  query,
  base_schema,
  uid,
  env_id,
  site_id,
  id,
  host,
  port,
  tls,
  account,
  pass,
  sender,
  sender_name,
  priority,
  enabled
) =>
  siteSmtpUpdate(
    query,
    base_schema,
    uid,
    env_id,
    site_id,
    id,
    host,
    port,
    tls,
    account,
    pass,
    sender,
    sender_name,
    priority,
    enabled
  )
