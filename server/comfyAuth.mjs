import { parseComfyEndpoints } from './comfyEndpoints.mjs'

// Match both origin and service path, never an arbitrary URL ending in /prompt or /view.
const COMFY_ROUTE = /^\/(?:api\/)?(?:system_stats|prompt|history|view|upload|free|queue|object_info|manager|userdata|v2\/userdata|models|interrupt|embeddings|features|extensions|workflow_templates|users|view_metadata)(?:\/|$)/i
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'content-type', 'connection', 'transfer-encoding', 'upgrade', 'origin', 'referer', 'proxy-authorization', 'proxy-connection', 'keep-alive', 'te', 'trailer', 'expect'])

function parseCustomHeaders(value) {
  const result = new Headers()
  for (const line of String(value || '').split(/\r?\n/)) {
    if (!line.trim()) continue
    const colon = line.indexOf(':')
    const name = line.slice(0, colon).trim()
    const val = line.slice(colon + 1).trim()
    if (colon <= 0 || !val || FORBIDDEN_HEADERS.has(name.toLowerCase()) || result.has(name)) {
      throw new Error('ComfyUI 自定义请求头格式错误、重复或不允许')
    }
    try { result.set(name, val) } catch { throw new Error('ComfyUI 自定义请求头格式错误') }
  }
  if (![...result].length) throw new Error('请填写 ComfyUI 自定义请求头')
  return result
}

export function authHeadersForNode(auth, legacyHeader = '') {
  const headers = new Headers()
  switch (auth?.mode || 'legacy') {
    case 'none': break
    case 'legacy': if (legacyHeader) headers.set('Authorization', legacyHeader); break
    case 'basic': {
      const username = String(auth.username || '')
      if (!username || username.includes(':') || !auth.password) throw new Error('请填写有效的 ComfyUI Basic 用户名和密码')
      headers.set('Authorization', 'Basic ' + Buffer.from(username + ':' + auth.password, 'utf8').toString('base64'))
      break
    }
    case 'bearer': {
      const token = String(auth.token || '').trim().replace(/^Bearer\s+/i, '')
      if (!token || /[^\x21-\x7e]/.test(token)) throw new Error('请填写有效的 ComfyUI Bearer Token')
      headers.set('Authorization', 'Bearer ' + token)
      break
    }
    case 'headers': return parseCustomHeaders(auth.headers)
    default: throw new Error('未知的 ComfyUI 认证类型')
  }
  return headers
}

export function prepareComfyUpstream(parsed, requestHeaders, config, legacyHeader = '') {
  const url = new URL(parsed)
  const headers = new Headers(requestHeaders)
  const matches = []
  for (const ep of parseComfyEndpoints(config)) {
    try {
      const base = new URL(ep.url)
      if (base.origin !== url.origin || base.search || base.hash) continue
      const prefix = base.pathname.replace(/\/+$/, '')
      if (prefix && !url.pathname.startsWith(prefix + '/')) continue
      matches.push({ ep, prefix, route: url.pathname.slice(prefix.length) })
    } catch {}
  }
  // Select the longest configured prefix before checking routes, so nested bases are isolated.
  matches.sort((a, b) => b.prefix.length - a.prefix.length)
  const match = matches[0]
  let scopedAuth = false
  if (match && COMFY_ROUTE.test(match.route)) {
    const auth = config?.endpointAuth?.find?.(a => a.url === match.ep.url)
    // Explicit per-node mode takes precedence over old URL or global env credentials.
    if (auth && auth.mode !== 'legacy') {
      for (const [k, v] of authHeadersForNode(auth)) headers.set(k, v)
      scopedAuth = auth.mode !== 'none'
    } else if (!headers.has('authorization') && !url.username && !url.password && legacyHeader) {
      headers.set('Authorization', legacyHeader)
      scopedAuth = true
    }
    if (auth?.mode === 'none' || (auth && auth.mode !== 'legacy')) {
      url.username = ''; url.password = ''
    }
  }
  // Maintain existing explicit user:password URL support, without inheriting it across origins.
  if (url.username || url.password) {
    if (!headers.has('authorization')) {
      const user = decodeURIComponent(url.username), pass = decodeURIComponent(url.password)
      headers.set('Authorization', 'Basic ' + Buffer.from(user + ':' + pass, 'utf8').toString('base64'))
    }
    url.username = ''; url.password = ''
    scopedAuth = true
  }
  // Custom credential headers are not automatically stripped by fetch across redirects.
  // Do not follow redirects for injected credentials; use the final HTTPS endpoint in settings.
  return { url: url.toString(), headers, redirect: scopedAuth ? 'error' : 'follow' }
}
