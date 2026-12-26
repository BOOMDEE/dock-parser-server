import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export class ParserError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ParserError'
    this.code = code
  }
}

export function normalizeDockPath(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 1024 || value.includes('\0') || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ParserError('invalid-path', 'Enter a relative Dock file path.')
  }
  if (value.startsWith('/') || value.endsWith('/')) {
    throw new ParserError('path-not-available', 'Use a relative file path without leading or trailing slashes.')
  }
  const path = value
  const parts = path.split('/')
  if (!path || path.includes('\\') || parts.some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.password')) {
    throw new ParserError('path-not-available', 'This Dock path is not available to the local parser.')
  }
  return path
}

function isStrongEtag(value) {
  return typeof value === 'string' && value.length >= 2 && value.length <= 256 && !value.startsWith('W/')
}

function dockRawUrl(origin, path) {
  const url = new URL('/api/raw/', `${origin}/`)
  url.searchParams.set('path', `/${path}`)
  return url
}

function timeoutSignal(timeoutMs) {
  return AbortSignal.timeout(timeoutMs)
}

export async function downloadDockPdf({ path: inputPath, config, fetchImpl = fetch }) {
  const path = normalizeDockPath(inputPath)
  if (path.split('/').pop().toLowerCase().split('.').pop() !== 'pdf') {
    throw new ParserError('unsupported-file-type', 'The local large-file tool currently accepts PDF files only.')
  }

  const url = dockRawUrl(config.dockOrigin, path)
  let head
  try {
    head = await fetchImpl(url, { method: 'HEAD', redirect: 'manual', signal: timeoutSignal(config.downloadTimeoutMs) })
  } catch {
    throw new ParserError('dock-unavailable', 'Dock could not be reached to inspect this file.')
  }
  if (head.status !== 200) {
    await head.body?.cancel().catch(() => {})
    throw new ParserError(head.status === 404 || head.status === 401 ? 'file-not-found' : 'dock-unavailable', 'Dock did not return a readable public file.')
  }

  const size = Number(head.headers.get('content-length'))
  const etag = head.headers.get('etag')
  await head.body?.cancel().catch(() => {})
  if (!Number.isSafeInteger(size) || size <= 0 || !isStrongEtag(etag)) {
    throw new ParserError('invalid-source-metadata', 'Dock did not provide a stable file size and strong ETag.')
  }
  if (size > config.maxSourceBytes) {
    throw new ParserError('file-too-large', `This file is larger than the configured ${config.maxSourceBytes}-byte input cap.`)
  }

  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'application/pdf,application/octet-stream;q=0.9,*/*;q=0.1', 'If-Match': etag },
    redirect: 'manual',
    signal: timeoutSignal(config.downloadTimeoutMs),
  }).catch(() => null)
  if (!response || response.status !== 200) {
    await response?.body?.cancel().catch(() => {})
    throw new ParserError('dock-unavailable', 'Dock did not return the file body.')
  }
  if (response.headers.get('etag') !== etag || Number(response.headers.get('content-length')) !== size) {
    await response.body?.cancel().catch(() => {})
    throw new ParserError('source-changed', 'The Dock file changed while it was being read; retry with the current file.')
  }
  if (!response.body) throw new ParserError('download-failed', 'Dock returned an empty file stream.')

  const directory = await mkdtemp(join(tmpdir(), 'dock-parser-'))
  const filePath = join(directory, 'source.pdf')
  let received = 0
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length
      if (received > size || received > config.maxSourceBytes) {
        callback(new ParserError('source-size-mismatch', 'Dock returned more bytes than the verified file size.'))
        return
      }
      callback(null, chunk)
    },
  })

  try {
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(filePath, { flags: 'wx', mode: 0o600 }))
    if (received !== size) throw new ParserError('source-size-mismatch', 'Dock returned fewer bytes than the verified file size.')
    return { path, filePath, directory, sizeBytes: size, etag }
  } catch (error) {
    await response.body.cancel().catch(() => {})
    await rm(directory, { recursive: true, force: true })
    if (error instanceof ParserError) throw error
    throw new ParserError('download-failed', 'Dock file download did not complete safely.')
  }
}
