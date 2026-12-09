import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, exchange, untilData } from './http.mjs';
import { createPulseServer, eventHeaders } from './runtime.mjs';

const directory = await mkdtemp(join(tmpdir(), 'pulse-pilot-'));
const config = { dbPath: join(directory, 'pulse.db'), hostKey: 'synthetic-pilot-host-password' };
const streams = new Set();
const duration = { vote: [], reconnect: [] };
let app;

async function post(path, body, headers) {
  return exchange(app.server, path, { method: 'POST', headers, body });
}

function requireStatus(response, expected) {
  assert.equal(response.status, expected, response.text());
  return response.json();
}

function clock(kind, start) {
  duration[kind].push(performance.now() - start);
}

function stats(milliseconds) {
  const values = [...milliseconds].sort((a, b) => a - b);
  const at = quantile => Math.round(values[Math.ceil(values.length * quantile) - 1]);
  return { p50: at(0.5), p95: at(0.95), max: at(1) };
}

async function observe(path, headers, pollId, keepOpen = false) {
  const stream = connect(app.server, path, { headers });
  streams.add(stream);
  try {
    let last;
    const response = await untilData(stream, reply => {
      const completed = reply?.text().split('\n\n').slice(0, -1) ?? [];
      last = completed
        .filter(frame => frame.includes('event: snapshot\n'))
        .map(frame => JSON.parse(frame.split('\n').find(line => line.startsWith('data: ')).slice(6)))
        .find(snapshot => snapshot.poll?.id === pollId);
      return Boolean(last);
    });
    assert.equal(response.status, 200);
    assert.ok(!('polls' in last));
    assert.ok(!('displayToken' in last.event));
  } finally {
    if (!keepOpen) {
      stream.destroy();
      streams.delete(stream);
    }
  }
}

try {
  app = await createPulseServer(config);
  const event = requireStatus(await post('/api/events', {
    title: 'Synthetic pilot',
    question: 'First question',
    options: ['First choice', 'Second choice'],
    visibility: 'live',
    requestId: 'pilot',
  }, app.host), 201);
  const path = `/api/events/${event.event.id}`;
  const added = requireStatus(await post(`${path}/commands`, {
    action: 'add_poll', expectedRevision: event.event.revision,
    type: 'yes_no', question: 'Second question', visibility: 'live',
  }, app.host), 200);
  const [first, second] = added.polls;
  const opened = requireStatus(await post(`${path}/commands`, {
    action: 'open_poll', pollId: first.id, expectedRevision: added.event.revision,
  }, app.host), 200);
  const guests = await Promise.all(Array.from({ length: 32 }, async (_, index) => {
    const joined = requireStatus(await post('/api/join', { link: event.event.joinLink }), 200);
    return {
      headers: eventHeaders('participant', joined.token),
      ballot: { pollId: first.id, generation: opened.poll.generation, answer: first.options[0].id, requestId: `pilot-${index}` },
    };
  }));

  async function cast(guest) {
    const start = performance.now();
    const response = await post(`${path}/votes`, guest.ballot, guest.headers);
    clock('vote', start);
    return response;
  }

  await Promise.all(guests.map(guest => observe(`${path}/stream`, guest.headers, first.id, true)));
  const early = await Promise.all(guests.slice(0, 12).map(cast));
  early.forEach(response => requireStatus(response, 200));
  const [before, switched, after] = await Promise.all([
    Promise.all(guests.slice(12, 20).map(cast)),
    post(`${path}/commands`, {
      action: 'open_poll', pollId: second.id, expectedRevision: opened.event.revision,
    }, app.host),
    Promise.all(guests.slice(20, 28).map(cast)),
  ]);
  assert.equal(requireStatus(switched, 200).poll.id, second.id);
  const late = await Promise.all(guests.slice(28).map(cast));
  late.forEach(response => assert.equal(response.status, 409, response.text()));
  const responses = [...early, ...before, ...after, ...late];

  let accepted = 0;
  let stale = 0;
  const receipts = new Set();
  for (const [index, response] of responses.entries()) {
    if (response.status === 200) {
      const receipt = response.json();
      assert.equal(receipt.pollId, first.id);
      receipts.add(receipt.id);
      accepted++;
    } else {
      assert.equal(response.status, 409, response.text());
      assert.equal(response.json().error.code, 'POLL_CLOSED');
      stale++;
    }
    guests[index].response = response;
  }
  assert.equal(receipts.size, accepted);

  for (const stream of streams) stream.destroy();
  streams.clear();
  await Promise.all(guests.map(async guest => {
    const start = performance.now();
    await observe(`${path}/stream`, guest.headers, second.id);
    clock('reconnect', start);
  }));
  const replayed = await Promise.all(guests.filter(guest => guest.response.status === 200).map(async guest => {
    const replay = requireStatus(await cast(guest), 200);
    assert.deepEqual(replay, guest.response.json());
    return replay;
  }));

  const snapshot = requireStatus(await exchange(app.server, `${path}/snapshot`, { headers: app.host }), 200);
  assert.equal(snapshot.polls.find(poll => poll.id === first.id).results.totalResponses, accepted);
  assert.equal(snapshot.poll.results.totalResponses, 0);

  await app.close();
  app = undefined;
  const recoveryStart = performance.now();
  app = await createPulseServer(config);
  const afterRestart = requireStatus(await exchange(app.server, `${path}/snapshot`, { headers: app.host }), 200);
  assert.deepEqual(afterRestart, snapshot);
  assert.deepEqual(requireStatus(await cast(guests[0]), 200), guests[0].response.json());
  const recoveryMs = Math.round(performance.now() - recoveryStart);
  console.log(JSON.stringify({ participants: guests.length, initialStreams: guests.length, reconnected: duration.reconnect.length,
    accepted, stale, replayed: replayed.length, unexpectedFailures: 0,
    voteMs: stats(duration.vote), reconnectMs: stats(duration.reconnect), recoveryMs }));
} finally {
  for (const stream of streams) stream.destroy();
  await app?.close();
  await rm(directory, { recursive: true, force: true });
}
