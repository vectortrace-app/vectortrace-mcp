# vectortrace MCP server

Convert image files on your computer to SVG, PDF, EPS, or DXF from Claude, Cursor, VS Code, or any other MCP client.

The server reads a PNG, JPG, WebP, BMP, or GIF file, sends it to the [vectortrace API](https://vectortrace.app/api), and saves the vector file to disk. The result is real paths that you can edit in Illustrator, Inkscape, Figma, CAD, or cutter software.

**It needs a paid API key.** Converting uses the vectortrace API, which is part of [vectortrace Pro](https://vectortrace.app/pricing). You can see results for your own images first, for free and without an account, in the [web converter](https://vectortrace.app/app).

## Set up

1. Create an API key on your [vectortrace account page](https://vectortrace.app/account).
2. Add the server to your client. You need Node.js 20 or newer.

Claude Code:

```bash
claude mcp add vectortrace --env VECTORTRACE_API_KEY=vt_YOUR_KEY -- npx -y github:vectortrace-app/vectortrace-mcp
```

Claude Desktop, Cursor, and other clients that read `mcpServers`:

```json
{
  "mcpServers": {
    "vectortrace": {
      "command": "npx",
      "args": ["-y", "github:vectortrace-app/vectortrace-mcp"],
      "env": { "VECTORTRACE_API_KEY": "vt_YOUR_KEY" }
    }
  }
}
```

Then ask for what you need:

- "Convert `~/Desktop/logo.png` to SVG."
- "Turn `sketch.jpg` into a DXF for my laser cutter."
- "Make an EPS of `badge.png` with no more than four colours and no background."

## Tools

| Tool | What it does |
| --- | --- |
| `vectorize_file` | Converts one image file and saves the result. |
| `list_presets_and_formats` | Lists the presets, their option values, and the formats. Works without a key. |
| `get_limits` | Shows the limits for your key, and checks that the key works. |

`vectorize_file` takes these arguments:

| Argument | Meaning |
| --- | --- |
| `input_path` | The image file. Required. |
| `output_path` | Where to save the result. The default is next to the image, with the new extension. |
| `format` | `svg` (default), `pdf`, `eps`, `dxf`, or `png`. |
| `preset` | `logo` (default), `line-art`, `photo`, `embroidery`, `vinyl`, or `laser`. |
| `options` | Values that override the preset, such as `{"colors": 4, "removeBackground": true}`. |
| `png_longest_side` | The longest side in pixels, for `png` only. |
| `overwrite` | Set to `true` to replace an existing file. The default is `false`. |

## Your files

- The image is sent to vectortrace.app to be converted. The [web converter](https://vectortrace.app/app) is different: it runs in your browser and doesn't upload the image.
- Only files that start like an image are sent. Anything else is refused on your computer, even if its name ends in `.png`.
- The file name and path aren't sent.
- The server doesn't replace an existing file unless you ask for it, and it never replaces the source image. It also never writes through a link to another file.
- The [privacy policy](https://vectortrace.app/legal/privacy) explains how the API handles images.

## Limits

An image can be up to 20 MB and 16 megapixels. Your plan includes a number of images each month. Further images are billed, up to the monthly limit that you set on your account page. Current numbers are on the [API page](https://vectortrace.app/api).

## Try it on Glama

[![vectortrace MCP server](https://glama.ai/mcp/servers/vectortrace-app/vectortrace-mcp/badges/score.svg)](https://glama.ai/mcp/servers/vectortrace-app/vectortrace-mcp)

On the [Glama listing](https://glama.ai/mcp/servers/vectortrace-app/vectortrace-mcp), you can browse the server's tools, check its quality score, and test it online with the MCP Inspector before you install it.

## Use the hosted server instead

If your client supports remote servers, you don't need to install anything. Connect to `https://vectortrace.app/mcp` and send your key as the header `Authorization: Bearer vt_YOUR_KEY`. The hosted server takes an image URL or base64 data and returns the file in the conversation. This package works with files on your disk instead.

The hosted server is in the official MCP registry as `app.vectortrace/vectorize`. You can browse its tools and quality score on [Glama](https://glama.ai/mcp/connectors/app.vectortrace/vectorize). For more information, see the [MCP documentation](https://vectortrace.app/api#mcp).

## Development

The server has no dependencies. Run the tests with:

```bash
npm test
```

Report problems in the [issue tracker](https://github.com/vectortrace-app/vectortrace-mcp/issues) or email hello@vectortrace.app.

## License

MIT, see [LICENSE](LICENSE). The license covers this MCP server. The tracing engine and the API are a commercial service.
