#!/usr/bin/env node
import { ConfigError, loadConfig } from './config.js';
import { createServer } from './mcp/server.js';
import { startHttp, startStdio } from './mcp/transport.js';
import { startupReport } from './startup.js';
import { buildToolSets } from './tools.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const tools = buildToolSets(config);
  const report = startupReport(config, tools);

  // stdout carries the MCP protocol on the stdio transport, so log to stderr.
  console.error(`servarr-mcp: ${report.summary}`);
  for (const warning of report.warnings) console.error(`servarr-mcp: warning: ${warning}`);

  if (config.transport === 'http') {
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

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(`servarr-mcp: ${error.message}`);
    process.exit(2);
  }
  console.error(error);
  process.exit(1);
});
