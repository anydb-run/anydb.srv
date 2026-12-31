// Fast JavaScript route parameter extraction using oxc-parser.
import { parseSync } from 'oxc-parser'

export const ROUTE_METHOD = 0,
  ROUTE_RESERVED_LI = 1,
  ROUTE_PARAM_LI = 2,
  ROUTE_ALL_PARAM_LI = 3,
  RESERVED_PARAM_LI = [
    'req',
    'env',
    'query',
    'schema',
    'base_schema',
    'ip',
    'device_id',
    'env_id',
    'uid',
    'uid_or_0',
    'op_id',
    'captcha'
  ]

const RESERVED_PARAM_SET = new Set(RESERVED_PARAM_LI),
  HTTP_METHOD_SET = new Set(['GET', 'POST', 'PUT', 'DELETE']),
  paramNameExtract = (param, file_path) => {
    const node = param.type === 'AssignmentPattern' ? param.left : param
    if (node.type === 'Identifier') return node.name
    if (node.type === 'ObjectPattern' || node.type === 'ArrayPattern')
      throw Error(
        'Route handler must use flat positional parameters in ' + file_path
      )
    throw Error('Unsupported route parameter syntax in ' + file_path)
  },
  fnParamsOf = (expr, local_map, file_path) => {
    if (!expr) return null
    if (expr.type === 'Identifier')
      return local_map.has(expr.name)
        ? fnParamsOf(local_map.get(expr.name), local_map, file_path)
        : null
    if (
      expr.type === 'ArrowFunctionExpression' ||
      expr.type === 'FunctionExpression' ||
      expr.type === 'FunctionDeclaration'
    )
      return (expr.params ?? []).map((param) =>
        paramNameExtract(param, file_path)
      )
    return null
  },
  routeClassify = (method, param_li) => {
    const reserved_li = [],
      body_param_li = []
    for (let i = 0; i < param_li.length; ++i) {
      const name = param_li[i]
      if (RESERVED_PARAM_SET.has(name)) reserved_li.push(name)
      else body_param_li.push(name)
    }
    return [method, reserved_li, body_param_li, param_li]
  },
  routeAnalyze = (code, file_path = 'route.js') => {
    const parsed = parseSync(file_path, code)
    if (parsed.errors.length)
      throw Error(
        'Failed to parse route ' + file_path + ': ' + parsed.errors[0].message
      )
    const body = parsed.program.body,
      local_map = new Map(),
      out_li = []
    for (let i = 0; i < body.length; ++i) {
      const node = body[i]
      if (node.type === 'VariableDeclaration') {
        for (const decl of node.declarations) {
          if (decl.id?.type === 'Identifier' && decl.init)
            local_map.set(decl.id.name, decl.init)
        }
      } else if (node.type === 'FunctionDeclaration' && node.id?.name) {
        local_map.set(node.id.name, node)
      }
    }
    for (let i = 0; i < body.length; ++i) {
      const node = body[i]
      if (node.type === 'ExportDefaultDeclaration') {
        const param_li = fnParamsOf(node.declaration, local_map, file_path)
        if (!param_li)
          throw Error(
            'Default export must be a function handler in ' + file_path
          )
        out_li.push(routeClassify('POST', param_li))
      } else if (node.type === 'ExportNamedDeclaration') {
        const decl = node.declaration
        if (decl?.type === 'VariableDeclaration') {
          for (const item of decl.declarations) {
            const name = item.id?.name
            if (!HTTP_METHOD_SET.has(name)) continue
            const param_li = fnParamsOf(item.init, local_map, file_path)
            if (!param_li)
              throw Error(name + ' export must be a function in ' + file_path)
            out_li.push(routeClassify(name, param_li))
          }
        } else if (
          decl?.type === 'FunctionDeclaration' &&
          HTTP_METHOD_SET.has(decl.id?.name)
        ) {
          out_li.push(
            routeClassify(
              decl.id.name,
              fnParamsOf(decl, local_map, file_path)
            )
          )
        }
      }
    }
    if (!out_li.length)
      throw Error('No route handler exported in ' + file_path)
    return out_li
  }

export default routeAnalyze
