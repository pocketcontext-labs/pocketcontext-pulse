import { ThemeToggle } from './theme.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import { Textarea } from '@ui-sdk/react/textarea';
import { api, eventPath, useLiveSnapshot } from './client.js';
import { activeEntry, loadQueue, resumeToken, saveParticipant, saveQueue, setActiveEntry, matchesPoll } from './audience-storage.js';
import { AudienceBrand, ConnectionLabel, LockIcon } from './audience-shared.jsx';
import { PollControl, PollSummary, pollAnswer } from './poll-controls.jsx';
import './audience.css';

const MAX_QUESTION_LENGTH = 500;
const entryLink = location.pathname.match(/^\/join\/([\w-]+)\/?$/)?.[1];

function JoinScreen({ onJoin, error, busy, onClearError, code, setCode }) {
  return <main className="aud-entrance">
    <header className="aud-entrance-head"><AudienceBrand /><ThemeToggle /></header>
    <div className="aud-entrance-body">
      <section className="aud-entrance-intro">
        <p className="eyebrow">Live events</p>
        <h1>Join an event</h1>
        <p>Vote in polls and ask questions from your device.</p>
      </section>
      <section className="card aud-entry-card" aria-label="Event access">
        {busy && !code ? <p role="status">Joining the event…</p> :
          <form onSubmit={event => { event.preventDefault(); onJoin({ code }); }}>
            <Field>
              <FieldLabel>Event code</FieldLabel>
              <FieldDescription className="aud-field-help">Enter the six-digit code shown by the host.</FieldDescription>
              <Input className="aud-code-input" inputMode="numeric" autoComplete="off" pattern="[0-9]{6}" required value={code} placeholder="000000" onValueChange={value => { setCode(value.replace(/\D/g, '').slice(0, 6)); onClearError(); }} />
            </Field>
            {error && <p className="aud-error" role="alert">{error}</p>}
            <Button type="submit" className="button button--primary aud-join-button" disabled={busy || code.length !== 6}>{busy ? 'Joining…' : 'Join event'} <span aria-hidden="true">↗</span></Button>
            {entryLink && error && <Button type="button" className="button button--quiet aud-retry-link" onClick={() => onJoin({ link: entryLink })}>Retry event link</Button>}
          </form>}
        <div className="aud-privacy-note"><LockIcon /> Audience Q&A is anonymous.</div>
      </section>
    </div>
  </main>;
}

function PollPanel({ snapshot, queue, acknowledged, onVote, notices }) {
  const { event, poll, myVote } = snapshot;
  const [value, setValue] = useState(null);
  const heading = useRef(null);
  const ended = event.status === 'closed';
  const focused = poll && poll.status !== 'ready';
  if (!focused) return <section id="aud-poll-panel" className="card aud-content-card" aria-labelledby="aud-poll-title">
    <div className="aud-content-top"><span className="eyebrow">Poll</span></div>
    <h2 id="aud-poll-title">{ended ? 'Event ended' : 'Waiting for the host'}</h2>
    {!ended && <p className="aud-empty">The poll will appear when the host opens it.</p>}
  </section>;

  const queuedVote = queue.find(item => item.kind === 'vote' && matchesPoll(item, poll));
  const voted = myVote ?? (matchesPoll(acknowledged, poll) ? acknowledged : null);
  const message = matchesPoll(notices, poll) ? notices : null;
  const canVote = poll.status === 'open' && !ended && !voted && !queuedVote;
  const visible = Number.isInteger(poll.results?.totalResponses ?? poll.totalVotes);
  const stateLabel = ended ? 'Event ended' : poll.status === 'open' ? 'Poll open' : 'Poll closed';
  const answer = pollAnswer(poll, value);
  const privateAnswer = ['short_text', 'long_text', 'email'].includes(poll.type);

  return <section id="aud-poll-panel" className="card aud-content-card" aria-labelledby="aud-poll-title">
    <div className="aud-content-top"><span className="eyebrow">Poll</span><span className={`aud-pill${canVote ? ' aud-pill--active' : ''}`} role="status">{stateLabel}</span></div>
    <h2 id="aud-poll-title" ref={heading} tabIndex={-1}>{poll.question}</h2>
    {canVote && <form onSubmit={formEvent => {
      formEvent.preventDefault();
      if (answer !== undefined) {
        heading.current?.focus();
        setValue(null);
        onVote({ pollId: poll.id, generation: poll.generation, answer });
      }
    }}>
      <PollControl poll={poll} value={value} onValueChange={setValue} />
      {privateAnswer && <p className="aud-field-help">The host can read your response. Shared results only show the response count.</p>}
      <Button type="submit" className="button button--primary aud-submit" disabled={answer === undefined}>{privateAnswer ? 'Submit response' : 'Submit vote'}</Button>
    </form>}
    {queuedVote && <p className="aud-feedback" role="status">Vote pending. Pulse will retry when you reconnect.</p>}
    {voted && <p className="aud-feedback" role="status">{privateAnswer ? 'Response submitted.' : 'Vote submitted.'}</p>}
    {message?.text && <p className={message.error ? 'aud-error' : 'aud-feedback'} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    {visible && !canVote && <PollSummary poll={poll} selected={voted?.answer ?? voted?.optionId} />}
    {!visible && !canVote && <p className="aud-empty">{poll.visibility === 'after-close' && poll.status === 'open' ? 'The results will be shared after the poll closes.' : 'The results are private.'}</p>}
    {!privateAnswer && <p className="aud-privacy-note"><LockIcon /> Your vote is anonymous.</p>}
  </section>;
}

function QuestionPanel({ snapshot, queue, onQuestion, notices }) {
  const [draft, setDraft] = useState('');
  const pending = queue.some(item => item.kind === 'question');
  const accepting = snapshot.event.status !== 'closed';
  return <section id="aud-questions-panel" className="card aud-content-card" aria-labelledby="aud-question-title">
    <div className="aud-content-top"><span className="eyebrow">Q&amp;A</span>{accepting && <span className="aud-pill aud-pill--active">Taking questions</span>}</div>
    <h2 id="aud-question-title">Questions</h2>
    {accepting && <form className="aud-question-form" onSubmit={event => { event.preventDefault(); if (!draft.trim() || pending) return; onQuestion(draft.trim()); setDraft(''); }}>
      <Field>
        <FieldLabel>Ask a question</FieldLabel>
        <Textarea rows={3} value={draft} maxLength={MAX_QUESTION_LENGTH} placeholder="What would you like to ask?" onValueChange={setDraft} />
        <FieldDescription className="aud-field-help">Questions are anonymous. A moderator reviews each question before it is published.</FieldDescription>
      </Field>
      <Button type="submit" className="button button--primary aud-submit" disabled={!draft.trim() || pending}>Send question</Button>
    </form>}
    {pending && <p className="aud-feedback" role="status">Question pending. Pulse will retry when you reconnect.</p>}
    {notices?.text && <p className={notices.error ? 'aud-error' : 'aud-feedback'} role={notices.error ? 'alert' : 'status'}>{notices.text}</p>}
    {snapshot.questions.length ? <ul className="aud-question-list" aria-label="Published questions">{snapshot.questions.map(question => <li key={question.id}>{question.text}</li>)}</ul> : <p className="aud-empty">No questions have been published yet.</p>}
  </section>;
}

function voteScope({ pollId, optionId, generation }) {
  return { pollId, optionId, generation };
}

function Participant({ session, onLeave }) {
  const { eventId, token } = session;
  const [snapshot, setSnapshot] = useState(session.snapshot);
  const [queue, setQueue] = useState(() => loadQueue(eventId));
  const [notice, setNotice] = useState({});
  const [acknowledged, setAcknowledged] = useState({});
  const [connectionError, setConnectionError] = useState('');
  const [retry, setRetry] = useState(0);
  const eventHeading = useRef(null);

  useEffect(() => { eventHeading.current?.focus(); }, []);
  const onSnapshot = useCallback(next => {
    setSnapshot(previous => (next.version ?? next.event.revision) >= (previous.version ?? previous.event.revision) ? next : previous);
    setConnectionError('');
  }, []);
  const onError = useCallback(error => {
    if (error?.status === 401 || error?.status === 403 || error?.status === 404) setConnectionError(error.message);
  }, []);
  const liveStatus = useLiveSnapshot({ eventId, role: 'participant', token, onSnapshot, onError });

  useEffect(() => {
    const item = queue[0];
    if (!item || connectionError) return;
    if (!navigator.onLine) {
      const retryOnline = () => setRetry(value => value + 1);
      window.addEventListener('online', retryOnline, { once: true });
      return () => window.removeEventListener('online', retryOnline);
    }

    const controller = new AbortController();
    let delay;
    const { kind, ...body } = item;
    const role = 'participant';
    const request = { method: 'POST', role, token, body, signal: controller.signal };
    const finish = message => {
      const remaining = loadQueue(eventId).filter(queued => queued.requestId !== item.requestId);
      // In-memory state also supports browsers where storage is disabled.
      const next = remaining.length ? remaining : queue.filter(queued => queued.requestId !== item.requestId);
      saveQueue(eventId, next);
      setQueue(next);
      setNotice(previous => ({ ...previous, [kind]: kind === 'vote' && message ? { ...voteScope(item), ...message } : message }));
    };
    api(eventPath(eventId, kind === 'vote' ? '/votes' : '/questions'), request).then(receipt => {
      if (controller.signal.aborted) return;
      if (kind === 'vote') {
        const scope = voteScope(item);
        setAcknowledged(previous => ({ ...previous, [scope.pollId ?? scope.optionId]: { ...scope, ...receipt } }));
        finish(null);
      } else {
        finish({ text: receipt.status === 'approved' ? 'Question published.' : 'Question received and awaiting review.' });
      }
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (!error.status || error.status >= 500) {
        delay = window.setTimeout(() => setRetry(value => value + 1), 3000);
      } else {
        finish({ text: error.message, error: true });
      }
    });
    return () => { controller.abort(); window.clearTimeout(delay); };
  }, [eventId, token, queue, retry, connectionError]);

  const add = item => {
    const next = [...queue, { ...item, requestId: globalThis.crypto?.randomUUID?.() ?? `request-${Date.now()}-${Math.random().toString(36).slice(2)}` }];
    saveQueue(eventId, next);
    setNotice(previous => ({ ...previous, [item.kind]: null }));
    setQueue(next);
  };

  const poll = snapshot.poll;
  const voteReceipt = poll && (acknowledged[poll.id] ?? poll.options?.map(option => acknowledged[option.id]).find(Boolean));

  return <main className="aud-participant">
    <header className="aud-participant-head"><AudienceBrand /><div className="aud-head-tools"><ConnectionLabel status={liveStatus} /><ThemeToggle /></div></header>
    <div className="aud-participant-body">
      <div className="aud-event-heading"><p className="eyebrow">Event {snapshot.event.code}</p><h1 ref={eventHeading} tabIndex={-1}>{snapshot.event.title}</h1></div>
      {connectionError ? <section className="card aud-content-card"><p className="aud-error" role="alert">{connectionError}</p><Button className="button button--secondary" type="button" onClick={onLeave}>Return to join</Button></section> : <Tabs defaultValue="poll">
        <TabsList className="aud-nav" aria-label="Event activities">
          <TabsTab value="poll">Poll</TabsTab>
          <TabsTab value="questions">Q&amp;A <span>{snapshot.questions.length}</span></TabsTab>
        </TabsList>
        <TabsPanel value="poll" keepMounted><PollPanel key={poll ? `${poll.id}:${poll.generation}` : 'waiting'} snapshot={snapshot} queue={queue} acknowledged={voteReceipt} notices={notice.vote} onVote={vote => add({ kind: 'vote', ...vote })} /></TabsPanel>
        <TabsPanel value="questions" keepMounted><QuestionPanel snapshot={snapshot} queue={queue} notices={notice.question} onQuestion={text => add({ kind: 'question', text })} /></TabsPanel>
      </Tabs>}
    </div>
  </main>;
}

export default function Join() {
  const [initialEntry] = useState(() => entryLink ? { link: entryLink } : activeEntry());
  const [code, setCode] = useState(initialEntry?.code ?? '');
  const [session, setSession] = useState(null);
  const [busy, setBusy] = useState(Boolean(initialEntry));
  const [error, setError] = useState('');
  const attemptedLink = useRef(false);
  const join = useCallback(async (entry) => {
    setBusy(true);
    setError('');
    try {
      const token = resumeToken(entry);
      const response = await api('/api/join', { method: 'POST', body: token ? { ...entry, token } : entry });
      saveParticipant(entry, response);
      setSession(response);
    } catch (failure) {
      setError(failure.message || 'Joining failed. Try again.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (initialEntry && !attemptedLink.current) {
      attemptedLink.current = true;
      join(initialEntry);
    }
  }, [initialEntry, join]);

  const leave = () => {
    setActiveEntry(null);
    setSession(null);
  };

  return session ? <Participant session={session} onLeave={leave} /> : <JoinScreen onJoin={join} error={error} busy={busy} onClearError={() => setError('')} code={code} setCode={setCode} />;
}
