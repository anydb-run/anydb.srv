import { SSL_DISABLE } from './pgOpt.js'
import { sockNodeConnect } from './sockNode.js'
import wireOpen from './wireOpen.js'

export default wireOpen.bind(null, sockNodeConnect, SSL_DISABLE)
