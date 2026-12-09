import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPulseServer } from './runtime.mjs';
import { connect, exchange, untilData } from './http.mjs';

const hostKey = 'prepared-polls-test-key';
const auth = (role, token) => ({ 'x-pulse-role': role, authorization: `Bearer ${token}` });

test('prepared questions switch atomically, isolate answers and keep Q&A available', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pulse-prepared-'));
  const config = { dbPath: join(directory, 'pulse.sqlite'), hostKey };
  let app = await createPulseServer(config);
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const request = (...args) => exchange(app.server, ...args);
  const post = (path, body, headers) => request(path, { method: 'POST', body, headers });
  const login = await post('/api/host/login', { key: hostKey });
  const host = { cookie: login.headers['set-cookie'].split(';')[0] };
  const creation = await post('/api/events', { title: 'Prepared polls', requestId: 'event' }, host);
  assert.equal(creation.status, 201, creation.text());
  let state = creation.json();
  const base = `/api/events/${state.event.id}`;
  const display = auth('display', state.event.displayToken);
  const joined = (await post('/api/join', { code: state.event.code })).json();
  const guest = auth('participant', joined.token);
  const snapshot = headers => request(`${base}/snapshot`, { headers });
  const command = async (action, data = {}) => {
    const response = await post(`${base}/commands`, { action, expectedRevision: state.event.revision, ...data }, host);
    assert.equal(response.status, 200, response.text());
    state = response.json();
    return state;
  };
  const types = ['multiple_choice', 'checkboxes', 'dropdown', 'yes_no', 'short_text', 'long_text', 'email', 'number', 'date'];
  for (const [index, type] of types.entries()) {
    await command('add_poll', {
      question: `Prepared ${index}`, type, visibility: 'live',
      ...(['multiple_choice', 'checkboxes', 'dropdown'].includes(type) ? { options: ['First', 'Second'] } : {}),
    });
  }
  assert.deepEqual(state.polls.map(poll => poll.type), types);
  const prepared = state.polls;
  await command('add_poll', { question: 'Temporary draft', type: 'yes_no' });
  const temporary = state.polls.at(-1);
  await command('edit_poll', { pollId: temporary.id, question: 'Edited draft', type: 'number' });
  assert.equal(state.polls.at(-1).type, 'number');
  await command('remove_poll', { pollId: temporary.id });
  const order = prepared.map(poll => poll.id);
  await command('reorder_polls', { pollIds: [...order].reverse() });
  assert.deepEqual(state.polls.map(poll => poll.id), [...order].reverse());
  await command('reorder_polls', { pollIds: order });
  const waiting = await snapshot(display);
  assert.equal(waiting.json().poll, null);
  assert.doesNotMatch(waiting.text(), /Prepared [0-8]/);
  const stream = connect(app.server, `${base}/stream?role=display&token=${creation.json().event.displayToken}`);
  t.after(() => stream.destroy());
  assert.doesNotMatch((await untilData(stream, response => response?.text().includes('event: snapshot'))).text(), /Prepared [0-8]/);

  const answers = [
    prepared[0].options[0].id,
    prepared[1].options.map(option => option.id).reverse(),
    prepared[2].options[1].id,
    false, 'private short answer', 'private long answer', 'private@example.test', 0, '2028-02-29',
  ];
  let firstBallot;
  let firstReceipt;
  for (const [index, poll] of prepared.entries()) {
    await command('open_poll', { pollId: poll.id });
    assert.equal(state.poll.id, poll.id);
    assert.equal(state.polls.filter(poll => poll.status === 'open').length, 1);
    if (index) assert.equal(state.polls[index - 1].status, 'closed');
    const ballot = { pollId: poll.id, generation: state.poll.generation, answer: answers[index], requestId: `vote-${index}` };
    const invalidAnswers = ['missing', [prepared[1].options[0].id, prepared[1].options[0].id], 'missing', 'false', '', '', 'invalid', '0', '2027-02-29'];
    const invalid = await post(`${base}/votes`, { ...ballot, answer: invalidAnswers[index], requestId: `invalid-${index}` }, guest);
    assert.ok(invalid.status >= 400 && invalid.status < 500, invalid.text());
    const vote = await post(`${base}/votes`, ballot, guest);
    assert.equal(vote.status, 200, vote.text());
    if (!index) {
      firstBallot = ballot;
      firstReceipt = vote.json();
    }
    const shared = await snapshot(display);
    assert.equal(shared.json().poll.id, poll.id);
    assert.equal(shared.json().poll.results.totalResponses, 1);
    assert.equal('polls' in shared.json(), false);
    assert.doesNotMatch(shared.text(), /private|responses":\[/i);
    if (poll.type === 'email') {
      const publicUpdate = await untilData(stream, response =>
        response?.text().split('\n').some(line => line.startsWith('data: ') &&
          line.includes(poll.id) && line.includes('"totalResponses":1')),
      );
      assert.doesNotMatch(publicUpdate.text(), /private@example\.test/);
    }
    if (['short_text', 'long_text', 'email'].includes(poll.type)) {
      const hostView = await snapshot(host);
      assert.equal(hostView.json().poll.responses[0].answer, answers[index]);
    }
    if (index === 1) {
      const replay = await post(`${base}/votes`, firstBallot, guest);
      assert.deepEqual(replay.json(), firstReceipt);
      const late = await post(`${base}/votes`, { ...firstBallot, requestId: 'late' }, guest);
      assert.equal(late.status, 409);
      const question = await post(`${base}/questions`, { text: 'Question submitted during a switch', requestId: 'qa' }, guest);
      assert.equal(question.status, 200, question.text());
    }
    state = (await snapshot(host)).json();
  }

  const attempts = await Promise.all(prepared.slice(0, 2).map(poll =>
    post(`${base}/commands`, { action: 'reopen_poll', pollId: poll.id, expectedRevision: state.event.revision }, host),
  ));
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
  state = (await snapshot(host)).json();
  assert.equal(state.polls.filter(poll => poll.status === 'open').length, 1);

  stream.destroy();
  await app.close();
  app = await createPulseServer(config);
  state = (await snapshot(host)).json();
  assert.equal(state.polls.length, types.length);
  assert.equal(state.questions[0].text, 'Question submitted during a switch');
  assert.equal(state.polls[6].responses[0].answer, 'private@example.test');
  assert.equal(state.poll.results.totalResponses, 1);
});
