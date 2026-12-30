export function shortHostLabel(url) {
  try {
    const u = new URL(url)
    return u.host || url
  } catch {
    return url.replace(/^https?:\/\//i, '')
  }
}

/**
 * 解析 ComfyUI 地址列表（支持 `http://...` 或 `别名 | http://...` 写法）。
 * 返回 [{ index, id, name, url, raw }]
 */
export function parseComfyEndpoints(comfyConfig) {
  const rawList = []
  if (Array.isArray(comfyConfig?.apiUrls)) rawList.push(...comfyConfig.apiUrls)
  else if (typeof comfyConfig?.apiUrls === 'string') rawList.push(...comfyConfig.apiUrls.split(/[\r\n,]+/))
  if (comfyConfig?.apiUrl && !rawList.some((x) => String(x || '').includes(comfyConfig.apiUrl))) {
    rawList.unshift(comfyConfig.apiUrl)
  }

  const seen = new Set()
  const out = []
  for (const item of rawList) {
    const line = String(item || '').trim()
    if (!line) continue
    let alias = ''
    let urlPart = line
    const sepIdx = line.search(/[|｜]/)
    if (sepIdx > 0) {
      const left = line.slice(0, sepIdx).trim()
      const right = line.slice(sepIdx + 1).trim()
      if (/^https?:\/\//i.test(right)) {
        alias = left
        urlPart = right
      }
    }
    const cleanUrl = urlPart.replace(/\/+$/, '')
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) continue
    const key = cleanUrl.toLowerCase().replace('://localhost', '://127.0.0.1')
    if (seen.has(key)) continue
    seen.add(key)
    const index = out.length
    out.push({
      index,
      id: `__comfyui__::${index}`,
      name: alias || shortHostLabel(cleanUrl),
      url: cleanUrl,
      raw: alias ? `${alias} | ${cleanUrl}` : cleanUrl,
    })
  }
  if (!out.length) {
    out.push({ index: 0, id: '__comfyui__::0', name: '127.0.0.1:8188', url: 'http://127.0.0.1:8188', raw: 'http://127.0.0.1:8188' })
  }
  return out
}

// Credentials stay tied to the exact service URL, not the row index or alias.
export function normalizeComfyEndpointAuth(config, endpoints = parseComfyEndpoints(config)) {
  return endpoints.map(({ url }) => {
    const old = Array.isArray(config?.endpointAuth) ? config.endpointAuth.find(a => a?.url === url) : null
    const mode = ['none', 'basic', 'bearer', 'headers', 'legacy'].includes(old?.mode) ? old.mode : 'legacy'
    return { url, mode, username: mode === 'basic' ? String(old?.username || '') : '',
      password: mode === 'basic' ? String(old?.password || '') : '',
      token: mode === 'bearer' ? String(old?.token || '') : '',
      headers: mode === 'headers' ? String(old?.headers || '') : '' }
  })
}

