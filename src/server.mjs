import { createServer as createHttpServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { downloadDockPdf, normalizeDockPath, ParserError } from './dock-source.mjs'
import { extractPdfText, hasPdfSignature } from './pdf-parser.mjs'

const SERVER_VERSION = '0.1.0'
const CURRENT_PROTOCOL = '2026-07-28'
const SUPPORTED_PROTOCOLS = new Set(['2025-03-26', '2025-06-18', '2025-11-25', CURRENT_PROTOCOL])
const MAX_RPC_BODY_BYTES = 64 * 1024
const TOOL = {
  name: 'read_large_pdf',
  description: 'Extract readable text from a public Dock PDF using this machine’s local parser. The source must be within the server’s configured byte cap; returned text is capped at 128 KiB. This does not include OCR for scanned pages and does not support Office files.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path of a public PDF in the configured Dock site.', minLength: 1, maxLength: 1024 },
    },
    required: ['path'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
}

function sendJson(res, body, status = 200, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'",
    ...headers,
  })
  res.end(JSON.stringify(body))
}

function sendRpc(res, id, result, status = 200, headers = {}) {
  return sendJson(res, { jsonrpc: '2.0', id: id ?? null, result }, status, headers)
}

function sendRpcError(res, id, code, message, status = 400, headers = {}) {
  return sendJson(res, { jsonrpc: '2.0', id: id ?? null, error: { code, message } }, status, headers)
}

async function readJsonBody(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > MAX_RPC_BODY_BYTES) throw new ParserError('request-too-large', 'The MCP request body is too large.')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
  } catch {
    throw new ParserError('invalid-json', 'The MCP request body must be valid JSON.')
  }
}

function hasValidBearer(req, token) {
  if (!token) return true
  const header = req.headers.authorization || ''
  const prefix = 'Bearer '
  if (!header.startsWith(prefix)) return false
  const supplied = Buffer.from(header.slice(prefix.length))
  const expected = Buffer.from(token)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  }
}

function visibleError(error) {
  if (error instanceof ParserError) return error.message
  return 'The local parser could not complete this request.'
}

async function parseLargePdf(path, config, fetchImpl) {
  const file = await downloadDockPdf({ path, config, fetchImpl })
  try {
    if (!(await hasPdfSignature(file.filePath))) {
      throw new ParserError('invalid-pdf', 'The selected Dock file does not have a PDF signature.')
    }
    const parsed = await extractPdfText(file.filePath, {
      maxOutputBytes: config.maxOutputBytes,
      timeoutMs: config.parseTimeoutMs,
    })
    return {
      path: file.path,
      fileType: 'pdf',
      sizeBytes: file.sizeBytes,
      content: parsed.content,
      truncated: parsed.truncated,
      parser: parsed.parser,
    }
  } finally {
    await rm(file.directory, { recursive: true, force: true })
  }
}

function validateOriginAndProtocol(req, message, config) {
  const origin = req.headers.origin
  if (origin && !config.allowedOrigins.has(origin)) return { error: 'Origin is not allowed.', status: 403 }
  const version = req.headers['mcp-protocol-version']
  if (version && !SUPPORTED_PROTOCOLS.has(version)) return { error: 'Unsupported MCP protocol version.', status: 400 }
  if (version === CURRENT_PROTOCOL) {
    if (req.headers['mcp-method'] !== message.method) return { error: 'Mcp-Method does not match the JSON-RPC method.', status: 400 }
    if (message.method === 'tools/call' && req.headers['mcp-name'] !== message.params?.name) {
      return { error: 'Mcp-Name does not match the requested tool.', status: 400 }
    }
  }
  return { origin: origin || null }
}

export function createHandler({ config, fetchImpl = fetch, parsePdf = path => parseLargePdf(path, config, fetchImpl) }) {
  let activeParses = 0

  return async function handler(req, res) {
    let requestUrl
    try {
      requestUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    } catch {
      sendJson(res, { error: 'Invalid request URL.' }, 400)
      return
    }
    const host = String(req.headers.host || '').toLowerCase()
    if (!config.trustedHosts.has(host)) {
      sendJson(res, { error: 'Host is not allowed.' }, 403)
      return
    }

    if (requestUrl.pathname === '/healthz' && req.method === 'GET') {
      sendJson(res, {
        ok: true,
        name: 'Dock Parser Server',
        version: SERVER_VERSION,
        protocolVersion: CURRENT_PROTOCOL,
        capabilities: ['pdf-text'],
        limits: { maxSourceBytes: config.maxSourceBytes, maxOutputBytes: config.maxOutputBytes, maxConcurrentParses: config.maxConcurrent },
      })
      return
    }
    if (requestUrl.pathname !== '/mcp') {
      sendJson(res, { error: 'Not found.' }, 404)
      return
    }

    const origin = req.headers.origin || ''
    if (origin && !config.allowedOrigins.has(origin)) {
      sendJson(res, { error: 'Origin is not allowed.' }, 403)
      return
    }
    if (req.method === 'OPTIONS') {
      if (!origin) {
        res.writeHead(204, { 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      res.writeHead(204, { 'Cache-Control': 'no-store', ...corsHeaders(origin) })
      res.end()
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, { error: 'Method not allowed.' }, 405, { Allow: 'POST, OPTIONS' })
      return
    }
    if (!hasValidBearer(req, config.bearerToken)) {
      sendJson(res, { error: 'Authentication required.' }, 401, { 'WWW-Authenticate': 'Bearer' })
      return
    }
    const contentType = String(req.headers['content-type'] || '').toLowerCase()
    if (!contentType.includes('application/json')) {
      sendJson(res, { error: 'Content-Type must be application/json.' }, 415)
      return
    }

    let message
    try {
      message = await readJsonBody(req)
    } catch (error) {
      const status = error.code === 'request-too-large' ? 413 : 400
      sendJson(res, { error: visibleError(error) }, status)
      return
    }
    if (!message || Array.isArray(message) || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      sendRpcError(res, message?.id, -32600, 'Invalid JSON-RPC request.')
      return
    }
    const idPresent = Object.prototype.hasOwnProperty.call(message, 'id')
    const id = idPresent ? message.id : null
    const validation = validateOriginAndProtocol(req, message, config)
    if (validation.error) {
      sendRpcError(res, id, -32020, validation.error, validation.status)
      return
    }
    const headers = {
      'MCP-Protocol-Version': req.headers['mcp-protocol-version'] || CURRENT_PROTOCOL,
      ...(validation.origin ? corsHeaders(validation.origin) : {}),
    }

    if (!idPresent) {
      res.writeHead(202, { 'Cache-Control': 'no-store', ...headers })
      res.end()
      return
    }
    if (message.method === 'initialize') {
      const requestedVersion = message.params?.protocolVersion
      if (requestedVersion && !SUPPORTED_PROTOCOLS.has(requestedVersion)) {
        sendRpcError(res, id, -32602, 'Unsupported MCP protocol version.', 400, headers)
        return
      }
      sendRpc(res, id, {
        protocolVersion: requestedVersion || CURRENT_PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'Dock Parser Server', version: SERVER_VERSION },
        instructions: 'Read-only local parser for public Dock PDFs. It fetches files only from the configured Dock origin and exposes no upload, write, or arbitrary URL tools.',
      }, 200, headers)
      return
    }
    if (message.method === 'ping') {
      sendRpc(res, id, {}, 200, headers)
      return
    }
    if (message.method === 'tools/list') {
      sendRpc(res, id, { tools: [TOOL] }, 200, headers)
      return
    }
    if (message.method !== 'tools/call') {
      sendRpcError(res, id, -32601, 'Method not found.', 404, headers)
      return
    }
    if (message.params?.name !== TOOL.name) {
      sendRpc(res, id, { content: [{ type: 'text', text: 'Unknown local parser tool.' }], isError: true }, 200, headers)
      return
    }
    if (activeParses >= config.maxConcurrent) {
      sendRpc(res, id, { content: [{ type: 'text', text: 'The local parser is at its configured concurrency limit; retry later.' }], isError: true }, 200, headers)
      return
    }
    const args = message.params?.arguments
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => key !== 'path')) {
      sendRpc(res, id, { content: [{ type: 'text', text: 'Provide only a relative path argument.' }], isError: true }, 200, headers)
      return
    }

    activeParses += 1
    try {
      const path = normalizeDockPath(args.path)
      const result = await parsePdf(path)
      sendRpc(res, id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }, 200, headers)
    } catch (error) {
      sendRpc(res, id, { content: [{ type: 'text', text: visibleError(error) }], isError: true }, 200, headers)
    } finally {
      activeParses -= 1
    }
  }
}

export function createServer(options) {
  return createHttpServer(createHandler(options))
}
