import test from 'node:test';
import assert from 'node:assert/strict';
import { startTrace, trace, listTraces, traceText, traceFileName, deleteTrace, setEnv, onLine } from '../js/trace.js';

test('each startTrace begins a new dated file with its own lines', async () => {
  const a = startTrace('app opened');
  trace('app', 'hello', { x: 1.23456 });
  const b = startTrace('connect');
  trace('ble', 'tx drill: 7 B', '81 04 00');
  const files = await listTraces();
  assert.deepEqual(files.slice(0, 2).map(f => f.id), [b, a], 'newest first');
  assert.equal(files[0].current, true);
  const text = await traceText(a);
  assert.match(text, /^Nova\+ trace · app opened/);
  assert.match(text, /\[app\] hello \{"x":1\.235\}/);
  assert.doesNotMatch(text, /tx drill/);
  assert.match(await traceText(b), /\d\d:\d\d:\d\d\.\d{3} \+\d+\.\d{3}s \[ble\] tx drill: 7 B 81 04 00/);
  assert.match(traceFileName(files[0]), /^novaplus-trace-\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d-connect\.txt$/);
});

test('environment facts are repeated at the top of every new file', async () => {
  setEnv({ version: 'novaplus-test' });
  const id = startTrace('connect');
  assert.match(await traceText(id), /environment .*novaplus-test/);
});

test('live listeners see every line', () => {
  const seen = [];
  const off = onLine(l => seen.push(l.m));
  trace('drill', 'shot 1');
  off();
  trace('drill', 'shot 2');
  assert.deepEqual(seen, ['shot 1']);
});

test('deleting the file being recorded starts a fresh one', async () => {
  const id = startTrace('connect');
  trace('ble', 'x');
  await deleteTrace(id);
  trace('ble', 'after');
  const files = await listTraces();
  assert.ok(!files.some(f => f.id === id));
  assert.match(await traceText(files[0].id), /\[ble\] after/);
});

test('only the newest 25 files are kept', async () => {
  for (let i = 0; i < 30; i++) startTrace(`t${i}`);
  const files = await listTraces();
  assert.equal(files.length, 25);
  assert.equal(files[0].reason, 't29');
});
