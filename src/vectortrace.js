import { randomUUID } from 'node:crypto'
import { lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'

const FORMATS = ['svg', 'pdf', 'eps', 'dxf', 'png']
const PRESETS = ['logo', 'line-art', 'photo', 'embroidery', 'vinyl', 'laser']
const ARGUMENTS = ['input_path', 'output_path', 'format', 'preset', 'options', 'png_longest_side', 'overwrite']
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** Uploading, waiting for a free slot and up to 45 s of tracing. */
const TIMEOUT_MS = 120_000

/** A failure the model can read and act on, as opposed to a bug in this server. */
export class ToolError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const invalid = (message) => new ToolError('VALIDATION_ERROR', message)

function checkArguments(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw invalid('Arguments must be an object.')
  const unknown = Object.keys(args).filter((key) => !ARGUMENTS.includes(key))
  if (unknown.length > 0) throw invalid(`Unknown argument: ${unknown.join(', ')}.`)

  const { input_path, output_path, format = 'svg', preset, options = {}, png_longest_side, overwrite = false } = args
  if (typeof input_path !== 'string' || input_path === '') throw invalid('input_path is required.')
  if (output_path !== undefined && (typeof output_path !== 'string' || output_path === '')) {
    throw invalid('output_path must be a path.')
  }
  if (!FORMATS.includes(format)) throw invalid(`format must be one of: ${FORMATS.join(', ')}.`)
  if (preset !== undefined && !PRESETS.includes(preset)) throw invalid(`preset must be one of: ${PRESETS.join(', ')}.`)
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw invalid('options must be an object.')
  if (typeof overwrite !== 'boolean') throw invalid('overwrite must be true or false.')
  if (png_longest_side !== undefined) {
    if (format !== 'png') throw invalid('png_longest_side only applies to the png format.')
    if (!Number.isInteger(png_longest_side) || png_longest_side < 1) {
      throw invalid('png_longest_side must be a whole number of pixels.')
    }
  }
  return {
    input: toPath(input_path),
    output: output_path === undefined ? undefined : toPath(output_path),
    format,
    options: preset === undefined ? options : { ...options, preset },
    pngLongestSide: png_longest_side,
    overwrite,
  }
}

/**
 * On Windows, opening \\host\share signs in to that host with the user's
 * credentials, so network and device paths are refused before anything reads them.
 */
export function toPath(value, platform = process.platform) {
  const path = value.startsWith('~/') ? join(homedir(), value.slice(2)) : resolve(value)
  if (platform === 'win32' && [value, path].some((name) => /^[\\/]{2}/.test(name))) {
    throw invalid('Network and device paths are not supported. Use a file on a local drive.')
  }
  return path
}

/**
 * Only files that start like an image are sent. An agent can be talked into
 * naming any path, and a key file or a document must not leave the computer.
 */
function imageType(bytes) {
  const ascii = (start, end) => bytes.subarray(start, end).toString('latin1')
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  // "BM" alone is two letters of text; the four reserved bytes after the size are zero.
  if (ascii(0, 2) === 'BM' && bytes.length > 26 && bytes.readUInt32LE(6) === 0) return 'image/bmp'
  return undefined
}

async function readImage(path) {
  let info
  try {
    info = await stat(path)
  } catch {
    throw new ToolError('FILE_NOT_FOUND', `There is no readable file at ${path}.`)
  }
  if (!info.isFile()) throw new ToolError('FILE_NOT_FOUND', `${path} is not a file.`)
  if (info.size > MAX_IMAGE_BYTES) throw new ToolError('PAYLOAD_TOO_LARGE', 'The image is larger than 20 MB.')

  let bytes
  try {
    bytes = await readFile(path)
  } catch {
    throw new ToolError('FILE_NOT_FOUND', `${path} can't be read.`)
  }
  const type = imageType(bytes)
  if (type === undefined) {
    throw new ToolError('UNSUPPORTED_INPUT_FORMAT', `${path} is not a PNG, JPG, WebP, BMP or GIF image. It was not sent.`)
  }
  return { bytes, type }
}

/** Checked before the conversion, so a bad path never costs an image. */
async function checkOutput({ input, output, format, overwrite }) {
  const target = output ?? join(dirname(input), `${basename(input, extname(input))}.${format}`)
  if (extname(target).toLowerCase() !== `.${format}`) throw invalid(`output_path must end in .${format}.`)

  const folder = await stat(dirname(target)).catch(() => undefined)
  if (!folder?.isDirectory()) throw new ToolError('FOLDER_NOT_FOUND', `The folder ${dirname(target)} doesn't exist.`)

  // `lstat` sees the link itself, also one that points nowhere yet. Following it
  // could write to a file whose name was never checked.
  const existing = await lstat(target).catch(() => undefined)
  if (existing !== undefined) {
    if (existing.isSymbolicLink()) {
      throw new ToolError('FILE_EXISTS', `${target} is a link to another file. Set a different output_path.`)
    }
    if (!existing.isFile()) throw new ToolError('FILE_EXISTS', `${target} is not a file. Set a different output_path.`)
    if ((await realpath(target)) === (await realpath(input))) {
      throw new ToolError('FILE_EXISTS', 'The result would replace the source image. Set a different output_path.')
    }
    if (!overwrite) {
      throw new ToolError('FILE_EXISTS', `${target} already exists. Set another output_path, or overwrite to true.`)
    }
  }
  return target
}

async function save(target, bytes, overwrite) {
  // `wx` refuses a file or link that appeared while the image was being converted.
  if (!overwrite) return writeFile(target, bytes, { flag: 'wx' })
  // Renaming replaces whatever has that name, and never writes through a link.
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, bytes, { flag: 'wx' })
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

async function request(url, init) {
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new ToolError('TIMEOUT', 'vectortrace.app took too long to answer.')
    throw new ToolError('NETWORK_ERROR', "vectortrace.app can't be reached. Check the internet connection.")
  }
}

async function refusal(response) {
  const body = await response.json().catch(() => undefined)
  const error = body?.error ?? body
  const code = typeof error?.code === 'string' ? error.code : `HTTP_${response.status}`
  const message = typeof error?.message === 'string' ? error.message : 'The conversion failed.'
  const wait = response.headers.get('retry-after')
  return new ToolError(code, wait === null ? message : `${message} Try again in ${wait} seconds.`)
}

export async function convertFile(args, { apiKey, baseUrl, userAgent }) {
  const call = checkArguments(args)
  if (apiKey === undefined) {
    throw new ToolError(
      'UNAUTHORIZED',
      'Converting needs a vectortrace Pro API key. Create one at https://vectortrace.app/account and set it as VECTORTRACE_API_KEY in the MCP server configuration. Nothing was sent.',
    )
  }
  const image = await readImage(call.input)
  const target = await checkOutput(call)

  const form = new FormData()
  // The file name stays here: the API doesn't need it.
  form.set('image', new Blob([image.bytes], { type: image.type }), 'image')
  form.set('options', JSON.stringify(call.options))
  form.set('format', call.format)
  if (call.pngLongestSide !== undefined) form.set('pngLongestSide', String(call.pngLongestSide))

  const response = await request(`${baseUrl}/api/v1/vectorize`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, accept: '*/*', 'user-agent': userAgent },
    body: form,
  })
  if (!response.ok) throw await refusal(response)

  const bytes = Buffer.from(await response.arrayBuffer())
  try {
    await save(target, bytes, call.overwrite)
  } catch (error) {
    throw new ToolError('WRITE_FAILED', `The image was converted, but ${target} can't be written (${error.code}).`)
  }
  const remaining = response.headers.get('x-ratelimit-remaining')
  const saved = `Saved ${target} (${bytes.length.toLocaleString('en-US')} bytes).`
  return {
    content: [{ type: 'text', text: remaining === null ? saved : `${saved} ${remaining} calls left this hour.` }],
  }
}

/** The two read-only tools are answered by the hosted server, so their data never goes stale here. */
export async function readHostedTool(name, { apiKey, baseUrl, userAgent }) {
  const response = await request(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      'user-agent': userAgent,
      ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
  })
  if (!response.ok) throw await refusal(response)
  const body = await response.json().catch(() => undefined)
  if (!Array.isArray(body?.result?.content)) {
    throw new ToolError('NETWORK_ERROR', body?.error?.message ?? 'vectortrace.app sent an answer this server can\'t read.')
  }
  const { content, isError } = body.result
  return isError ? { content, isError } : { content }
}
