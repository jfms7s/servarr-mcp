import { createRequire } from 'node:module';
import { McpServer, type ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { buildInstructions } from '../instructions.js';
import { withRequestSignal } from '../http/cancellation.js';
import { describeError } from '../http/errors.js';
import { buildPrompts } from '../prompts.js';
import { annotationsFor, type ToolDefinition } from './types.js';

// Read at runtime: package.json sits outside rootDir, so a JSON import would nest the output.
const { version } = createRequire(import.meta.url)('../../package.json') as { version: string };

const MAX_RESULT_CHARS = 50_000;

export function toolResult(
  value: unknown,
  toolName?: string,
): { content: Array<{ type: 'text'; text: string }>; isError?: true } {
  const text = value === undefined ? 'Success.' : JSON.stringify(value);
  if (text.length > MAX_RESULT_CHARS) {
    const subject = toolName ? `${toolName} result` : 'Result';
    return {
      content: [
        {
          type: 'text',
          text:
            `${subject} too large (${text.length} characters, limit ${MAX_RESULT_CHARS}). ` +
            'Narrow it with limit/offset or a filter.',
        },
      ],
      isError: true,
    };
  }
  return { content: [{ type: 'text', text }] };
}

export function createServer(tools: ToolDefinition[]): McpServer {
  const instructions = buildInstructions(tools);
  const server = new McpServer(
    { name: 'servarr-mcp', version },
    instructions ? { instructions } : undefined,
  );

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: z.object(tool.inputSchema),
        annotations: annotationsFor(tool.effect),
      },
      async (args: Record<string, unknown>, context: ServerContext) => {
        const signal = context.mcpReq.signal;
        try {
          const value = await withRequestSignal(signal, () => tool.handler(args, { signal }));
          return toolResult(value, tool.name);
        } catch (error) {
          return {
            content: [{ type: 'text' as const, text: describeError(error) }],
            isError: true,
          };
        }
      },
    );
  }

  // Built from the same tool list, so a prompt never names a tool this server lacks.
  for (const prompt of buildPrompts(tools)) {
    const config = { title: prompt.title, description: prompt.description };
    const result = (args: Record<string, string | undefined>) => ({
      messages: [
        { role: 'user' as const, content: { type: 'text' as const, text: prompt.render(args) } },
      ],
    });
    if (prompt.argsSchema) {
      server.registerPrompt(prompt.name, { ...config, argsSchema: prompt.argsSchema }, result);
    } else {
      server.registerPrompt(prompt.name, config, () => result({}));
    }
  }

  return server;
}
