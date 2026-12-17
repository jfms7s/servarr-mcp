/**
 * Tool groups and the read-only switch: which of the built tools a server registers.
 * Self-contained (no imports from the rest of the server) so it can move to a shared scaffold.
 */

/**
 * What a tool is for, on top of its effect. Every `effect: 'read'` tool is `read`.
 * - read: changes nothing.
 * - add: brings something new in (add, request, grab via an arr, run a command).
 * - manage: changes what is there (update, monitor, bulk edit, import, pause/resume).
 * - destroy: deletes (every `*_delete_*`, removing a torrent).
 * - grab: Prowlarr's direct grab, which bypasses the arrs.
 */
export const TOOL_GROUPS = ['read', 'add', 'manage', 'destroy', 'grab'] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/** One `<product>:<group>` entry; `*` on either side matches anything. */
export interface GroupRule {
  product: string;
  group: string;
}

export interface ToolSelection {
  /** Keep only tools that change nothing. */
  readOnly: boolean;
  /** A tool is kept when any rule matches its product and group. */
  groups: readonly GroupRule[];
}

const ANY = '*';

/** Every tool: what an unset SERVARR_MCP_TOOL_GROUPS and SERVARR_MCP_READ_ONLY mean. */
export const ALL_TOOLS: ToolSelection = { readOnly: false, groups: [{ product: ANY, group: ANY }] };

/** The tool shape the filter needs; the server's ToolDefinition satisfies it. */
interface Classified {
  effect: string;
  group: ToolGroup;
}

function parseRule(entry: string, products: readonly string[]): GroupRule {
  if (entry === ANY) return { product: ANY, group: ANY };
  const [product = '', group, extra] = entry.split(':');
  if (group === undefined || extra !== undefined)
    throw new Error(`"${entry}" is not <product>:<group>`);
  if (product !== ANY && !products.includes(product))
    throw new Error(`unknown product "${product}" in "${entry}" (one of ${products.join(', ')})`);
  if (group !== ANY && !(TOOL_GROUPS as readonly string[]).includes(group))
    throw new Error(`unknown group "${group}" in "${entry}" (one of ${TOOL_GROUPS.join(', ')})`);
  return { product, group };
}

/**
 * Parses a comma list of `<product>:<group>` entries (`*` allowed on either side, or alone).
 * Blank entries are skipped; an unknown product or group throws, naming the entry.
 * A blank or missing value means every tool.
 */
export function parseToolGroups(raw: string | undefined, products: readonly string[]): GroupRule[] {
  const entries = (raw ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0) return [...ALL_TOOLS.groups];
  return entries.map((entry) => parseRule(entry, products));
}

function matches(rule: GroupRule, product: string, group: ToolGroup): boolean {
  return (
    (rule.product === ANY || rule.product === product) &&
    (rule.group === ANY || rule.group === group)
  );
}

/** True for a tool that changes nothing: the only kind a read-only server or token sees. */
export function isReadTool(tool: Classified): boolean {
  return tool.effect === 'read' && tool.group === 'read';
}

/** The tools `selection` keeps, in order, each paired with the product it belongs to. */
export function filterTools<Tool extends Classified>(
  tools: ReadonlyArray<{ product: string; tool: Tool }>,
  selection: ToolSelection,
): Tool[] {
  return tools
    .filter(
      ({ product, tool }) =>
        (!selection.readOnly || isReadTool(tool)) &&
        selection.groups.some((rule) => matches(rule, product, tool.group)),
    )
    .map(({ tool }) => tool);
}

/** `groups: sonarr:read,*:add, read-only: false`, for the startup log. */
export function describeSelection(selection: ToolSelection): string {
  const groups = selection.groups.map((rule) => `${rule.product}:${rule.group}`).join(',');
  return `groups: ${groups}, read-only: ${selection.readOnly}`;
}
