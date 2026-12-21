import { CROSS_PRODUCT, type ServarrConfig } from './config.js';
import { filterTools, isReadTool } from './mcp/groups.js';
import type { ToolDefinition } from './mcp/types.js';
import { PRODUCTS, type ProductClients } from './products.js';
import { withSeeAlso } from './see-also.js';
import { createWorkflowTools } from './workflows/tools.js';

interface OwnedTool {
  product: string;
  tool: ToolDefinition;
}

export interface ToolSets {
  /** How many tools the configured products offer before SERVARR_MCP_TOOL_GROUPS/_READ_ONLY. */
  available: number;
  /** What the server registers: stdio, and HTTP with SERVARR_MCP_TOKEN. */
  full: ToolDefinition[];
  /** The read tools of `full`: HTTP with SERVARR_MCP_TOKEN_READONLY. Never more than `full`. */
  readOnly: ToolDefinition[];
}

export function buildToolSets(config: ServarrConfig): ToolSets {
  const clients: ProductClients = {};
  const owned: OwnedTool[] = PRODUCTS.flatMap((product) => {
    const instance = config[product.id];
    if (!instance) return [];
    return product.createTools(instance, clients).map((tool) => ({ product: product.id, tool }));
  });
  // After the products: the cross-product tools take the clients the factories recorded.
  for (const tool of createWorkflowTools(clients)) owned.push({ product: CROSS_PRODUCT, tool });

  // After filtering, so a see-also sentence names only tools that survived it.
  const full = withSeeAlso(filterTools(owned, config.toolSelection));
  return { available: owned.length, full, readOnly: full.filter(isReadTool) };
}

export function buildTools(config: ServarrConfig): ToolDefinition[] {
  return buildToolSets(config).full;
}
