// The connection map: what called what in the chosen days, from the order of calls in each session
// (usage totals, `seqs`) and the MCP tool calls counted per call (`mcp`). Reads only.
import { keyMatcher } from './usage.js';

/**
 * The MCP server item a tool name's server part belongs to. Plugin servers are named
 * plugin_<plugin>_<server> in tool names. Your own wins over a project's over a plugin's.
 */
export function mcpMatcher(items) {
  const rank = { user: 0, project: 1, plugin: 2 };
  const servers = items.filter((i) => i.kind === 'mcp').sort((a, b) => rank[a.source] - rank[b.source]);
  const cache = new Map();
  return (name) => {
    if (!cache.has(name)) {
      cache.set(name, servers.find((i) => i.name === name)
        || servers.find((i) => i.source === 'plugin' && name.startsWith('plugin_') && name.endsWith(`_${i.name}`)) || null);
    }
    return cache.get(name);
  };
}

/**
 * { edges: [{ from, to, n }], mcp: { id: calls } } over days (oldest first).
 * A call made with no prompt typed since the one before was made by the skill or command holding the
 * stretch: the last one called, not counting agents (an agent hands its result back and the stretch
 * goes on). A call after a prompt starts a new stretch and has no edge in.
 */
export function mapEdges({ totals, items, days }) {
  const match = keyMatcher(items);
  const since = days[0] || '';
  const until = days[days.length - 1] || '';
  const counts = new Map();
  const add = (from, to, n = 1) => {
    if (!from || !to || from === to) return;
    const k = `${from}>${to}`;
    counts.set(k, (counts.get(k) || 0) + n);
  };

  for (const calls of Object.values(totals.seqs || {})) {
    let holder = null;
    for (const c of [...calls].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
      const it = match(c.k);
      if (c.h) holder = null;
      const day = String(c.at).slice(0, 10);
      if (it && holder && day >= since && (!until || day <= until)) add(holder.id, it.id);
      if (!c.k.startsWith('agent:')) holder = it;
    }
  }

  const server = mcpMatcher(items);
  const mcp = {};
  for (const day of days) {
    for (const [key, used] of Object.entries(totals.mcp?.[day] || {})) {
      const from = key === '-' ? null : match(key);
      for (const [name, n] of Object.entries(used)) {
        const to = server(name);
        if (!to) continue;
        mcp[to.id] = (mcp[to.id] || 0) + n;
        if (from) add(from.id, to.id, n);
      }
    }
  }

  const edges = [...counts].map(([k, n]) => { const [from, to] = k.split('>'); return { from, to, n }; });
  edges.sort((a, b) => b.n - a.n);
  return { edges, mcp };
}
