import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from '../src/server.mjs'
import { loadConfig } from '../src/config.mjs'
import { downloadDockPdf, normalizeDockPath, ParserError } from '../src/dock-source.mjs'
import { extractPdfText } from '../src/pdf-parser.mjs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function configFor(port = 8788, overrides = {}) {
  return {
    bindHost: '127.0.0.1',
    port,
    bearerToken: '',
    dockOrigin: 'https://dock.boomdee.dpdns.org',
    maxSourceBytes: 512 * 1024 * 1024,
    maxOutputBytes: 128 * 1024,
    maxConcurrent: 1,
    downloadTimeoutMs: 30000,
    parseTimeoutMs: 30000,
    trustedHosts: new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]),
    allowedOrigins: new Set(),
    ...overrides,
  }
}

async function withServer(options, callback) {
  const server = createServer(options)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  options.config.port = port
  options.config.trustedHosts = new Set([`127.0.0.1:${port}`])
  try {
    await callback(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

function pdfRpc(method, params = {}, id = 1) {
  return { jsonrpc: '2.0', id, method, params }
}

function makeMinimalPdf(text) {
  const stream = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET\n`
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
  ]
  let output = '%PDF-1.4\n'
  const offsets = [0]
  for (let index = 0; index < bodies.length; index += 1) {
    offsets.push(Buffer.byteLength(output))
    output += `${index + 1} 0 obj\n${bodies[index]}\nendobj\n`
  }
  const xrefOffset = Buffer.byteLength(output)
  output += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets.slice(1)) output += `${String(offset).padStart(10, '0')} 00000 n \n`
  output += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return output
}

test('config defaults to loopback and refuses unprotected remote binding', () => {
  const config = loadConfig({})
  assert.equal(config.bindHost, '127.0.0.1')
  assert.equal(config.maxConcurrent, 1)
  assert.throws(() => loadConfig({ PARSER_BIND_HOST: '0.0.0.0' }), /PARSER_BEARER_TOKEN/)
  assert.doesNotThrow(() => loadConfig({ PARSER_BIND_HOST: '0.0.0.0', PARSER_BEARER_TOKEN: 'x'.repeat(48) }))
})

test('Dock paths reject traversal, private markers, controls, and absolute paths', () => {
  assert.equal(normalizeDockPath('folder/file.pdf'), 'folder/file.pdf')
  for (const path of ['../file.pdf', 'folder/..', '.password/file.pdf', 'folder\\file.pdf', 'bad\nname.pdf', '/absolute/file.pdf']) {
    assert.throws(() => normalizeDockPath(path), ParserError)
  }
})

test('health check and MCP discovery expose only the distinct local PDF tool', async () => {
  const config = configFor()
  await withServer({ config, parsePdf: async () => ({}) }, async base => {
    const health = await fetch(`${base}/healthz`)
    assert.equal(health.status, 200)
    const status = await health.json()
    assert.deepEqual(status.capabilities, ['pdf-text'])
    assert.equal(status.limits.maxConcurrentParses, 1)

    const toolsResponse = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(pdfRpc('tools/list')),
    })
    assert.equal(toolsResponse.status, 200)
    const tools = (await toolsResponse.json()).result.tools
    assert.deepEqual(tools.map(tool => tool.name), ['read_large_pdf'])
    assert.equal(tools[0].annotations.readOnlyHint, true)
  })
})

test('MCP read_large_pdf invokes only the validated path and returns bounded JSON text', async () => {
  const config = configFor()
  const seen = []
  await withServer({ config, parsePdf: async path => {
    seen.push(path)
    return { path, fileType: 'pdf', sizeBytes: 200000000, content: 'sample text', truncated: false, parser: 'test-stub' }
  } }, async base => {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(pdfRpc('tools/call', { name: 'read_large_pdf', arguments: { path: 'manuals/example.pdf' } })),
    })
    const payload = await response.json()
    assert.equal(response.status, 200)
    assert.deepEqual(seen, ['manuals/example.pdf'])
    const result = JSON.parse(payload.result.content[0].text)
    assert.equal(result.sizeBytes, 200000000)
    assert.equal(result.parser, 'test-stub')
  })
})

test('MCP rejects invalid Host, unlisted Origin, missing auth, and mismatched current headers', async () => {
  const config = configFor(8788, { bearerToken: 'z'.repeat(40) })
  await withServer({ config, parsePdf: async () => ({}) }, async base => {
    const request = (headers = {}, body = pdfRpc('ping')) => fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    })
    assert.equal((await request({}, pdfRpc('ping'))).status, 401)
    assert.equal((await request({ authorization: `Bearer ${config.bearerToken}`, origin: 'https://attacker.example' })).status, 403)
    assert.equal((await request({ authorization: `Bearer ${config.bearerToken}`, 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' })).status, 400)
    const alternateHost = base.replace('127.0.0.1', 'localhost')
    assert.equal((await fetch(`${alternateHost}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.bearerToken}` },
      body: JSON.stringify(pdfRpc('ping')),
    })).status, 403)
  })
})

test('Dock PDF source download verifies the fixed origin, ETag, and exact byte count', async () => {
  const body = Buffer.from('%PDF-1.4 test fixture')
  const etag = '"stable-v1"'
  const calls = []
  const fetchImpl = async (input, init) => {
    const url = new URL(input)
    calls.push({ url, init })
    if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(body.length), etag } })
    return new Response(body, { status: 200, headers: { 'content-length': String(body.length), etag } })
  }
  const config = configFor(8788)
  const file = await downloadDockPdf({ path: 'folder/file.pdf', config, fetchImpl })
  try {
    assert.equal(file.sizeBytes, body.length)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].url.origin, config.dockOrigin)
    assert.equal(calls[0].url.pathname, '/api/raw/')
    assert.equal(calls[0].url.searchParams.get('path'), '/folder/file.pdf')
    assert.equal(calls[1].init.headers['If-Match'], etag)
  } finally {
    await rm(file.directory, { recursive: true, force: true })
  }
})

test('Poppler extracts text from a generated small PDF without storing the fixture in the repo', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-parser-test-'))
  const filePath = join(directory, 'smoke.pdf')
  try {
    await writeFile(filePath, makeMinimalPdf('Dock parser smoke test'))
    const parsed = await extractPdfText(filePath, { maxOutputBytes: 128 * 1024, timeoutMs: 15000 })
    assert.match(parsed.content, /Dock parser smoke test/)
    assert.equal(parsed.truncated, false)
    assert.equal(parsed.parser, 'poppler-pdftotext')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
