import { open } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { ParserError } from './dock-source.mjs'

const TRUNCATION_MARKER = '\n[Output truncated at the configured byte limit.]'

export async function hasPdfSignature(filePath) {
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(1024)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).indexOf(Buffer.from('%PDF-')) >= 0
  } finally {
    await handle.close()
  }
}

export function extractPdfText(filePath, { maxOutputBytes, timeoutMs, spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawnImpl('pdftotext', ['-enc', 'UTF-8', '-layout', '-nopgbrk', filePath, '-'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      })
    } catch {
      reject(new ParserError('parser-unavailable', 'Poppler pdftotext is not installed in the parser container.'))
      return
    }

    const markerBytes = Buffer.byteLength(TRUNCATION_MARKER)
    const captureLimit = Math.max(1, maxOutputBytes - markerBytes)
    const chunks = []
    let capturedBytes = 0
    let truncated = false
    let timedOut = false
    let settled = false

    const finishError = error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    timer.unref?.()

    child.stdout.on('data', chunk => {
      if (settled || truncated) return
      const available = captureLimit - capturedBytes
      if (chunk.length > available) {
        if (available > 0) {
          chunks.push(chunk.subarray(0, available))
          capturedBytes += available
        }
        truncated = true
        child.kill('SIGTERM')
        return
      }
      chunks.push(chunk)
      capturedBytes += chunk.length
    })
    child.once('error', () => finishError(new ParserError('parser-unavailable', 'Poppler pdftotext could not be started.')))
    child.once('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (timedOut) {
        reject(new ParserError('parse-timeout', 'PDF text extraction exceeded the configured time limit.'))
        return
      }
      if (code !== 0 && !truncated) {
        reject(new ParserError('pdf-parse-failed', 'The PDF is corrupt, encrypted, scanned, or unsupported by the configured text extractor.'))
        return
      }
      let content = new TextDecoder('utf-8').decode(Buffer.concat(chunks, capturedBytes))
      content = content.replace(/\uFFFD+$/g, '').trim()
      if (truncated) content = `${content}${TRUNCATION_MARKER}`
      if (!content.trim()) {
        reject(new ParserError('empty-text', 'No readable text was found. Scanned PDFs need an OCR engine, which this version does not include.'))
        return
      }
      resolve({ content, truncated, parser: 'poppler-pdftotext' })
    })
  })
}
