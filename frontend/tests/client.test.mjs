import assert from 'node:assert/strict';
import test from 'node:test';
import { accessHeaders, readEventStream } from '../ui/client.js';

test('owner and event requests use separate credentials', () => {
  assert.deepEqual(accessHeaders({ role: 'host', token: 'owner' }), { Authorization: 'Bearer owner' });
  assert.deepEqual(accessHeaders({ role: 'moderator', token: 'guest' }), {
    'X-Pulse-Role': 'moderator', 'X-Pulse-Event-Token': 'guest',
  });
  assert.deepEqual(accessHeaders({}), {});
});

test('stream frames survive split lines, UTF-8 boundaries and heartbeats', async () => {
  const bytes = new TextEncoder().encode('event: snapshot\r\ndata: {"title":"Café",\r\ndata: "version":3}\r\n\r\n: heartbeat\n\nevent: access-revoked\ndata: {}\n\n');
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const events = [];
  await readEventStream(body, (name, data) => events.push([name, JSON.parse(data)]));
  assert.deepEqual(events, [
    ['snapshot', { title: 'Café', version: 3 }],
    ['access-revoked', {}],
  ]);
});
