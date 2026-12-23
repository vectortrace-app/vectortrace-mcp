import { convertFile, readHostedTool, ToolError } from './vectortrace.js'

export const VERSION = '1.0.1'
const DEFAULT_BASE_URL = 'https://vectortrace.app'

/** Newest first. An `initialize` that names another revision gets the newest. */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

const INSTRUCTIONS =
  'Converts image files on this computer into vector files. Call list_presets_and_formats to choose a preset, then vectorize_file with the path of the image. Converting needs a vectortrace Pro API key in the VECTORTRACE_API_KEY environment variable; keys are created at https://vectortrace.app/account.'

const TOOLS = [
  {
    name: 'vectorize_file',
    title: 'Vectorize an image file',
    description: `Convert an image file on this computer (PNG, JPG, WebP, BMP or GIF) into a vector file and save it to disk. Output formats: svg, pdf, eps, dxf, png (png is the traced result drawn as pixels again). The result is real paths, editable in Illustrator, Inkscape, Figma, CAD or cutter software.

Use it when the user has an image file and wants a logo or icon as SVG, a drawing for a laser cutter or plotter, or artwork for vinyl, embroidery or print.

The image is sent to vectortrace.app to be converted. The result is saved next to the image with the new extension, or at output_path. An existing file is only replaced when overwrite is true, and the source image is never replaced. Returns the path and size of the saved file, not its content.

Needs a vectortrace Pro API key in VECTORTRACE_API_KEY. Images can be up to 20 MB and 16 megapixels. Each conversion counts towards the images included in the plan; further images are billed to the key's account, up to the monthly limit its owner sets.`,
    inputSchema: {
      type: 'object',
      properties: {
        input_path: {
          type: 'string',
          minLength: 1,
          description: 'Path of the image file. Absolute, relative to the working directory, or starting with ~/.',
        },
        output_path: {
          type: 'string',
          minLength: 1,
          description:
            'Where to save the result. The extension must match the format. Omit to save next to the image.',
        },
        format: {
          type: 'string',
          enum: ['svg', 'pdf', 'eps', 'dxf', 'png'],
          default: 'svg',
          description: 'Output format. Default svg.',
        },
        preset: {
          type: 'string',
          enum: ['logo', 'line-art', 'photo', 'embroidery', 'vinyl', 'laser'],
          default: 'logo',
          description: 'The kind of image or job. Default logo.',
        },
        options: {
          type: 'object',
          description:
            'Tracing options that override the preset, for example {"colors": 8, "removeBackground": true}. The available fields and their values for each preset are in the list_presets_and_formats result.',
        },
        png_longest_side: {
          type: 'integer',
          minimum: 1,
          description: 'PNG output only: the longest side in pixels. Omit for the size of the source.',
        },
        overwrite: {
          type: 'boolean',
          default: false,
          description: 'Replace a file that already exists at the output path. Default false.',
        },
      },
      required: ['input_path'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Vectorize an image file',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'list_presets_and_formats',
    title: 'List presets and formats',
    description:
      'List the tracing presets (what each is for, and its full option values) and the accepted input and output formats. Use it to find the preset or format that fits the job. Needs no API key and does not count against any limit.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      title: 'List presets and formats',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'get_limits',
    title: 'Get limits',
    description:
      'Report the limits that apply to the configured API key: image bytes and pixels, calls per hour and time per conversion. Use it to check that the key works. It does not use up a conversion.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      title: 'Get limits',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
]

export function createServer({ apiKey, baseUrl } = {}) {
  const config = {
    apiKey: apiKey?.trim() || undefined,
    baseUrl: checkedBaseUrl(baseUrl?.trim() || DEFAULT_BASE_URL),
    userAgent: `vectortrace-mcp/${VERSION}`,
  }

  async function callTool(name, args) {
    try {
      if (name === 'vectorize_file') return await convertFile(args, config)
      return await readHostedTool(name, config)
    } catch (error) {
      if (!(error instanceof ToolError)) throw error
      return { isError: true, content: [{ type: 'text', text: `${error.code}: ${error.message}` }] }
    }
  }

  async function handle(message) {
    const { id, method, params = {} } = message
    // No id means a notification: MCP forbids answering those.
    if (id === undefined) return null
    switch (method) {
      case 'initialize': {
        const asked = params.protocolVersion
        return ok(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'vectortrace-mcp', title: 'vectortrace', version: VERSION },
          instructions: INSTRUCTIONS,
        })
      }
      case 'ping':
        return ok(id, {})
      case 'tools/list':
        return ok(id, { tools: TOOLS })
      case 'tools/call': {
        if (!TOOLS.some((tool) => tool.name === params.name)) {
          return fail(id, -32602, `Unknown tool: ${params.name}`)
        }
        return ok(id, await callTool(params.name, params.arguments ?? {}))
      }
      default:
        return fail(id, -32601, `Method not found: ${method}`)
    }
  }

  return {
    async handleLine(line) {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return fail(null, -32700, 'Parse error')
      }
      if (message === null || typeof message !== 'object' || Array.isArray(message)) {
        return fail(null, -32600, 'Invalid request')
      }
      // A reply to a request this server never sends.
      if (typeof message.method !== 'string') {
        return 'result' in message || 'error' in message
          ? null
          : fail(message.id ?? null, -32600, 'Invalid request')
      }
      try {
        return await handle(message)
      } catch (error) {
        console.error(error)
        return fail(message.id ?? null, -32603, 'Internal error')
      }
    },
  }
}

/** The API key travels with every request, so it only goes over https (or to this machine). */
function checkedBaseUrl(value) {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('VECTORTRACE_BASE_URL must start with https://')
  }
  return url.origin
}

const ok = (id, result) => ({ jsonrpc: '2.0', id, result })
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
