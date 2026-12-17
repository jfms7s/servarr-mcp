import type { z, ZodRawShape } from 'zod';
import type { ToolGroup } from './groups.js';

/**
 * What a tool does to the media stack, declared on every tool so none is added
 * unclassified. MCP clients read the derived annotations to decide what to
 * auto-approve.
 * - read: changes nothing (lists, lookups, release and indexer searches).
 * - write: changes state in a way that adds or can be undone (add, monitor, run a command).
 * - destructive: deletes, or rewrites records and paths (delete, update, bulk edit, grab, import).
 */
type ToolEffect = 'read' | 'write' | 'destructive';

interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

/** Per-call context passed to a tool handler. */
export interface ToolContext {
  /** Fires when the MCP client cancels the call. Upstream fetches already honour it. */
  signal?: AbortSignal;
}

/**
 * A tool's effect and group together. A read tool is always in the `read` group and nothing
 * else is, so the group (which SERVARR_MCP_TOOL_GROUPS filters on) can't drift from the effect
 * (which the read-only switch, the read-only token and the annotations go by).
 */
type ToolClass =
  | { effect: 'read'; group: 'read' }
  | { effect: Exclude<ToolEffect, 'read'>; group: Exclude<ToolGroup, 'read'> };

export type ToolDefinition<Shape extends ZodRawShape = ZodRawShape> = ToolClass & {
  name: string;
  description: string;
  inputSchema: Shape;
  handler: (args: z.infer<z.ZodObject<Shape>>, context?: ToolContext) => Promise<unknown>;
};

export function annotationsFor(effect: ToolEffect): ToolAnnotations {
  return { readOnlyHint: effect === 'read', destructiveHint: effect === 'destructive' };
}

export function defineTool<Shape extends ZodRawShape>(
  definition: ToolDefinition<Shape>,
): ToolDefinition {
  return definition as unknown as ToolDefinition;
}
