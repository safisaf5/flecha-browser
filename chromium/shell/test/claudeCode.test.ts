/** Claude through an installed Claude Code: a stand-in for the command checks what it's given. Run with `npm test`. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SIGNED_OUT, asOneMessage, askClaudeCode } from '../../native-host/claudeCode.ts';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
const command = path.join(folder, 'claude');
fs.writeFileSync(
  command,
  `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2), said = fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(path.join(folder, 'seen.json'))}, JSON.stringify({ args, said, cwd: process.cwd(), files: fs.readdirSync('.') }));
const out = (o) => console.log(JSON.stringify(o));
if (said.includes('signed out')) { out({ type: 'result', is_error: true, result: 'Failed to authenticate. API Error: 401' }); process.exit(1); }
if (said.includes('dies')) process.exit(2);
console.log('not json');
for (const text of ['Ré', 'sumé']) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
if (said.includes('slow')) setInterval(() => {}, 1000);
else out({ type: 'result', is_error: false, result: 'Résumé', ...(args.includes('--json-schema') && { structured_output: { a: 1 } }) });
`,
  { mode: 0o755 },
);
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

const seen = () => JSON.parse(fs.readFileSync(path.join(folder, 'seen.json'), 'utf8'));
const run = async (content: string, schema?: object, signal = new AbortController().signal) => {
  let text = '';
  for await (const piece of askClaudeCode({ model: 'claude-haiku-5-5', messages: [{ role: 'system', content: 'S' }, { role: 'user', content }], schema }, signal, command)) text += piece;
  return text;
};

test('the answer comes in pieces, and a page has no tools to turn against its reader', { skip: process.platform === 'win32' }, async () => {
  assert.equal(await run('page'), 'Résumé');
  const { args, said, cwd, files } = seen();
  assert.equal(said, 'page');
  // Text from a page is never part of the command line.
  assert.ok(!args.includes('page'));
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(args[args.indexOf('--setting-sources') + 1], '');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.deepEqual(files, []);
  assert.ok(!fs.existsSync(cwd));
});

test('a structured answer, a sign-in to do again, a command that dies, and Stop', { skip: process.platform === 'win32' }, async () => {
  assert.equal(await run('page', { type: 'object' }), '{"a":1}');
  await assert.rejects(run('signed out'), { message: SIGNED_OUT });
  await assert.rejects(run('dies'), /without answering/);
  const control = new AbortController();
  setTimeout(() => control.abort(), 400);
  await assert.rejects(run('slow', undefined, control.signal), { name: 'AbortError' });
});

test('a longer conversation becomes one message, in order', () => {
  const one = asOneMessage([
    { role: 'system', content: 'S' }, { role: 'user', content: '<page>P</page>' }, { role: 'assistant', content: 'A1' },
    { role: 'user', content: 'Q2' }, { role: 'assistant', content: 'A2' }, { role: 'user', content: 'Q3' },
  ]);
  assert.match(one, /^<page>P<\/page>[\s\S]*You: A1[\s\S]*Reader: Q2[\s\S]*You: A2[\s\S]*Q3$/);
});
