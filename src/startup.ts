import { ConfigError, PRODUCT_SETTINGS, weakTokenWarning, type ServarrConfig } from './config.js';
import { describeSelection } from './mcp/groups.js';
import type { ToolSets } from './tools.js';

interface StartupReport {
  /** `N of M tools from … (groups: …, read-only: …)`, plus the read-only token's count. */
  summary: string;
  warnings: string[];
}

function tokenWarnings(config: ServarrConfig, tools: ToolSets): string[] {
  if (config.transport !== 'http') {
    return config.readonlyToken
      ? [
          'SERVARR_MCP_TOKEN_READONLY is ignored on the stdio transport; this session gets every ' +
            'registered tool (use SERVARR_MCP_READ_ONLY=true to restrict it)',
        ]
      : [];
  }
  const warnings = [
    weakTokenWarning(config.token),
    weakTokenWarning(config.readonlyToken, 'SERVARR_MCP_TOKEN_READONLY'),
  ].filter((warning) => warning !== undefined);
  if (config.readonlyToken && tools.readOnly.length === 0)
    warnings.push(
      'SERVARR_MCP_TOKEN_READONLY is set but SERVARR_MCP_TOOL_GROUPS registers no read tools, ' +
        'so its requests see no tools at all',
    );
  return warnings;
}

/**
 * What the server logs at startup. Throws a ConfigError (exit 2) when the group selection
 * leaves no tool to register. No message ever echoes a token.
 */
export function startupReport(config: ServarrConfig, tools: ToolSets): StartupReport {
  const selection = describeSelection(config.toolSelection);
  if (tools.full.length === 0)
    throw new ConfigError(
      `SERVARR_MCP_TOOL_GROUPS/SERVARR_MCP_READ_ONLY leave none of the ${tools.available} tools (${selection})`,
    );

  const enabled = PRODUCT_SETTINGS.filter((product) => config[product.id]).map((p) => p.label);
  const readonlyToken =
    config.transport === 'http' && config.readonlyToken
      ? `; read-only token: ${tools.readOnly.length} tools`
      : '';
  return {
    summary: `${tools.full.length} of ${tools.available} tools from ${enabled.join(', ')} (${selection})${readonlyToken}`,
    warnings: tokenWarnings(config, tools),
  };
}
