// Figma Plugin code - runs in the plugin context
// Receives commands from the HTML UI via postMessage, executes them, returns results

figma.showUI(__html__, { width: 400, height: 500 });

figma.ui.onmessage = async function(msg) {
  if (msg.type === 'execute') {
    try {
      // The code from the MCP call runs directly in the plugin context
      // It has full access to the Figma Plugin API
      // We wrap it in eval with async support
      const result = await (0, eval)(`
        (async function() {
          ${msg.code}
        })()
      `);
      // Send result back to the HTML UI, which forwards via WebSocket
      figma.ui.postMessage({
        type: 'result',
        id: msg.id,
        success: true,
        result: result
      });
    } catch (error) {
      figma.ui.postMessage({
        type: 'result',
        id: msg.id,
        success: false,
        error: error.message || String(error),
        stack: error.stack
      });
    }
  }
};
