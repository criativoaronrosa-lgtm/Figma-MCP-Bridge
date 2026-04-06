# Figma MCP Bridge — use_figma

A local HTTP bridge that connects **Claude Code** (or any MCP-compatible AI assistant) to the **Figma Plugin API**, enabling real-time creation, modification, and inspection of Figma files via natural language.

## Overview

This bridge allows AI coding assistants to programmatically interact with Figma through a lightweight HTTP server. Commands written in JavaScript are executed inside the Figma Plugin context, giving full access to the [Figma Plugin API](https://www.figma.com/plugin-docs/).

**Capabilities:**
- Create frames, components, text, shapes, and auto-layout containers
- Build component sets with variants and custom properties (TEXT, BOOLEAN, INSTANCE_SWAP)
- Manage design tokens: variables, collections, modes, and aliases
- Apply styles (paint, text, effect styles)
- Inspect and traverse existing file structure
- Bind variables to node properties (width, fill color, gap, etc.)

## Architecture

```
AI Assistant (Claude Code)
         │
         │  use_figma tool
         ▼
┌──────────────────────┐     HTTP      ┌───────────────────────┐
│  MCP Server (stdio)  │ ◄──────────► │  Standalone Bridge    │
│  (managed by client) │              │  localhost:4567       │
└──────────────────────┘              └──────────┬────────────┘
                                                 │
                                       ┌─────────┴─────────┐
                                       │                   │
                              GET /command        POST /result
                                       │                   │
                                       ▼                   ▲
                              ┌────────────────────────────┐
                              │   Figma Plugin (UI Panel)  │
                              │                            │
                              │  1. Polls GET /command     │
                              │  2. Routes to code.js      │
                              │  3. Posts result back      │
                              └────────────────────────────┘
```

## Project Structure

```
figma-use-mcp/
├── standalone_bridge.js          # Main HTTP server (port 4567)
├── server.js                     # Original MCP stdio server
├── README.md                     # This documentation
├── plugin/                       # Figma plugin source
│   ├── manifest.json             # Plugin configuration
│   ├── code.js                   # Plugin entry — executes Figma API commands
│   └── index.html                # UI panel — handles bridge communication
├── package.json                  # Dependencies (@modelcontextprotocol/sdk)
└── node_modules/
```

## Quick Start

### 1. Install Dependencies

```bash
cd figma-use-mcp
npm install
```

### 2. Start the Bridge Server

```bash
node standalone_bridge.js
```

The server will listen on `http://localhost:4567`.

### 3. Install the Plugin in Figma

1. Open Figma Desktop
2. Navigate to **Plugins → Development → Import plugin from manifest...**
3. Select the `plugin/manifest.json` file
4. The plugin panel will open — it should display a green dot when connected

### 4. Send Commands

```bash
# Test the connection
curl -s -X POST http://localhost:4567/run \
  -H "Content-Type: application/json" \
  -d '{"command":"return figma.root.children.length"}'
```

## Endpoints

| Method | Path     | Used By | Description |
|--------|----------|---------|-------------|
| `POST` | `/run`   | CLI     | Submit JS code, blocks until Figma returns a result |
| `POST` | `/register` | Plugin | Register the plugin with the bridge |
| `GET`  | `/command`  | Plugin | Long-poll (30s) for the next command to execute |
| `POST` | `/result`   | Plugin | Post the execution result back |

## Usage Examples

### Create a Frame

```javascript
const frame = figma.createFrame();
frame.name = "My Frame";
frame.resize(400, 300);
return { id: frame.id };
```

### Create a Button Component with Text Property

```javascript
const comp = figma.createComponent();
comp.name = "Button";
comp.cornerRadius = 8;
comp.layoutMode = "HORIZONTAL";
comp.paddingLeft = 16;
comp.paddingRight = 16;
comp.paddingTop = 12;
comp.paddingBottom = 12;
comp.fills = [{ type: "SOLID", color: { r: 0.09, g: 0.47, b: 0.95 } }];

await figma.loadFontAsync({ family: "Inter", style: "Medium" });

const labelKey = comp.addComponentProperty("Label", "TEXT", "Button");
const text = figma.createText();
text.fontName = { family: "Inter", style: "Medium" };
text.characters = "Button";
text.fontSize = 14;
text.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
comp.appendChild(text);
text.layoutSizingHorizontal = "FILL";
text.componentPropertyReferences = { characters: labelKey };

return { id: comp.id, labelKey };
```

### Inspect File Structure

```javascript
const pages = figma.root.children.map(p => ({
  name: p.name,
  id: p.id,
  children: p.children.length
}));
return pages;
```

## MCP Configuration (Claude Code)

Add to `~/.claude/settings.json`:

```json
{
  "mcpServers": {
    "use_figma": {
      "command": "node",
      "args": ["path/to/figma-use-mcp/standalone_bridge.js"]
    }
  }
}
```

## Known Figma API Constraints

- `figma.notify()` is **not implemented** — use `return` for output
- `getPluginData()` / `setPluginData()` are **not supported** — use `getSharedPluginData()` instead
- `console.log()` output is **not returned** — always use `return`
- Colors use **0–1 range** (not 0–255): `{r: 1, g: 0, b: 0}` = red
- Fills/strokes are **read-only arrays** — clone, modify, reassign
- `figma.loadFontAsync()` **must** be called before any text operations
- `figma.currentPage` resets between invocations — use `await figma.setCurrentPageAsync(page)`
- `layoutSizingHorizontal/Vertical = 'FILL'` must be set **after** `parent.appendChild(child)`
- `figma.resize()` must be called **before** setting sizing modes

## Troubleshooting

### "Disconnected — retrying in 2s"

The bridge server is not running. Start it with `node standalone_bridge.js`.

### "Poll error: Failed to fetch"

Server crashed or port is occupied. Kill stale processes and restart:

```bash
lsof -ti :4567 | xargs kill 2>/dev/null
node standalone_bridge.js
```

### "Timed out after 60s"

Command was sent but no result returned. Check that:
- Plugin panel is still open in Figma
- The code didn't throw an unhandled error
- The Figma file is still loaded

### "figma is not defined"

Code executed in the iframe context instead of `code.js`. Ensure the message pipeline (`index.html` → `code.js` → result) is working.

## Security

> **This tool is intended for local development only.**

- The bridge server binds exclusively to `127.0.0.1` (localhost) and is **not accessible from the network**.
- Commands sent to `/run` are executed as JavaScript inside the Figma plugin context via `eval()`. This is intentional — it is how the Figma Plugin API is accessed — but it means **you should never expose port 4567 to untrusted networks or users**.
- There is no authentication. If you need to expose the bridge on a shared machine, add a reverse proxy with authentication in front of it.
- The default port can be changed via the `BRIDGE_PORT` environment variable:
  ```bash
  BRIDGE_PORT=5000 node standalone_bridge.js
  ```

## License

MIT
