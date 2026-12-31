// Constants and row tuple indices for mod/smtp.

export {
  ERR_SMTP_AUTH,
  ERR_SMTP_CONN,
  ERR_SMTP_EMPTY,
  ERR_SMTP_PROTO,
  ERR_SMTP_REJECT,
  SMTP_OPT_TIMEOUT_MS,
  TLS_OFF,
  TLS_ON,
  TLS_STARTTLS
} from '@anydb.run/smtp/const'

export const ROW_ID = 0,
  ROW_HOST = 1,
  ROW_PORT = 2,
  ROW_TLS = 3,
  ROW_ACCOUNT = 4,
  ROW_HAS_PASS = 5,
  ROW_SENDER = 6,
  ROW_SENDER_NAME = 7,
  ROW_PRIORITY = 8,
  ROW_ENABLED = 9
