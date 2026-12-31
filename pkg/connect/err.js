// Numeric error codes and factory for cross-platform socket errors.

export const ERR_CONNECT = 1,
  ERR_SOCKET = 2,
  ERR_TLS = 3,
  ERR_TIMEOUT = 4,
  connectErr = (code, message) => {
    const err = Error(message)
    err.code = code
    return err
  }
