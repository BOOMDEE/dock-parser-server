const LOOPBACKS = new Set(['127.0.0.1', '::1', 'localhost'])
const MAX_TEXT_BYTES = 128 * 1024

function integerEnv(value, fallback, min, max, name) {
  if (value === undefined || value === '') return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}.`)
  }
  return parsed
}

function parseOrigin(value, name, allowLoopbackHttp = false) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} must be an absolute origin URL.`)
  }
  const isOriginOnly = url.origin === value && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
  const isHttps = url.protocol === 'https:'
  const isLoopbackHttp = allowLoopbackHttp && url.protocol === 'http:' && LOOPBACKS.has(url.hostname.toLowerCase())
  if (!isOriginOnly || (!isHttps && !isLoopbackHttp)) {
    throw new Error(`${name} must be an HTTPS origin (HTTP is allowed only for loopback tests).`)
  }
  return url.origin
}

export function isLoopbackHost(host) {
  return LOOPBACKS.has(String(host || '').toLowerCase())
}

export function loadConfig(env = process.env) {
  const bindHost = (env.PARSER_BIND_HOST || '127.0.0.1').trim().toLowerCase()
  const port = integerEnv(env.PARSER_PORT, 8788, 1, 65535, 'PARSER_PORT')
  const bearerToken = (env.PARSER_BEARER_TOKEN || '').trim()
  const remoteBind = !isLoopbackHost(bindHost)
  if (remoteBind && bearerToken.length < 32) {
    throw new Error('PARSER_BEARER_TOKEN must be at least 32 characters when binding outside loopback.')
  }
  if (bearerToken && bearerToken.length < 32) {
    throw new Error('PARSER_BEARER_TOKEN must be at least 32 characters when set.')
  }

  const dockOrigin = parseOrigin(env.DOCK_ORIGIN || 'https://dock.boomdee.dpdns.org', 'DOCK_ORIGIN', true)
  const maxSourceBytes = integerEnv(env.PARSER_MAX_SOURCE_BYTES, 512 * 1024 * 1024, 1024, Number.MAX_SAFE_INTEGER, 'PARSER_MAX_SOURCE_BYTES')
  const maxOutputBytes = integerEnv(env.PARSER_MAX_OUTPUT_BYTES, MAX_TEXT_BYTES, 256, MAX_TEXT_BYTES, 'PARSER_MAX_OUTPUT_BYTES')
  const maxConcurrent = integerEnv(env.PARSER_MAX_CONCURRENT, 1, 1, 16, 'PARSER_MAX_CONCURRENT')
  const downloadTimeoutMs = integerEnv(env.PARSER_DOWNLOAD_TIMEOUT_MS, 180000, 1000, 600000, 'PARSER_DOWNLOAD_TIMEOUT_MS')
  const parseTimeoutMs = integerEnv(env.PARSER_PARSE_TIMEOUT_MS, 180000, 1000, 600000, 'PARSER_PARSE_TIMEOUT_MS')

  const defaultHosts = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]
  const trustedHosts = new Set((env.PARSER_TRUSTED_HOSTS || defaultHosts.join(','))
    .split(',').map(value => value.trim().toLowerCase()).filter(Boolean))
  const allowedOrigins = new Set((env.PARSER_ALLOWED_ORIGINS || '')
    .split(',').map(value => value.trim()).filter(Boolean)
    .map(value => parseOrigin(value, 'PARSER_ALLOWED_ORIGINS', true)))

  return {
    bindHost,
    port,
    bearerToken,
    dockOrigin,
    maxSourceBytes,
    maxOutputBytes,
    maxConcurrent,
    downloadTimeoutMs,
    parseTimeoutMs,
    trustedHosts,
    allowedOrigins,
  }
}
