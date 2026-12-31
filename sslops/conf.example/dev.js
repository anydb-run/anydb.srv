export const POSTGRES_PASSWORD = 'xxx',
  PG_URL = 'postgresql://xxx' + POSTGRES_PASSWORD + 'xxx',
  S3_ENDPOINT = 'http://xxx',
  S3_BUCKET = 'xxx',
  S3_REGION = 'xxx',
  RUSTFS_ACCESS_KEY = 'xxx',
  RUSTFS_SECRET_KEY = 'xxx',
  S3_ACCESS_KEY = RUSTFS_ACCESS_KEY,
  S3_SECRET_KEY = RUSTFS_SECRET_KEY,
  SSLOPS_MASTER_KEY = 'xxx',
  LOGO_ORIGIN = 'http://xxx',
  // Optional local SMTP reference; `migrate.js` seeds `conf/smtp.js` using the 7-tuple:
  // [host, port, tls(0=plain,1=tls465,2=starttls587), account, pass, sender, sender_name]
  SMTP_LI = [
    [
      // smtp host
      'xxx',
      // smtp port
      465,
      // tls mode: 0 = plain, 1 = tls (465), 2 = starttls (587)
      1,
      // smtp account
      'xxx',
      // password
      'xxx',
      // smtp sender
      'xxx',
      // sender name
      'xxx'
    ]
  ]
