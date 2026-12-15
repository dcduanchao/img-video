import http from 'node:http'
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [
      { id: 'moon-image-1' }, { id: 'moon-image-pro' }, { id: 'moon-video-1' },
      { id: 'moon-chat-mini' }, { id: 'moon-chat-pro' }, { id: 'text-embedding-3-small' },
      { id: 'whisper-1' }, { id: 'tts-1' }, { id: 'omni-moderation-latest' },
    ] }))
    return
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw) } catch {}
      const user = body.messages?.find((m) => m.role === 'user')?.content || ''
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: `[${body.model} 增强] ${user}，电影感光影，高细节。` }, finish_reason: 'stop' }] }))
    })
    return
  }
  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: { message: 'not found' } }))
})
server.listen(4010, '127.0.0.1', () => console.log('mock models on 4010'))
