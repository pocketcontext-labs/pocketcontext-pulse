import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPulseServer } from './runtime.mjs';
import { connect, exchange, untilData } from './http.mjs';

const hostKey = 'foundation-test-host-key';
const auth = (role, token) => ({ 'x-pulse-role': role, authorization: `Bearer ${token}` });
const post = (body, headers) => ({ method: 'POST', body, headers });
const eventInput = {
  title: 'Engineering all-hands',
  question: 'Where should we focus next?',
  options: ['Product quality', '=Efficiency'],
  visibility: 'live',
  requestId: 'create-1',
};

test('a participant votes, a moderator approves, and the presenter and CSV agree after restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pulse-test-'));
  const config = { dbPath: join(directory, 'pulse.sqlite'), hostKey };
  let app = await createPulseServer(config);
  const request = (...args) => exchange(app.server, ...args);
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  assert.equal((await request('/api/events')).status, 401);
  assert.equal((await request('/api/host/login', post({ key: hostKey }, { origin: 'https://other.example' }))).status, 403);
  const login = await request('/api/host/login', post({ key: hostKey }));
  assert.equal(login.status, 200);
  const host = { cookie: login.headers['set-cookie'].split(';')[0] };
  const creation = await request('/api/events', post(eventInput, host));
  assert.equal(creation.status, 201);
  const { event, poll } = creation.json();
  assert.match(event.code, /^\d{6}$/);
  assert.equal((await request('/api/events', post(eventInput, host))).json().event.id, event.id);
  assert.equal((await request('/api/events', post({ ...eventInput, title: 'Changed' }, host))).status, 409);

  const path = `/api/events/${event.id}`;
  const reportPath = `${path}/report.csv`;
  const commands = (action, expectedRevision, headers = host, other) =>
    request(`${path}/commands`, post({ action, expectedRevision, ...other }, headers));
  const attendee = (await request('/api/join', post({ link: event.joinLink }))).json();
  const participant = auth('participant', attendee.token);
  const moderator = auth('moderator', event.moderatorToken);
  const display = auth('display', event.displayToken);
  const displayStream = connect(app.server, `${path}/stream?role=display&token=${event.displayToken}`);
  t.after(() => displayStream.destroy());

  const initial = await untilData(displayStream, response => response?.text().includes('event: snapshot'));
  assert.equal(initial.status, 200);
  assert.doesNotMatch(initial.text(), /moderatorToken|displayToken/);
  const badStream = await request(`${path}/stream?role=moderator&token=${event.displayToken}`);
  assert.equal(badStream.status, 401);
  assert.equal((await request(reportPath, { headers: display })).status, 403);
  assert.equal((await request(reportPath, { headers: host })).status, 409);

  const open = await commands('open_poll', event.revision);
  assert.equal(open.status, 200);
  const openEvent = open.json();
  const ballot = { optionId: poll.options[0].id, requestId: 'vote-1', generation: openEvent.poll.generation };
  const vote = await request(`${path}/votes`, post(ballot, participant));
  assert.equal(vote.status, 200);
  assert.deepEqual((await request(`${path}/votes`, post(ballot, participant))).json(), vote.json());
  const retryWithNewId = await request(`${path}/votes`, post({ ...ballot, requestId: 'alternate-vote' }, participant));
  assert.equal(retryWithNewId.status, 200);
  const live = await untilData(displayStream, response => response?.text().includes('"totalVotes":1'));
  assert.equal(live.status, 200);
  assert.equal((await request('/api/join', post({ code: event.code, token: attendee.token }))).json().token, attendee.token);

  const questionText = 'Can we see the roadmap?';
  const question = await request(`${path}/questions`, post({ text: questionText, requestId: 'question-1' }, participant));
  assert.equal(question.status, 200);
  assert.equal((await request(`${path}/snapshot`, { headers: display })).json().questions.length, 0);
  const queue = (await request(`${path}/snapshot`, { headers: moderator })).json();
  const pending = queue.questions[0];
  assert.equal(pending.text, questionText);
  assert.equal(pending.status, 'pending');
  assert.equal((await commands('close_event', queue.event.revision, moderator)).status, 403);
  const approval = await commands('approve_question', queue.event.revision, moderator, { questionId: pending.id });
  assert.equal(approval.status, 200);
  assert.equal(approval.json().questions[0].status, 'approved');
  assert.doesNotMatch(approval.text(), /moderatorToken|displayToken|participantId/);
  await untilData(displayStream, response => response?.text().includes(questionText));
  assert.equal((await commands('close_event', queue.event.revision)).status, 409);
  assert.equal((await commands('close_event', approval.json().event.revision)).status, 200);
  const csv = await request(reportPath, { headers: host });
  assert.equal(csv.status, 200);
  assert.match(csv.text(), /"Product quality",1/);
  assert.match(csv.text(), /"'=Efficiency",0/);
  assert.doesNotMatch(csv.text(), /participantId|displayToken|moderatorToken/);

  displayStream.destroy();
  await app.close();
  app = await createPulseServer(config);
  const recovered = (await request(`${path}/snapshot`, { headers: display })).json();
  assert.equal(recovered.event.status, 'closed');
  assert.equal(recovered.poll.totalVotes, 1);
  assert.equal(recovered.questions[0].text, questionText);
  assert.equal((await request(reportPath, { headers: host })).text(), csv.text());
});

test('hidden results remain absent from attendee and presenter projections', async t => {
  const app = await createPulseServer({ dbPath: ':memory:', hostKey });
  t.after(() => app.close());
  const request = (...args) => exchange(app.server, ...args);
  const login = await request('/api/host/login', post({ key: hostKey }));
  const host = { cookie: login.headers['set-cookie'].split(';')[0] };
  const { event, poll } = (await request('/api/events', post({ ...eventInput, visibility: 'after-close' }, host))).json();
  const path = `/api/events/${event.id}`;
  const participant = (await request('/api/join', post({ code: event.code }))).json();
  const opening = (await request(`${path}/commands`, post({ action: 'open_poll', expectedRevision: event.revision }, host))).json();
  const ballot = { optionId: poll.options[0].id, requestId: 'vote-2', generation: opening.poll.generation };
  const moderator = auth('moderator', event.moderatorToken);
  const before = (await request(`${path}/snapshot`, { headers: moderator })).json();
  const guest = auth('participant', participant.token);
  const vote = await request(`${path}/votes`, post(ballot, guest));
  assert.equal(vote.status, 200);
  assert.deepEqual((await request(`${path}/snapshot`, { headers: moderator })).json(), before);
  for (const headers of [auth('participant', participant.token), auth('display', event.displayToken)]) {
    const projection = (await request(`${path}/snapshot`, { headers })).json();
    assert.equal('totalVotes' in projection.poll, false);
    assert.ok(projection.poll.options.every(option => !('count' in option)));
  }
  const closing = await request(`${path}/commands`, post({ action: 'close_poll', expectedRevision: opening.event.revision }, host));
  assert.equal(closing.status, 200);
  const projection = (await request(`${path}/snapshot`, { headers: auth('display', event.displayToken) })).json();
  assert.equal(projection.poll.totalVotes, 1);
  const reopened = await request(`${path}/commands`, post({ action: 'reopen_poll', expectedRevision: closing.json().event.revision }, host));
  assert.equal(reopened.status, 200);
  const snapshot = (await request(`${path}/snapshot`, { headers: guest })).json();
  assert.notEqual(snapshot.poll.generation, ballot.generation);
  assert.deepEqual(snapshot.myVote, { optionId: ballot.optionId, generation: snapshot.poll.generation });
  assert.deepEqual((await request(`${path}/votes`, post(ballot, guest))).json(), vote.json());
});

test('concurrent retries accept one ballot and rotating the display credential closes its stream', async t => {
  const app = await createPulseServer({ dbPath: ':memory:', hostKey });
  t.after(() => app.close());
  const request = (...args) => exchange(app.server, ...args);
  const login = await request('/api/host/login', post({ key: hostKey }));
  const host = { cookie: login.headers['set-cookie'].split(';')[0] };
  const { event, poll } = (await request('/api/events', post(eventInput, host))).json();
  const path = `/api/events/${event.id}`;
  const attendee = (await request('/api/join', post({ code: event.code }))).json();
  const guest = auth('participant', attendee.token);
  const opening = (await request(`${path}/commands`, post({ action: 'open_poll', expectedRevision: event.revision }, host))).json();
  const ballot = { optionId: poll.options[0].id, generation: opening.poll.generation };
  const replies = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    request(`${path}/votes`, post({ ...ballot, requestId: `attempt-${index}` }, guest))));
  assert.ok(replies.every(reply => reply.status === 200));
  assert.equal(new Set(replies.map(reply => reply.json().id)).size, 1);

  const stream = connect(app.server, `${path}/stream?role=display&token=${event.displayToken}`);
  t.after(() => stream.destroy());
  await untilData(stream, response => response?.text().includes('"totalVotes":1'));
  const rotated = await request(`${path}/commands`,
    post({ action: 'revoke_display', expectedRevision: opening.event.revision }, host));
  assert.equal(rotated.status, 200);
  await untilData(stream, response => response?.text().includes('event: access-revoked'));
  assert.equal((await request(`${path}/snapshot`, { headers: auth('display', event.displayToken) })).status, 401);
});
