// The connection map: edges from the order of calls, and MCP tool calls counted per call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feed } from '../server/usage.js';
import { mapEdges, mcpMatcher } from '../server/map.js';

const skill = (n) => ({ id: n, kind: 'skill', source: 'user', name: n, invoke: n, dir: `/s/${n}`, enabled: true });
const items = [
  skill('plan'), skill('review'), skill('fix'),
  { id: 'cmd-ship', kind: 'command', source: 'project', name: 'ship', invoke: 'ship', enabled: true },
  { id: 'ag', kind: 'agent', source: 'user', name: 'reviewer', invoke: 'reviewer', enabled: true },
  { id: 'gh', kind: 'mcp', source: 'user', name: 'github' },
  { id: 'web', kind: 'mcp', source: 'plugin', name: 'browser' },
];
const days = ['2026-11-20', '2026-11-21'];

test('MCP tool calls are counted under the call holding the stretch, or under the agent in a subagent', () => {
  const base = { sessionId: 'S', cwd: '/w', entrypoint: 'cli', timestamp: '2026-11-20T10:00:00Z' };
  const tool = (req, name) => ({ ...base, type: 'assistant', requestId: req, message: { usage: {}, content: [{ type: 'tool_use', id: `t-${req}`, name, input: {} }] } });
  const tot = { days: {}, last: {}, seqs: {} };
  const st = { open: null, pending: null };
  feed(st, tool('r0', 'mcp__github__search'), tot); // before any call
  feed(st, { ...base, type: 'user', message: { content: 'go' } }, tot);
  feed(st, { ...base, type: 'assistant', requestId: 'r1', message: { usage: {}, content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'review' } }] } }, tot);
  feed(st, tool('r2', 'mcp__github__get_pr'), tot);
  feed(st, tool('r3', 'mcp__github__comment'), tot);
  feed(st, tool('r4', 'Read'), tot);
  assert.deepEqual(tot.mcp['2026-11-20'], { '-': { github: 1 }, 'skill:review': { github: 2 } });

  // A subagent's file: what it uses goes to the agent
  const sub = { open: { key: 'skill:review', day: '2026-11-20', who: 'human', reqs: [] }, via: 'agent:reviewer', pending: null, called: true };
  feed(sub, tool('q1', 'mcp__plugin_tools_browser__open'), tot);
  assert.deepEqual(tot.mcp['2026-11-20']['agent:reviewer'], { plugin_tools_browser: 1 });
});

test('a call with no prompt before it comes from the skill holding the stretch; agents do not hold it', () => {
  const at = (m) => `2026-11-20T10:${String(m).padStart(2, '0')}:00Z`;
  const totals = {
    days: {}, last: {},
    seqs: {
      a: [
        { k: 'cmd:ship', at: at(0), h: true },
        { k: 'skill:plan', at: at(1), h: false }, // /ship went on to plan
        { k: 'agent:reviewer', at: at(2), h: false }, // plan handed a task to the agent
        { k: 'skill:review', at: at(3), h: false }, // and plan (not the agent) went on to review
        { k: 'skill:fix', at: at(4), h: true }, // typed: no edge in
        { k: 'skill:gone', at: at(5), h: false }, // removed since: no edge, and it breaks the chain
        { k: 'skill:review', at: at(6), h: false },
      ],
      b: [{ k: 'skill:plan', at: '2026-11-01T10:00:00Z', h: true }, { k: 'skill:review', at: '2026-11-01T10:01:00Z', h: false }], // before the range
    },
    mcp: { '2026-11-21': { 'skill:review': { github: 3 }, 'agent:reviewer': { plugin_x_browser: 2 }, '-': { github: 1, unknown: 5 } } },
  };
  const { edges, mcp } = mapEdges({ totals, items, days });
  const show = edges.map((e) => `${e.from}>${e.to} ${e.n}`).sort();
  assert.deepEqual(show, ['ag>web 2', 'cmd-ship>plan 1', 'plan>ag 1', 'plan>review 1', 'review>gh 3']);
  assert.deepEqual(mcp, { gh: 4, web: 2 });
});

test('MCP server names match your own server first, then a plugin server by its suffix', () => {
  const m = mcpMatcher([...items, { id: 'gh2', kind: 'mcp', source: 'project', name: 'github' }]);
  assert.equal(m('github').id, 'gh');
  assert.equal(m('plugin_tools_browser').id, 'web');
  assert.equal(m('nothing'), null);
});
