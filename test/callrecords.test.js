// LLM call records a project declares in call-records.json: the declaration, the files it may name,
// reading the call lines and only what is new, the counts per skill and version, and the server
// showing them for an added project. Every value here is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { callsOf, declaration, declaredFiles, CallRecords, summarizeCalls, addCall, failed, isTokenCounting } from '../server/callrecords.js';
import { agentSkills } from '../server/agentruns.js';
import { tmpDir, writeTree, startServer } from './helpers.js';
import { makeHome } from './fixtures.js';

let n = 0;
const call = (e = {}) => ({ kind: 'call', id: `id-${++n}`, t: '2026-12-10T10:00:00.000Z', ms: 1000, client: 'summarizer', model: 'local-7b', path: '/v1/chat/completions', status: 200, aborted: false, skill: 'example-text-to-summary', skillName: 'example-text-to-summary', tokensIn: 100, tokensOut: 20, ...e });
const sample = (t) => ({ v: 1, kind: 'sample', t, llm: { up: true }, memory: null });
const nanos = (ms) => (Number.isFinite(ms) ? `${BigInt(ms) * 1_000_000n}` : 'not a time');
const attr = (key, v) => (v === undefined ? null : { key, value: typeof v === 'number' ? { intValue: String(v) } : { stringValue: String(v) } });
/** A call as one OTLP/JSON trace request, as a program writing OpenTelemetry traces would: the standard attributes only. */
const otlp = (c) => ({ resourceSpans: [{ resource: { attributes: [attr('service.name', 'some-gateway')] }, scopeSpans: [{ scope: { name: 'gateway' }, spans: [{
  traceId: c.run ?? 'f'.repeat(32), spanId: c.id, ...(c.run && { parentSpanId: '00f067aa0ba902b7' }), name: `chat ${c.model}`, kind: 3,
  startTimeUnixNano: nanos(Date.parse(c.t) - (c.ms ?? 0)), endTimeUnixNano: nanos(Date.parse(c.t)),
  attributes: [attr('gen_ai.request.model', c.model), attr('gen_ai.prompt.name', c.skillName), attr('gen_ai.prompt.version', c.skillVersion), attr('url.path', c.path),
    attr('http.response.status_code', c.status), attr('user_agent.original', c.client), attr('gen_ai.usage.input_tokens', c.tokensIn), attr('gen_ai.usage.output_tokens', c.tokensOut),
    ...(c.prompt ? [attr('gen_ai.input.messages', c.prompt)] : [])].filter(Boolean),
  status: c.status >= 400 || c.status === 0 ? { code: 2, message: String(c.status) } : {},
}] }] }] });
// File contents: calls as trace requests, anything else as it is
const lines = (...l) => l.map((x) => JSON.stringify(x?.kind === 'call' && x.v === undefined ? otlp(x) : x)).join('\n') + '\n';
const DECL = { format: 'otlp-json', files: ['logs/calls-*.jsonl'] };

/** A project that declares its call records, with the files given. */
function declaring(files = {}, decl = DECL) {
  const dir = tmpDir('calls-project');
  writeTree(dir, { 'call-records.json': decl, ...files });
  return dir;
}

test('the declaration: none, one this reads, another format or version, and a broken one', () => {
  assert.equal(declaration(tmpDir('plain')), null, 'no call-records.json: not a source');
  assert.deepEqual(declaration(declaring()), { files: ['logs/calls-*.jsonl'] });
  assert.deepEqual(declaration(declaring({}, { format: 'llm-call-records', version: 1, files: DECL.files })), { error: 'unsupported', format: 'llm-call-records', version: '1' });
  assert.deepEqual(declaration(declaring({}, { ...DECL, format: 'other-records' })), { error: 'unsupported', format: 'other-records', version: '' });
  assert.deepEqual(declaration(declaring({}, { ...DECL, files: [] })), { error: 'invalid' });
  const broken = tmpDir('broken');
  writeTree(broken, { 'call-records.json': '{ not json' });
  assert.deepEqual(declaration(broken), { error: 'invalid' });
});

test('files: * in a file name only, and never outside the project folder', () => {
  const outside = tmpDir('outside');
  writeTree(outside, { 'calls-1.jsonl': lines(call()) });
  for (const glob of ['../calls-*.jsonl', 'logs/../../calls-*.jsonl', `${outside}/calls-*.jsonl`, '/etc/*', 'C:/x/*.jsonl', '*/calls.jsonl', 'logs/*/x.jsonl', '..', '']) {
    assert.deepEqual(declaration(declaring({}, { ...DECL, files: [glob] })), { error: glob ? 'outside' : 'invalid' }, glob);
  }
  const dir = declaring({ 'logs/calls-1.jsonl': '', 'logs/calls-2.jsonl': '', 'logs/other.jsonl': '', 'logs/calls-3.jsonl.bak': '' }, { ...DECL, files: ['logs/calls-*.jsonl', './logs/calls-1.jsonl'] });
  assert.deepEqual(declaredFiles(dir, declaration(dir).files), [path.join('logs', 'calls-1.jsonl'), path.join('logs', 'calls-2.jsonl')]);
  // A link inside the project that points out of it is not read
  try {
    fs.symlinkSync(path.join(outside, 'calls-1.jsonl'), path.join(dir, 'logs', 'calls-9.jsonl'));
    assert.ok(!declaredFiles(dir, declaration(dir).files).some((f) => f.endsWith('calls-9.jsonl')));
  } catch (e) { if (e.code !== 'EPERM') throw e; } // Windows without the right to make links
});

test('a call failed when its span’s status is ERROR', () => {
  const [ok] = callsOf(otlp(call()));
  assert.equal(failed(ok), false);
  for (const status of [500, 503, 0]) assert.equal(failed(callsOf(otlp(call({ status })))[0]), true, String(status));
});

test('a span is read by OpenTelemetry’s standard attributes; one with no model is not an LLM call', () => {
  const [c] = callsOf(otlp(call({ id: 'a1b2', run: '4bf92f3577b34da6a3ce929d0e0e4736', skillVersion: 'sha256:abc', ms: 1500 })));
  assert.deepEqual(c, {
    t: '2026-12-10T10:00:00.000Z', id: 'a1b2', ms: 1500, client: 'summarizer', model: 'local-7b', path: '/v1/chat/completions', status: 200, failed: false,
    skill: 'example-text-to-summary', skillName: 'example-text-to-summary', skillVersion: 'sha256:abc', run: '4bf92f3577b34da6a3ce929d0e0e4736', tokensIn: 100, tokensOut: 20,
  });
  assert.equal(callsOf(otlp(call())).at(0).run, undefined, 'a trace of its own (no parent) is no run');
  const noModel = otlp(call());
  noModel.resourceSpans[0].scopeSpans[0].spans[0].attributes = [];
  assert.deepEqual(callsOf(noModel), []);
  for (const x of [null, {}, { resourceSpans: 'x' }, { resourceSpans: [{ scopeSpans: [{ spans: [null] }] }] }]) assert.deepEqual(callsOf(x), []);
});

test('reads only the LLM call spans of trace lines, skips everything else, then only what was added', async () => {
  const noModel = otlp(call());
  noModel.resourceSpans[0].scopeSpans[0].spans[0].attributes = [];
  const dir = declaring({
    'logs/calls-2026-12-09.jsonl': lines(sample('2026-12-09T10:00:00.000Z'), call({ t: '2026-12-09T10:00:01.000Z', prompt: 'SECRET-PROMPT' }), { type: 'llm-up', t: '2026-12-09T10:00:02.000Z' }),
    'logs/calls-2026-12-10.jsonl': lines(call(), call({ id: undefined }), noModel, { v: 1, kind: 'call', t: '2026-12-10T10:00:03.000Z', model: 'm', status: 200 }, { ...call(), t: 'not a time' }) + 'not json\n{"resourceSpans":[{"scopeSpans":[{"spans":[{"spanId":"cut',
    'logs/other.jsonl': lines(call()),
  });
  const dataDir = tmpDir('data');
  const cr = new CallRecords({ dataDir, dir, id: 'x' });
  await cr.update();
  let s = cr.summary({ range: 'all', today: '2026-12-10' });
  assert.equal(s.error, null);
  assert.equal(s.total.calls, 3, 'spans with a model only (an id may be missing); the cut-off last line waits');
  const stored = fs.readFileSync(path.join(dataDir, 'usage', 'calls-x.json'), 'utf8');
  assert.ok(!stored.includes('SECRET'), 'no prompt or reply is kept');
  assert.ok(!stored.includes('"id-1"'), 'no call list is kept, only counts');

  // The cut line is finished and a call added: only those are read
  fs.appendFileSync(path.join(dir, 'logs', 'calls-2026-12-10.jsonl'), `-line","endTimeUnixNano":"${nanos(Date.parse('2026-12-10T11:00:00.000Z'))}","attributes":[{"key":"gen_ai.request.model","value":{"stringValue":"m"}}]}]}]}]}\n${JSON.stringify(otlp(call({ t: '2026-12-10T11:00:01.000Z' })))}\n`);
  await cr.update();
  assert.equal(cr.summary({ range: 'all', today: '2026-12-10' }).total.calls, 5);
  await cr.update();
  assert.equal(cr.summary({ range: 'all', today: '2026-12-10' }).total.calls, 5, 'nothing counted twice');
  // Kept across a restart, also after an old file is deleted
  fs.rmSync(path.join(dir, 'logs', 'calls-2026-12-09.jsonl'));
  const again = new CallRecords({ dataDir, dir, id: 'x' });
  await again.update();
  assert.equal(again.summary({ range: 'all', today: '2026-12-10' }).total.calls, 5);
  // A file written anew from the start: what was counted from it is not counted again
  fs.writeFileSync(path.join(dir, 'logs', 'calls-2026-12-10.jsonl'), lines(call({ id: 'id-2' })));
  await again.update();
  assert.equal(again.summary({ range: 'all', today: '2026-12-10' }).total.calls, 5);
});

test('a declaration this does not read is a notice; nothing is read and nothing fails', async () => {
  const dir = declaring({ 'logs/calls-1.jsonl': lines(call()) }, { format: 'llm-call-records', version: 2, files: DECL.files });
  const cr = new CallRecords({ dataDir: tmpDir('data'), dir, id: 'y' });
  await cr.update();
  const s = cr.summary({ range: 'all', today: '2026-12-10' });
  assert.equal(s.error, 'unsupported');
  assert.equal(s.format, 'llm-call-records');
  assert.equal(s.total.calls, 0);
  const out = new CallRecords({ dataDir: tmpDir('data'), dir: declaring({}, { ...DECL, files: ['../*.jsonl'] }), id: 'z' });
  await out.update();
  assert.equal(out.summary({ range: 'all' }).error, 'outside');
});

test('per skill: calls, tokens, time, refused and failed shares, clients, versions with their labels, and runs', () => {
  const store = { days: {}, runs: {} };
  const t = (min) => new Date(Date.parse('2026-12-10T10:00:00.000Z') + min * 60_000).toISOString();
  const v1 = 'sha256:aaaaaaaaaaaaaaaa';
  const v2 = 'sha256:bbbbbbbbbbbbbbbb';
  // 20 calls of version 1: 19 take 1 s, one takes 10 s
  for (let i = 0; i < 20; i++) addCall(store, call({ t: t(i), ms: i === 0 ? 10_000 : 1000, skillVersion: v1, skillFile: 'SKILL.md', run: `run-${i}` }));
  // version 2 under a label, from another client: one failed, one refused (no time, no tokens)
  addCall(store, call({ t: t(30), ms: 2000, skill: 'example-text-to-summary@next', skillLabel: 'next', skillVersion: v2, client: 'notes', run: 'run-0' }));
  addCall(store, call({ t: t(31), ms: 3000, skill: 'example-text-to-summary@next', skillLabel: 'next', skillVersion: v2, client: 'notes', status: 500, failed: true, tokensIn: undefined, tokensOut: undefined }));
  addCall(store, call({ t: t(32), ms: 1, skill: 'example-text-to-summary@next', skillLabel: 'next', skillVersion: v2, client: 'notes', status: 503, refused: 'busy', tokensIn: undefined, tokensOut: undefined }));
  // Another skill in run-0, and a call with no skill
  addCall(store, call({ t: t(33), skill: 'example-text-to-tags', skillName: 'example-text-to-tags', run: 'run-0' }));
  addCall(store, call({ t: t(34), skill: undefined, skillName: undefined, path: undefined }));
  // An older day, outside a 7-day range
  addCall(store, call({ t: '2026-11-01T10:00:00.000Z' }));

  const items = [{ kind: 'skill', source: 'agentskills', name: 'example-text-to-summary', id: 'abc' }, { kind: 'skill', source: 'user', name: 'example-text-to-tags', id: 'def' }];
  const s = summarizeCalls(store, { range: '7d', items, today: '2026-12-10' });
  assert.equal(s.total.calls, 25);
  const sum = s.skills.find((x) => x.name === 'example-text-to-summary');
  assert.equal(sum.itemId, 'abc', 'linked to the SKILL.md in the Agent Skills folder');
  assert.equal(s.skills.find((x) => x.name === 'example-text-to-tags').itemId, null, 'only the Agent Skills folder is linked');
  assert.ok(s.skills.some((x) => x.name === ''), 'calls with no skill have a row');
  assert.equal(sum.calls, 23);
  assert.equal(sum.refused, 1);
  assert.equal(sum.failed, 1);
  assert.equal(sum.tokensIn, 2100);
  assert.equal(sum.avgIn, 100, 'the average of the calls that reported tokens');
  assert.deepEqual(sum.clients, [{ name: 'summarizer', n: 20 }, { name: 'notes', n: 3 }]);
  assert.deepEqual(sum.labels, [{ label: '', n: 20 }, { label: 'next', n: 3 }]);
  assert.equal(sum.versions.length, 2);
  const [a, b] = [sum.versions.find((v) => v.version === v1), sum.versions.find((v) => v.version === v2)];
  assert.equal(a.calls, 20);
  assert.equal(a.avgMs, 1450);
  assert.ok(a.p95Ms >= 1000 && a.p95Ms <= 1050, `p95 to within 5%: ${a.p95Ms}`);
  assert.deepEqual(b.labels, [{ label: 'next', n: 3 }]);
  assert.equal(b.avgMs, 2500, 'a refused call has no time');
  assert.equal(b.refused, 1);
  assert.equal(b.failed, 1);
  // Runs: run-0 has 3 calls over two skills, from its first call's start to its last call's end
  assert.equal(sum.runs.n, 20);
  const r0 = sum.runs.recent.find((r) => r.n === 3);
  assert.ok(r0, 'run-0 is among the recent');
  assert.deepEqual(r0.skills.map((x) => x.name).sort(), ['example-text-to-summary', 'example-text-to-tags']);
  assert.equal(r0.ms, 33 * 60_000 + 10_000, 'from the first call\'s start (t - ms) to the last call\'s t');
  assert.equal(s.skills.find((x) => x.name === 'example-text-to-tags').runs.n, 1);
  // The whole history
  assert.equal(summarizeCalls(store, { range: 'all', items, today: '2026-12-10' }).total.calls, 26);
});

test('token counting (/tokenize, /detokenize) is not an LLM call: in no number, runs included; a record without path is', () => {
  for (const p of ['/tokenize', '/detokenize', '/v1/tokenize', '/api/detokenize?x=1', 'tokenize']) assert.equal(isTokenCounting({ path: p }), true, p);
  for (const p of [undefined, '', '/v1/chat/completions', '/tokenizer', '/tokenize/x', '/v1/completions']) assert.equal(isTokenCounting({ path: p }), false, String(p));
  const store = { days: {}, runs: {} };
  addCall(store, call({ t: '2026-12-10T10:00:00.000Z', ms: 2000, run: 'r1', tokensIn: 100, tokensOut: 20 }));
  addCall(store, call({ t: '2026-12-10T10:00:05.000Z', ms: 30, run: 'r1', skill: undefined, skillName: undefined, path: '/tokenize', tokensIn: undefined, tokensOut: undefined }));
  addCall(store, call({ t: '2026-12-10T10:00:06.000Z', ms: 20, run: 'r1', path: '/v1/detokenize', status: 500 }));
  addCall(store, call({ t: '2026-12-10T10:00:07.000Z', ms: 10, path: '/tokenize', refused: 'busy' }));
  addCall(store, call({ t: '2026-12-10T10:00:08.000Z', ms: 1000, skill: undefined, skillName: undefined, path: undefined }));
  const s = summarizeCalls(store, { range: 'all', today: '2026-12-10' });
  assert.equal(s.tokenCounting, 3, 'shown only as a count of its own');
  assert.equal(s.total.calls, 2);
  assert.equal(s.total.failed, 0);
  assert.equal(s.total.refused, 0);
  assert.equal(s.total.tokensIn, 200);
  assert.equal(s.total.avgMs, 1500);
  assert.deepEqual(s.skills.map((x) => x.name).sort(), ['', 'example-text-to-summary'], 'the record without path counts, with no skill');
  assert.equal(s.skills.find((x) => x.name === '').calls, 1);
  const r = s.skills.find((x) => x.name === 'example-text-to-summary').runs;
  assert.equal(r.recent[0].n, 1, 'a run has only its LLM calls');
  assert.equal(r.recent[0].ms, 2000, 'and its time is theirs');
  assert.deepEqual(r.recent[0].skills.map((x) => x.name), ['example-text-to-summary']);
});

test('counts stored before token counting was left out are read again from the start', async () => {
  const dir = declaring({ 'logs/calls-1.jsonl': lines(call({ t: '2026-12-10T10:00:00.000Z' }), call({ t: '2026-12-10T10:00:01.000Z', path: '/tokenize' })) });
  const dataDir = tmpDir('data');
  // What the earlier version kept: both lines counted as calls, the file read to its end
  writeTree(dataDir, { 'usage/calls-old.json': { v: 1, dir, files: { [path.join('logs', 'calls-1.jsonl')]: { offset: fs.statSync(path.join(dir, 'logs', 'calls-1.jsonl')).size, last: 0, edge: [] } }, days: { '2026-12-10': { 'example-text-to-summary\n': { n: 2, refused: 0, failed: 0, tin: 0, tinN: 0, tout: 0, toutN: 0, ms: 0, msN: 0, hist: {}, labels: {}, clients: {}, models: {} } } }, runs: {} } });
  const cr = new CallRecords({ dataDir, dir, id: 'old' });
  await cr.update();
  const s = cr.summary({ range: 'all', today: '2026-12-10' });
  assert.equal(s.total.calls, 1);
  assert.equal(s.tokenCounting, 1);
});

test('the Agent Skills folder: <name>/SKILL.md only, as read-only skills of their own source', () => {
  const dir = tmpDir('agentskills');
  writeTree(dir, {
    'example-text-to-summary/SKILL.md': '---\nname: example-text-to-summary\ndescription: Summarize.\nllm: assemble\n---\nYou summarize.\n',
    'example-text-to-summary/labels.json': '{}',
    'group/inner/SKILL.md': '---\nname: inner\n---\n',
    '.hidden/SKILL.md': '---\nname: hidden\n---\n',
  });
  const items = agentSkills(dir, 'agentskills');
  assert.deepEqual(items.map((i) => i.name), ['example-text-to-summary']);
  assert.equal(items[0].source, 'agentskills');
  assert.equal(items[0].description, 'Summarize.');
});

test('the server: an added project that declares call records is read; one without, or with another version, is not', async () => {
  const h = makeHome();
  const agentDir = tmpDir('agents');
  writeTree(agentDir, { 'agentskills/example-text-to-summary/SKILL.md': '---\nname: example-text-to-summary\ndescription: Summarize.\n---\nYou summarize.\n' });
  const now = new Date();
  const dir = declaring({ 'logs/calls-today.jsonl': lines(call({ t: now.toISOString(), skillVersion: 'sha256:aaaaaaaaaaaaaaaa', run: 'r1' }), call({ t: now.toISOString(), skill: 'example-text-to-tags', skillName: 'example-text-to-tags', run: 'r1' })) });
  const newer = declaring({ 'logs/calls-today.jsonl': lines(call({ t: now.toISOString() })) }, { format: 'llm-call-records', version: 1, files: DECL.files });
  const dataDir = tmpDir('data');
  writeTree(dataDir, { 'settings.json': { opencodeRuns: '' } });
  const s = await startServer({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, agentDir, dataDir });
  try {
    const inv = await s.call('/api/inventory');
    const own = inv.data.items.find((i) => i.source === 'agentskills');
    assert.equal(own?.name, 'example-text-to-summary', 'the Agent Skills folder is listed');
    assert.deepEqual((await s.call('/api/usage?range=7d')).data.calls, [], 'no project declares: nothing');

    await s.call('/api/projects', { method: 'POST', body: { path: h.project } });
    assert.deepEqual((await s.call('/api/usage?range=7d')).data.calls, [], 'a project without call-records.json is not a source');
    const add = await s.call('/api/projects', { method: 'POST', body: { path: dir } });
    assert.deepEqual(add.data.project.calls, { ok: true });
    const bad = await s.call('/api/projects', { method: 'POST', body: { path: newer } });
    assert.equal(bad.status, 200, 'another version is added, with a notice');
    assert.equal(bad.data.project.calls.error, 'unsupported');
    const real = fs.realpathSync(dir);
    let u;
    for (let i = 0; i < 40; i++) {
      u = await s.call('/api/usage?range=7d');
      if (u.data.calls.find((c) => c.dir === real)?.total.calls === 2) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const c = u.data.calls.find((x) => x.dir === real);
    assert.equal(c.total.calls, 2);
    const sk = c.skills.find((x) => x.name === 'example-text-to-summary');
    assert.equal(sk.itemId, own.id);
    assert.equal(sk.runs.n, 1);
    assert.equal(u.data.calls.find((x) => x.dir === fs.realpathSync(newer)).error, 'unsupported');
    assert.equal(u.data.items[own.id].n, 0, 'the Claude Code usage numbers stay as they were');
    // Taken off the list: no longer read
    await s.call('/api/projects', { method: 'DELETE', body: { path: real } });
    assert.equal((await s.call('/api/usage?range=7d')).data.calls.some((x) => x.dir === real), false);
  } finally {
    s.stop();
  }
});
