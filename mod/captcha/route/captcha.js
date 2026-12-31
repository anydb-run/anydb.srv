import { captchaIssue } from '../src/guard.js'
import { wasmCreate } from '../src/wasm.js'
import wasmBytesLoad from '../src/wasmBytes.js'

let builder_promise

const builderGet = () =>
  (builder_promise ??= (async () => {
    const [build] = await wasmCreate(await wasmBytesLoad())
    return build
  })())

export default async (query, schema, device_id) =>
  captchaIssue(query, schema, device_id, await builderGet())
