import { SSL_PREFER } from './pgOpt.js'
import { sockCfConnect } from './sockCf.js'
import wireOpen from './wireOpen.js'

export default wireOpen.bind(null, sockCfConnect, SSL_PREFER)
