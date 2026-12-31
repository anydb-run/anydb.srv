// Minimal zero-dependency PostgreSQL v3 connection driver used by D1 wrappers.

import {
  AUTH_CLEARTEXT,
  AUTH_MD5,
  AUTH_OK,
  AUTH_SASL,
  AUTH_SASL_CONTINUE,
  AUTH_SASL_FINAL,
  DESCRIBE_PORTAL,
  MSG_AUTHENTICATION,
  MSG_BACKEND_KEY_DATA,
  MSG_BIND_COMPLETE,
  MSG_CLOSE_COMPLETE,
  MSG_COMMAND_COMPLETE,
  MSG_DATA_ROW,
  MSG_EMPTY_QUERY_RESPONSE,
  MSG_ERROR_RESPONSE,
  MSG_NO_DATA,
  MSG_NOTICE_RESPONSE,
  MSG_PARAMETER_STATUS,
  MSG_PARSE_COMPLETE,
  MSG_READY_FOR_QUERY,
  MSG_ROW_DESCRIPTION,
  authDecode,
  bindEncode,
  commandCompleteDecode,
  dataRowDecode,
  describeEncode,
  errorFieldDecode,
  errorFieldMap,
  executeEncode,
  frameExtract,
  parseEncode,
  passwordEncode,
  queryEncode,
  rowDescriptionDecode,
  saslInitialEncode,
  saslResponseEncode,
  sslRequestEncode,
  startupEncode,
  syncEncode,
  terminateEncode
} from './pgWire.js'
import {
  cleartextPasswordGet,
  md5PasswordCreate,
  scramContinue,
  scramFirstCreate,
  scramNonceCreate,
  scramVerify
} from './pgAuth.js'
import { paramEncode, rowDecode } from './pgType.js'
import { ERR_AUTH, ERR_CLOSED, ERR_CONFIG, ERR_PG, ERR_PROTOCOL, ERR_TLS, pgErr } from './pgErr.js'
import { byteConcat, utf8Dec } from './pgUtil.js'
import { SSL_DISABLE, SSL_REQUIRE, optUnpack } from './pgOpt.js'
import {
  SOCK_CLOSE,
  SOCK_END,
  SOCK_OPT_CA,
  SOCK_OPT_HOST,
  SOCK_OPT_INSECURE,
  SOCK_OPT_PORT,
  SOCK_OPT_SERVER_NAME,
  SOCK_OPT_TLS,
  SOCK_READ,
  SOCK_START_TLS,
  SOCK_WRITE
} from './sockIo.js'

export const CONN_EXTENDED = 0,
  CONN_SIMPLE = 1,
  CONN_BATCH = 2,
  CONN_CLOSE = 3

const EMPTY_ARR = [],
  EXTENDED_TAIL = byteConcat([
    describeEncode(DESCRIBE_PORTAL, ''),
    executeEncode('', 0),
    syncEncode()
  ]),
  PG_DEF = [
    null,
    '127.0.0.1',
    5432,
    'postgres',
    '',
    undefined,
    SSL_DISABLE,
    false,
    '',
    undefined,
    false,
    null,
    ''
  ],
  errorFromBody = (body) => {
    const field_li = errorFieldMap(errorFieldDecode(body)),
      extra_li = []
    let message = 'postgres error'
    for (let i = 0; i < field_li.length; ++i) {
      const [key, val] = field_li[i]
      if (key === 'message') message = val
      else extra_li.push([key, val])
    }
    return pgErr(ERR_PG, message, extra_li)
  }

export const pgConnOpen = async (connect_fn, opt_li) => {
  const [
      ,
      host,
      port,
      user,
      password,
      raw_db,
      ssl_mode,
      raw_tls,
      application,
      ca,
      raw_insecure,
      injected_sock,
      startup
    ] = optUnpack(PG_DEF, opt_li),
    database = raw_db ?? user,
    use_tls = Boolean(raw_tls),
    insecure = Boolean(raw_insecure),
    sock_opt_li = [
      [SOCK_OPT_HOST, host],
      [SOCK_OPT_PORT, port],
      [SOCK_OPT_TLS, use_tls],
      [SOCK_OPT_SERVER_NAME, host],
      [SOCK_OPT_INSECURE, insecure]
    ]
  if (ca !== undefined) sock_opt_li.push([SOCK_OPT_CA, ca])
  if (!injected_sock && typeof connect_fn !== 'function')
    throw pgErr(ERR_CONFIG, 'missing socket connector')
  const sock = injected_sock || (await connect_fn(sock_opt_li))

  let carry = new Uint8Array(0),
    msg_li = EMPTY_ARR,
    msg_idx = 0,
    sock_closed = false,
    conn_closed = false,
    chain = Promise.resolve()

  const lock = async () => {
      const prev = chain
      let release
      chain = new Promise((resolve) => {
        release = resolve
      })
      await prev
      return release
    },
    readChunk = async () => {
      const chunk = await sock[SOCK_READ]()
      if (chunk.length === 0) {
        sock_closed = true
        throw pgErr(ERR_CLOSED, 'postgres connection closed')
      }
      return chunk
    },
    readByte = async () => {
      if (carry.length === 0) carry = await readChunk()
      const val = carry[0]
      carry = carry.subarray(1)
      return val
    },
    readMsg = async () => {
      while (msg_idx >= msg_li.length) {
        const chunk = await readChunk(),
          [parsed_li, rest] = frameExtract(carry, chunk)
        carry = rest
        msg_li = parsed_li
        msg_idx = 0
      }
      const msg = msg_li[msg_idx++]
      if (msg_idx >= msg_li.length) {
        msg_li = EMPTY_ARR
        msg_idx = 0
      }
      return msg
    },
    writeBytes = async (bytes) => {
      if (conn_closed) throw pgErr(ERR_CLOSED, 'postgres connection closed')
      await sock[SOCK_WRITE](bytes)
    },
    // Half-close first so the peer sees EOF rather than a reset, then destroy.
    sockClose = async () => {
      if (!sock_closed) {
        try {
          await sock[SOCK_END]()
        } catch {}
      }
      try {
        await sock[SOCK_CLOSE]()
      } catch {}
    },
    startupRun = async () => {
      if (ssl_mode !== SSL_DISABLE) {
        await writeBytes(sslRequestEncode())
        const reply = await readByte()
        if (reply === 0x53) {
          await sock[SOCK_START_TLS](host)
        } else if (reply === 0x4e) {
          if (ssl_mode === SSL_REQUIRE) throw pgErr(ERR_TLS, 'postgres server refused TLS')
        } else {
          throw pgErr(ERR_PROTOCOL, 'unexpected SSLRequest reply byte ' + reply)
        }
      }

      await writeBytes(
        startupEncode([
          ['user', user],
          ['database', database],
          ['client_encoding', 'UTF8'],
          ['application_name', application],
          ['options', startup]
        ])
      )

      let auth_ok = false,
        scram_bare = '',
        scram_nonce = '',
        scram_expected_sig = '',
        scram_verified = false

      while (true) {
        const [type, body] = await readMsg()
        if (type === MSG_AUTHENTICATION) {
          const [auth_code, extra] = authDecode(body)
          if (auth_code === AUTH_OK) {
            if (scram_expected_sig && !scram_verified)
              throw pgErr(ERR_AUTH, 'server completed authentication without SCRAM proof')
            auth_ok = true
          } else if (auth_code === AUTH_CLEARTEXT) {
            await writeBytes(passwordEncode(cleartextPasswordGet(password)))
          } else if (auth_code === AUTH_MD5) {
            await writeBytes(passwordEncode(md5PasswordCreate(user, password, extra)))
          } else if (auth_code === AUTH_SASL) {
            if (!extra.includes('SCRAM-SHA-256'))
              throw pgErr(ERR_AUTH, 'server offered no supported SASL mechanism')
            scram_nonce = scramNonceCreate()
            const [bare, full] = scramFirstCreate(scram_nonce)
            scram_bare = bare
            await writeBytes(saslInitialEncode('SCRAM-SHA-256', full))
          } else if (auth_code === AUTH_SASL_CONTINUE) {
            const [client_final, server_sig] = await scramContinue(
              password,
              scram_bare,
              utf8Dec.decode(extra),
              'n,,',
              scram_nonce
            )
            scram_expected_sig = server_sig
            await writeBytes(saslResponseEncode(client_final))
          } else if (auth_code === AUTH_SASL_FINAL) {
            scramVerify(utf8Dec.decode(extra), scram_expected_sig)
            scram_verified = true
          } else {
            throw pgErr(ERR_AUTH, 'unsupported authentication method ' + auth_code)
          }
        } else if (type === MSG_PARAMETER_STATUS || type === MSG_BACKEND_KEY_DATA) {
          continue
        } else if (type === MSG_NOTICE_RESPONSE) {
          continue
        } else if (type === MSG_ERROR_RESPONSE) {
          throw errorFromBody(body)
        } else if (type === MSG_READY_FOR_QUERY) {
          if (!auth_ok) throw pgErr(ERR_AUTH, 'ready for query before authentication')
          break
        } else {
          throw pgErr(ERR_PROTOCOL, 'unexpected startup message type ' + type)
        }
      }
    }

  // A failed handshake leaves no session to terminate, and the transport
  // still has to go away: the server keeps waiting on several of these paths.
  try {
    await startupRun()
  } catch (err) {
    await sockClose()
    throw err
  }

  const simpleRun = async (sql) => {
      await writeBytes(queryEncode(sql))
      let cur_col_li = [],
        cur_row_li = [],
        result_li = [],
        saved_err = null
      while (true) {
        const [type, body] = await readMsg()
        if (type === MSG_ROW_DESCRIPTION) {
          cur_col_li = rowDescriptionDecode(body)
          cur_row_li = []
        } else if (type === MSG_DATA_ROW) {
          cur_row_li.push(rowDecode(cur_col_li, dataRowDecode(body)))
        } else if (type === MSG_COMMAND_COMPLETE) {
          result_li.push([cur_col_li, cur_row_li, commandCompleteDecode(body)])
          cur_col_li = []
          cur_row_li = []
        } else if (type === MSG_EMPTY_QUERY_RESPONSE) {
          result_li.push([[], [], 'EMPTY'])
        } else if (type === MSG_ERROR_RESPONSE) {
          saved_err = errorFromBody(body)
        } else if (type === MSG_NOTICE_RESPONSE || type === MSG_PARAMETER_STATUS) {
          continue
        } else if (type === MSG_READY_FOR_QUERY) {
          break
        } else if (
          type === MSG_PARSE_COMPLETE ||
          type === MSG_BIND_COMPLETE ||
          type === MSG_CLOSE_COMPLETE ||
          type === MSG_NO_DATA
        ) {
          continue
        } else {
          throw pgErr(ERR_PROTOCOL, 'unexpected simple query message type ' + type)
        }
      }
      if (saved_err) throw saved_err
      return result_li
    },
    extendedRun = async (sql, val_li = EMPTY_ARR) => {
      const len = val_li.length
      let oid_li = EMPTY_ARR,
        fmt_li = EMPTY_ARR,
        bytes_li = EMPTY_ARR
      if (len) {
        oid_li = []
        fmt_li = []
        bytes_li = []
        for (let i = 0; i < len; ++i) {
          const [oid, fmt, bytes] = paramEncode(val_li[i])
          oid_li.push(oid)
          fmt_li.push(fmt)
          bytes_li.push(bytes)
        }
      }
      const payload = byteConcat([
        parseEncode('', sql, oid_li),
        bindEncode('', '', fmt_li, bytes_li, EMPTY_ARR),
        EXTENDED_TAIL
      ])
      await writeBytes(payload)
      let col_li = [],
        row_li = [],
        tag = '',
        saved_err = null
      while (true) {
        const [type, body] = await readMsg()
        if (type === MSG_ROW_DESCRIPTION) {
          col_li = rowDescriptionDecode(body)
        } else if (type === MSG_DATA_ROW) {
          row_li.push(rowDecode(col_li, dataRowDecode(body)))
        } else if (type === MSG_COMMAND_COMPLETE) {
          tag = commandCompleteDecode(body)
        } else if (type === MSG_ERROR_RESPONSE) {
          saved_err = errorFromBody(body)
        } else if (type === MSG_READY_FOR_QUERY) {
          break
        } else if (
          type === MSG_PARSE_COMPLETE ||
          type === MSG_BIND_COMPLETE ||
          type === MSG_NO_DATA ||
          type === MSG_EMPTY_QUERY_RESPONSE ||
          type === MSG_NOTICE_RESPONSE ||
          type === MSG_PARAMETER_STATUS
        ) {
          continue
        } else {
          throw pgErr(ERR_PROTOCOL, 'unexpected extended query message type ' + type)
        }
      }
      if (saved_err) throw saved_err
      return [col_li, row_li, tag]
    },
    withLock = async (fn) => {
      const release = await lock()
      try {
        return await fn()
      } finally {
        release()
      }
    },
    extended = (sql, val_li = []) => withLock(() => extendedRun(sql, val_li)),
    simple = (sql) => withLock(() => simpleRun(sql)),
    batch = (item_li) =>
      withLock(async () => {
        await simpleRun('BEGIN')
        const out_li = []
        try {
          for (let i = 0; i < item_li.length; ++i) {
            const [sql, val_li] = item_li[i]
            out_li.push(await extendedRun(sql, val_li))
          }
          await simpleRun('COMMIT')
          return out_li
        } catch (err) {
          try {
            await simpleRun('ROLLBACK')
          } catch {}
          throw err
        }
      }),
    close = async () => {
      if (conn_closed) return
      conn_closed = true
      if (!sock_closed) {
        try {
          await sock[SOCK_WRITE](terminateEncode())
        } catch {}
      }
      await sockClose()
    },
    conn = [extended, simple, batch, close]

  Object.defineProperty(conn, Symbol.asyncDispose, { value: close })
  return conn
}
