import type { ToolDefinition } from '../../src/mcp/types.js';

/** The tool called `name`; a missing one is a test bug, so it throws instead of returning undefined. */
export function findTool(tools: ToolDefinition[], name: string): ToolDefinition {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool named ${name}`);
  return tool;
}

/** A lookup over `tools`, for tests that pick several tools out of one product's set. */
export function toolLookup(tools: ToolDefinition[]) {
  return (name: string) => findTool(tools, name);
}
