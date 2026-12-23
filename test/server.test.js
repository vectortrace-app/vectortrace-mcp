import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createServer } from '../src/server.js'
import { toPath } from '../src/vectortrace.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>'
const KEY = 'vt_test'

let api, baseUrl, folder, requests, answer

before(async () => {
  api = createHttpServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    requests.push({ url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString('latin1') })
    answer(response)
  })
  await new Promise((done) => api.listen(0, '127.0.0.1', done))
  baseUrl = `http://127.0.0.1:${api.address().port}`
})
after(() => api.close())

beforeEach(async (t) => {
  requests = []
  answer = (response) => response.writeHead(200, { 'x-ratelimit-remaining': '599' }).end(SVG)
  folder = await mkdtemp(join(tmpdir(), 'vectortrace-mcp-'))
  await writeFile(join(folder, 'logo.png'), PNG)
  const created = folder
  t.after?.(() => rm(created, { recursive: true, force: true }))
})

async function send(method, params, apiKey = KEY) {
  const server = createServer({ apiKey, baseUrl })
  return server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))
}
async function convert(args, apiKey) {
  const reply = await send('tools/call', { name: 'vectorize_file', arguments: args }, apiKey)
  return { failed: reply.result.isError === true, text: reply.result.content[0].text }
}
const at = (name) => join(folder, name)

test('converts a file and saves it next to the image', async () => {
  const result = await convert({ input_path: at('logo.png'), preset: 'laser', options: { colors: 4 } })
  assert.equal(result.failed, false, result.text)
  assert.equal(await readFile(at('logo.svg'), 'utf8'), SVG)
  const [request] = requests
  assert.equal(request.url, '/api/v1/vectorize')
  assert.equal(request.headers.authorization, `Bearer ${KEY}`)
  assert.match(request.body, /\{"colors":4,"preset":"laser"\}/)
  assert.doesNotMatch(request.body, /logo\.png/)
})

test('sends nothing without a key', async () => {
  const result = await convert({ input_path: at('logo.png') }, '')
  assert.match(result.text, /^UNAUTHORIZED/)
  assert.equal(requests.length, 0)
})

test('never sends a file that is not an image, whatever its name', async () => {
  await writeFile(at('secret.png'), 'PRIVATE KEY')
  await writeFile(at('letter.bmp'), 'BMX is a kind of bicycle, and this is a text file.')
  for (const name of ['secret.png', 'letter.bmp']) {
    assert.match((await convert({ input_path: at(name) })).text, /^UNSUPPORTED_INPUT_FORMAT/)
  }
  assert.equal(requests.length, 0)
})

test('keeps an existing file unless overwrite is true, and checks before converting', async () => {
  await writeFile(at('logo.svg'), 'mine')
  assert.match((await convert({ input_path: at('logo.png') })).text, /^FILE_EXISTS/)
  assert.equal(requests.length, 0)
  assert.equal(await readFile(at('logo.svg'), 'utf8'), 'mine')
  assert.equal((await convert({ input_path: at('logo.png'), overwrite: true })).failed, false)
  assert.equal(await readFile(at('logo.svg'), 'utf8'), SVG)
  assert.deepEqual((await readdir(folder)).sort(), ['logo.png', 'logo.svg'])
})

test('does not write through a link, before or during a conversion', async () => {
  await writeFile(at('.zshrc'), 'mine')
  await symlink(at('.zshrc'), at('logo.svg'))
  await symlink(at('nowhere'), at('dangling.svg'))
  for (const output_path of [at('logo.svg'), at('dangling.svg')]) {
    assert.match((await convert({ input_path: at('logo.png'), output_path, overwrite: true })).text, /^FILE_EXISTS/)
  }
  assert.equal(requests.length, 0)

  for (const overwrite of [true, false]) {
    const target = at(`late-${overwrite}.svg`)
    answer = (response) => symlink(at('.zshrc'), target).then(() => response.writeHead(200).end(SVG))
    await convert({ input_path: at('logo.png'), output_path: target, overwrite })
  }
  assert.equal(await readFile(at('.zshrc'), 'utf8'), 'mine')
  assert.equal(existsSync(at('nowhere')), false)
})

test('refuses network paths on Windows', () => {
  for (const path of ['\\\\host\\share\\a.png', '//host/share/a.png', '\\/host/a.png', '\\\\?\\UNC\\host\\a.png']) {
    assert.throws(() => toPath(path, 'win32'), /Network and device paths/)
  }
})

test('never replaces the source image', async () => {
  const result = await convert({ input_path: at('logo.png'), format: 'png', overwrite: true })
  assert.match(result.text, /^FILE_EXISTS/)
  assert.deepEqual(await readFile(at('logo.png')), PNG)
})

test('refuses bad arguments before sending', async () => {
  const cases = [
    {},
    { input_path: at('logo.png'), format: 'ai' },
    { input_path: at('logo.png'), preset: 'cartoon' },
    { input_path: at('logo.png'), png_longest_side: 100 },
    { input_path: at('logo.png'), output_path: at('.zshrc') },
    { input_path: at('logo.png'), colour: 3 },
  ]
  for (const args of cases) assert.match((await convert(args)).text, /^VALIDATION_ERROR/)
  assert.match((await convert({ input_path: at('none.png') })).text, /^FILE_NOT_FOUND/)
  assert.match((await convert({ input_path: at('logo.png'), output_path: at('no/x.svg') })).text, /^FOLDER_NOT_FOUND/)
  assert.equal(requests.length, 0)
})

test('passes on the API error and the time to wait, and saves nothing', async () => {
  answer = (response) =>
    response
      .writeHead(503, { 'content-type': 'application/json', 'retry-after': '7' })
      .end(JSON.stringify({ error: { code: 'ENGINE_BUSY', message: 'Busy.' } }))
  const result = await convert({ input_path: at('logo.png') })
  assert.equal(result.text, 'ENGINE_BUSY: Busy. Try again in 7 seconds.')
  assert.equal(existsSync(at('logo.svg')), false)
})

test('does not follow a redirect with the key', async () => {
  answer = (response) => response.writeHead(307, { location: `${baseUrl}/elsewhere` }).end()
  assert.match((await convert({ input_path: at('logo.png') })).text, /^NETWORK_ERROR/)
  assert.equal(requests.length, 1)
})

test('only talks https outside this computer', () => {
  assert.throws(() => createServer({ apiKey: KEY, baseUrl: 'http://example.com' }), /https/)
})

test('speaks the protocol', async () => {
  const hello = await send('initialize', { protocolVersion: '2025-06-18' })
  assert.equal(hello.result.protocolVersion, '2025-06-18')
  assert.equal((await send('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25')
  assert.deepEqual((await send('ping')).result, {})
  assert.equal((await send('tools/list')).result.tools.length, 3)
  assert.equal((await send('nope')).error.code, -32601)
  assert.equal((await send('tools/call', { name: 'nope' })).error.code, -32602)
  const server = createServer()
  assert.equal((await server.handleLine('{')).error.code, -32700)
  assert.equal(await server.handleLine('{"jsonrpc":"2.0","method":"notifications/initialized"}'), null)
})

test('runs over stdio and answers before it exits', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/index.js', import.meta.url))], {
    env: { ...process.env, VECTORTRACE_API_KEY: KEY, VECTORTRACE_BASE_URL: baseUrl },
  })
  let output = ''
  child.stdout.on('data', (data) => (output += data))
  child.stdin.end(
    `${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'vectorize_file', arguments: { input_path: at('logo.png') } } })}\n`,
  )
  const code = await new Promise((done) => child.on('close', done))
  assert.equal(code, 0)
  assert.equal(JSON.parse(output).id, 9)
  assert.equal(await readFile(at('logo.svg'), 'utf8'), SVG)
})
