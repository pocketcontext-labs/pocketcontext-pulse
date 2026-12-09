import { ThemeToggle } from './theme.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@ui-sdk/react/alert-dialog';
import { Button as SDKButton } from '@ui-sdk/react/button';
import { api, eventPath } from './client.js';
import { Badge, Brand, Button, ButtonLink, ConsoleIcon, Dialog, EmptyQuestions, Feedback, QuestionList, TextField, useConsoleEvent } from './host-shared.jsx';
import { PollQueue } from './host-polls.jsx';
import { OwnerSignIn, ownerSession, ownerStorageKey, readOwnerSession, refreshOwner, saveOwnerSession } from './owner-auth.jsx';
import './host.css';

const eventLabels = { ready: 'Ready to start', live: 'Event live', closed: 'Event closed' };

function eventRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
}

function CreateEvent({ token, onCreated, onDismiss }) {
  const previous = useRef(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const draft = { title: new FormData(event.currentTarget).get('title').trim() };
    if (!draft.title) {
      setError('Enter an event name.');
      return;
    }
    const fingerprint = JSON.stringify(draft);
    const requestId = previous.current?.fingerprint === fingerprint ? previous.current.requestId : eventRequestId();
    previous.current = { fingerprint, requestId };
    setBusy(true);
    setError('');
    try {
      onCreated(await api('/api/events', { method: 'POST', role: 'host', token, body: { ...draft, requestId } }));
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }
  return <Dialog title="Create an event" initialFocus="#event-title" dismissible={!busy} onDismiss={onDismiss}>
    <form className="console-form" onSubmit={submit}>
      <TextField label="Event name" id="event-title" name="title" placeholder="December all-hands" maxLength={120} required />
      <Feedback error={error} />
      <div className="console-actions"><Button variant="quiet" disabled={busy} onClick={onDismiss}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? 'Creating event…' : 'Create event'}</Button></div>
    </form>
  </Dialog>;
}

function makeLink(route, id, token) {
  if (!id) return '';
  const url = new URL(`/${route}/${encodeURIComponent(id)}`, location.origin);
  if (token) url.hash = new URLSearchParams({ token });
  return url.href;
}

function Workspace({ eventId, token, initialSnapshot, onSessionExpired }) {
  const { snapshot, connection, error, authError, busy, command } = useConsoleEvent({ eventId, token, initialSnapshot });
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!authError) return;
    const controller = new AbortController();
    refreshOwner(token, controller.signal).catch(problem => {
      if ([401, 403, 404].includes(problem.status)) onSessionExpired();
    });
    return () => controller.abort();
  }, [authError, token, onSessionExpired]);
  if (!snapshot) return <><Feedback error={error} />{!authError && <p className="console-muted" role="status">Loading the event…</p>}</>;

  const { event, poll, polls, questions } = snapshot;
  const ended = event.status === 'closed';
  const pending = questions.filter(question => question.status === 'pending');
  const reviewed = questions.filter(question => question.status !== 'pending');
  const joinLink = makeLink('join', event.joinLink);
  const stageLink = event.displayToken && makeLink('present', event.id, event.displayToken);
  const moderationLink = event.moderatorToken && makeLink('moderate', event.id, event.moderatorToken);

  async function copy(label, link) {
    setNotice('');
    try {
      await navigator.clipboard.writeText(link);
      setNotice(`${label} copied.`);
    } catch {
      setDialog({ title: label, link });
    }
  }

  async function downloadReport() {
    setNotice('');
    try {
      const report = await api(eventPath(event.id, '/report.csv'), { role: 'host', token, download: true });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(report);
      link.download = `pulse-${event.id}.csv`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (problem) {
      if ([401, 403].includes(problem.status)) onSessionExpired();
      else setNotice(problem.message);
    }
  }

  async function run(action, fields) {
    setNotice('');
    const succeeded = await command(action, fields);
    if (succeeded && dialog) setDialog(null);
    return succeeded;
  }

  return <>
    <header className="console-event-title">
      <div><Badge state={event.status === 'live' ? 'open' : event.status}>{eventLabels[event.status]}</Badge><h1 className="console-heading">{event.title}</h1></div>
      <div className="console-actions">
        {stageLink && <ButtonLink href={stageLink} target="_blank" rel="noreferrer"><ConsoleIcon name="display" /> Present <ConsoleIcon name="arrow" size={13} /></ButtonLink>}
        {ended && <Button variant="primary" onClick={downloadReport}><ConsoleIcon name="download" /> Download CSV</Button>}
      </div>
    </header>
    {snapshot && connection !== 'live' && connection !== 'connecting' && <p className="console-muted" role="status">{connection === 'polling' ? 'Receiving periodic updates' : 'Reconnecting to live updates…'}</p>}
    <Feedback error={error} notice={notice} />
    {!ended && <section className="console-share" aria-labelledby="join-title">
      <div>
        <h2 id="join-title">Invite participants</h2>
        <span className="console-code" aria-label={`Join code ${event.code.split('').join(' ')}`}>{event.code.slice(0, 3)} {event.code.slice(3)}</span>
        <p className="console-description">Open the presenter view to show the QR code.</p>
      </div>
      <Button onClick={() => copy('Join link', joinLink)}><ConsoleIcon name="link" /> Copy join link</Button>
    </section>}
    <div className="console-grid">
      <PollQueue polls={polls ?? (poll ? [poll] : [])} focusedPoll={poll} busy={busy} ended={ended} error={error} onCommand={run} />
      <section className="console-card" aria-labelledby="questions-title">
        <div className="console-card-header"><div><h2 id="questions-title">Audience Q&amp;A</h2><p className="console-muted console-subhead">{pending.length} awaiting review</p></div><span className="console-empty-icon"><ConsoleIcon name="bubble" /></span></div>
        <div className="console-card-content">
          {questions.length === 0 ? <EmptyQuestions /> : <QuestionList questions={[...pending, ...reviewed]} disabled={busy} onCommand={ended ? undefined : run} />}
        </div>
        {!ended && moderationLink && <div className="console-toolbar console-actions">
          <ButtonLink href={moderationLink} target="_blank" rel="noreferrer">Open moderator view <ConsoleIcon name="arrow" size={13} /></ButtonLink>
          <Button onClick={() => copy('Moderator link', moderationLink)}><ConsoleIcon name="link" /> Copy moderator link</Button>
        </div>}
      </section>
    </div>
    <div className="console-end">
      <Button variant="quiet" onClick={() => setDialog({ title: 'Manage shared access', access: true })}>Manage access</Button>
      {!ended && <Button variant="danger" onClick={() => setDialog({ title: 'Close this event?', close: true })}>Close event</Button>}
    </div>
    {dialog?.close && <AlertDialog defaultOpen dismissible={!busy} onOpenChange={open => { if (!open) setDialog(null); }}>
      <AlertDialogBackdrop className="console-dialog-backdrop" />
      <AlertDialogContent className="console-dialog">
        <div className="console-card-header"><AlertDialogTitle>{dialog.title}</AlertDialogTitle></div>
        <div className="console-card-content">
          <AlertDialogDescription className="console-description">Voting and question submissions will end. You can download the event report after closing.</AlertDialogDescription>
          <Feedback error={error} />
          <div className="console-end">
            <AlertDialogClose className="console-button console-button-light" disabled={busy}>Keep event open</AlertDialogClose>
            <AlertDialogClose className="console-button console-button-danger" value="confirm" data-agent-confirm="End voting and question submissions" action={async () => {
              if (!await run('close_event')) throw new Error('The event could not be closed.');
            }}>Close event and finish</AlertDialogClose>
          </div>
        </div>
      </AlertDialogContent>
    </AlertDialog>}
    {dialog && !dialog.close && <Dialog title={dialog.title} initialFocus={dialog.link ? '#copy-link' : undefined} onDismiss={() => setDialog(null)}>
      <div className="console-card-content">
        <Feedback error={dialog.access ? error : ''} />
        {dialog.link && <TextField label="Select and copy this link" id="copy-link" data-agent-secret readOnly value={dialog.link} onFocus={event => event.currentTarget.select()} />}
        {dialog.access && <><p className="console-description">Reset a link to end access for anyone using the current link.</p><div className="console-end"><Button disabled={busy} data-agent-confirm="End access through the current presenter link" onClick={() => run('revoke_display')}>Reset presenter link</Button><Button disabled={busy} data-agent-confirm="End access through the current moderator link" onClick={() => run('revoke_moderator')}>Reset moderator link</Button></div></>}
      </div>
    </Dialog>}
  </>;
}

function HostConsole({ token, onSignedOut }) {
  const [events, setEvents] = useState([]);
  const [selected, setSelected] = useState(() => new URLSearchParams(location.search).get('event'));
  const [initial, setInitial] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [create, setCreate] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api('/api/events', { role: 'host', token, signal: controller.signal }).then(({ events: stored }) => {
      setEvents(previous => {
        const ids = new Set(previous.map(event => event.id));
        return [...previous, ...stored.filter(event => !ids.has(event.id))];
      });
      setLoading(false);
    }).catch(problem => {
      if (problem.name === 'AbortError') return;
      if ([401, 403].includes(problem.status)) onSignedOut();
      else setError(problem.message);
      setLoading(false);
    });
    return () => controller.abort();
  }, [token, onSignedOut]);

  function select(id) {
    setSelected(id);
    const url = new URL(location.href);
    if (id) url.searchParams.set('event', id);
    else url.searchParams.delete('event');
    history.replaceState(null, '', url);
  }
  function created(snapshot) {
    setEvents(previous => [snapshot.event, ...previous.filter(event => event.id !== snapshot.event.id)]);
    setInitial(snapshot);
    select(snapshot.event.id);
    setCreate(false);
  }

  const activeEvent = events.find(event => event.id === selected);
  return <div className="pulse-console console-frame">
    <aside className="console-sidebar" aria-label="Host navigation">
      <div className="console-sidebar-brand"><Brand /></div>
      <div className="console-sidebar-create"><Button variant="primary" onClick={() => setCreate(true)}><ConsoleIcon name="plus" /> New event</Button></div>
      <nav className="console-sidebar-menu" aria-labelledby="event-nav-title">
        <h2 id="event-nav-title">Events</h2>
        {events.map(event => <SDKButton type="button" className="console-event-link" key={event.id} aria-current={selected === event.id ? 'page' : undefined} onClick={() => select(event.id)}><ConsoleIcon name="calendar" />{event.title}</SDKButton>)}
      </nav>
      <div className="console-sidebar-footer">
        <a className="console-event-link" href="/join" target="_blank" rel="noreferrer"><ConsoleIcon name="arrow" /> Join event</a>
        <ThemeToggle />
        <SDKButton type="button" className="theme-toggle" aria-label="Sign out" title="Sign out" onClick={onSignedOut}><ConsoleIcon name="exit" /></SDKButton>
      </div>
    </aside>
    <div className="console-body">
      <header className="console-topline"><div className="console-breadcrumb">Host console{activeEvent && <><ConsoleIcon name="chevron" size={13} /><strong>{activeEvent.title}</strong></>}</div></header>
      <main className="console-workspace">
        <Feedback error={error} />
        {selected ? <Workspace key={selected} eventId={selected} token={token} initialSnapshot={initial?.event.id === selected ? initial : undefined} onSessionExpired={onSignedOut} /> : <>
          <header className="console-event-title"><div><h1 className="console-heading">Your events</h1><p className="console-description">Run live polls and moderate questions from your audience.</p></div></header>
          {loading && <p className="console-muted" role="status">Loading events…</p>}
          {!loading && events.length === 0 && <section className="console-fresh" aria-labelledby="first-event-title"><div><h2 id="first-event-title">Create your first event</h2><p className="console-description">Set up a poll and invite your audience with a code or QR scan.</p></div><Button variant="primary" onClick={() => setCreate(true)}><ConsoleIcon name="plus" /> Create event</Button></section>}
          {events.length > 0 && <section className="console-card" aria-label="Saved events"><div className="console-card-content">{events.map(event => <SDKButton key={event.id} className="console-event-link" type="button" onClick={() => select(event.id)}><ConsoleIcon name="calendar" />{event.title}<ConsoleIcon name="chevron" size={14} /></SDKButton>)}</div></section>}
        </>}
      </main>
    </div>
    {create && <CreateEvent token={token} onCreated={created} onDismiss={() => setCreate(false)} />}
  </div>;
}

export default function Host() {
  const [session, setSession] = useState(readOwnerSession);
  const [loading, setLoading] = useState(Boolean(session));
  const updateSession = useCallback((next) => {
    saveOwnerSession(next);
    setSession(next);
    setLoading(false);
  }, []);
  const signOut = useCallback(() => updateSession(null), [updateSession]);

  useEffect(() => {
    const initial = readOwnerSession();
    if (!initial) return;
    const controller = new AbortController();
    refreshOwner(initial.token, controller.signal).then(result => {
      if (readOwnerSession()?.token === initial.token) updateSession(result);
    }).catch(problem => {
      if (controller.signal.aborted) return;
      if ([401, 403].includes(problem.status) && readOwnerSession()?.token === initial.token) signOut();
      else setLoading(false);
    });
    return () => controller.abort();
  }, [signOut, updateSession]);

  useEffect(() => {
    function changed(event) {
      if (event.key === ownerStorageKey || event.key === null) {
        setSession(ownerSession(event.newValue));
        setLoading(false);
      }
    }
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);

  if (session && !loading) return <HostConsole token={session.token} onSignedOut={signOut} />;
  return <OwnerSignIn loading={loading} onSignedIn={updateSession} />;
}
