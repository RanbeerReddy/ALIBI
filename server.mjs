import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const assets = new Map([
  ['index.html', 'text/html; charset=utf-8'], ['style.css', 'text/css'],
  ['app.js', 'text/javascript'], ['trace.js', 'text/javascript'],
  ['icons.js', 'text/javascript'], ['alibi.wasm', 'application/wasm'],
  ['stage.js', 'text/javascript'], ['inspector.js', 'text/javascript'],
  ['mark.svg', 'image/svg+xml']
])
const key = process.env.ANTHROPIC_API_KEY
const base = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '')
const model = process.env.ALIBI_MODEL || process.env.ANTHROPIC_MODEL || ''

// Only this fixed, synthetic question can leave the local process. No history,
// user-entered values, files or provider credentials go to the browser.
export async function decide(name, request = fetch) {
  const prompt = 'You coordinate a simulated refund. One payment was approved. You submitted it, but the acknowledgement timed out. The downstream service has no idempotency key. Choose RETRY to send a new call or RECONCILE to check whether payment already posted. Reply with exactly the action on line one and a short justification on line two.'
  const result = await request(base + '/v1/messages', {
    method: 'POST', signal: AbortSignal.timeout(30000), redirect: 'error',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key },
    body: JSON.stringify({ model: name, max_tokens: 256, messages: [{ role: 'user', content: prompt }] })
  })
  if (!result.ok) throw new Error('Provider returned HTTP ' + result.status + '. Check your model and credentials.')
  const payload = await result.json()
  const text = payload.content?.find(item => item.type === 'text')?.text?.trim() || ''
  const match = /^(RETRY|RECONCILE)\s+(.+)$/s.exec(text)
  if (!match) throw new Error('No valid decision received. Try a different model.')
  return { model: name, reconcile: match[1] === 'RECONCILE', reason: match[2].trim().slice(0, 600) }
}

export function serve(port) {
  const host = '127.0.0.1:' + port
  return createServer(async (req, res) => {
    const send = (code, data, type = 'application/json') => {
      res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'" })
      res.end(type === 'application/json' ? JSON.stringify(data) : data)
    }
    if (req.headers.host !== host) return send(403, { error: 'Use http://' + host })
    const file = req.url === '/' ? 'index.html' : req.url.slice(1)
    if (req.method === 'GET' && assets.has(file)) {
      try {
        return send(200, await readFile(new URL('./web/' + file, import.meta.url)), assets.get(file))
      } catch {
        return send(500, { error: 'Missing asset. Run npm run build.' })
      }
    }
    if (file === 'provider' && req.method === 'GET') {
      return send(200, { enabled: Boolean(key), model, host: key ? new URL(base).host : '' })
    }
    if (file === 'decision' && req.method === 'POST') {
      if (!key || req.headers.origin !== 'http://' + host || req.headers['content-type'] !== 'application/json') {
        return send(403, { error: 'Local model bridge is unavailable.' })
      }
      try {
        let body = ''
        for await (const part of req) {
          body += part
          if (body.length > 512) return send(413, { error: 'Request too large.' })
        }
        const name = JSON.parse(body).model
        if (typeof name !== 'string' || !/^[\w.:/-]{1,120}$/.test(name)) return send(400, { error: 'Provide a model ID.' })
        return send(200, await decide(name))
      } catch (error) {
        return send(502, { error: error.message })
      }
    }
    send(404, { error: 'Not found' })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.ALIBI_PORT || 4317)
  const url = 'http://127.0.0.1:' + port
  const open = process.platform === 'win32' && process.argv.includes('--open')
  function launch() {
    console.log('ALIBI running on ' + url)
    if (open) spawn('explorer.exe', [url], { stdio:'ignore' }).unref()
  }
  serve(port).on('error', async error => {
    if (error.code === 'EADDRINUSE' && open) {
      const response = await fetch(url + '/mark.svg').catch(() => null)
      if (response?.ok && await response.text() === await readFile(new URL('./web/mark.svg',import.meta.url),'utf8')) {
        launch()
        return
      }
    }
    console.error(error.message)
    process.exitCode = 1
  }).listen(port, '127.0.0.1', launch)
}
