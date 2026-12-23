#!/usr/bin/env node
import { createInterface } from 'node:readline'

import { createServer } from './server.js'

const server = createServer({
  apiKey: process.env.VECTORTRACE_API_KEY,
  baseUrl: process.env.VECTORTRACE_BASE_URL,
})

// MCP over stdio is one JSON-RPC message per line. stdout carries nothing else.
const pending = new Set()
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })

lines.on('line', (line) => {
  if (line.trim() === '') return
  const job = server.handleLine(line).then((reply) => {
    if (reply !== null) process.stdout.write(`${JSON.stringify(reply)}\n`)
  })
  pending.add(job)
  job.finally(() => pending.delete(job))
})

lines.on('close', async () => {
  await Promise.allSettled([...pending])
})
