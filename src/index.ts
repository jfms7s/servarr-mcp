#!/usr/bin/env node
import { ConfigError, loadConfig, weakTokenWarning, type ServarrConfig } from './config.js';
import { createServer } from './mcp/server.js';
import { startHttp, startStdio } from './mcp/transport.js';
import { PRODUCTS } from './products.js';
import { describeSelection } from './mcp/groups.js';
import { buildToolSets, type ToolSets } from './tools.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const tools = buildToolSets(config);
  if (tools.full.length === 0)
    throw new ConfigError(
      `SERVARR_MCP_TOOL_GROUPS/SERVARR_MCP_READ_ONLY leave none of the ${tools.available} tools (${describeSelection(config.toolSelection)})`,
    );

  // stdout carries the MCP protocol on the stdio transport, so log to stderr.
  console.error(`servarr-mcp: ${startupSummary(config, tools)}`);

  if (config.transport === 'http') {
    for (const [token, variable] of [
      [config.token, 'SERVARR_MCP_TOKEN'],
      [config.readonlyToken, 'SERVARR_MCP_TOKEN_READONLY'],
    ] as const) {
      const warning = weakTokenWarning(token, variable);
      if (warning) console.error(`servarr-mcp: warning: ${warning}`);
    }

    const http = await startHttp(
      (scope) => createServer(scope === 'full' ? tools.full : tools.readOnly),
      {
        port: config.port,
        host: config.host,
        token: config.token,
        readonlyToken: config.readonlyToken,
      },
    );
    console.error(`servarr-mcp: http transport listening on ${config.host}:${config.port}`);

    // PID 1 gets no default signal handling, so SIGTERM needs explicit handlers.
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => {
        // Don't let a stuck connection hold the pod open for the whole grace
        // period; close() resolving first cancels this.
        const forceExit = setTimeout(() => process.exit(0), 5000);
        forceExit.unref();
        void http.close().then(
          () => process.exit(0),
          (error: unknown) => {
            console.error(error);
            process.exit(1);
          },
        );
      });
    }
  } else {
    await startStdio(createServer(tools.full));
  }
}

function startupSummary(config: ServarrConfig, tools: ToolSets): string {
  const enabled = PRODUCTS.filter((product) => config[product.id]).map((product) => product.label);
  const readonlyToken =
    config.transport === 'http' && config.readonlyToken
      ? `; read-only token: ${tools.readOnly.length} tools`
      : '';
  return (
    `${tools.full.length} of ${tools.available} tools from ${enabled.join(', ')} ` +
    `(${describeSelection(config.toolSelection)})${readonlyToken}`
  );
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(`servarr-mcp: ${error.message}`);
    process.exit(2);
  }
  console.error(error);
  process.exit(1);
});
