import { ThemeToggle } from './theme.jsx';
import { Button } from '@ui-sdk/react/button';
import { useCallback, useEffect, useState } from 'react';
import { useLiveSnapshot } from './client.js';
import { QRCode } from './qr.jsx';
import { displayToken } from './audience-storage.js';
import { AudienceBrand, ConnectionLabel } from './audience-shared.jsx';
import { PollSummary } from './poll-controls.jsx';
import './audience.css';

const eventId = location.pathname.match(/^\/present\/([\w-]+)\/?$/)?.[1];

function FullscreenIcon() {
  return <svg viewBox="0 0 24 24" fill="none" width="19" height="19" aria-hidden="true"><path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>;
}

function PresenterLayout({ children, status, view, setView }) {
  const [fullscreen, setFullscreen] = useState(Boolean(document.fullscreenElement));
  const [fullscreenError, setFullscreenError] = useState('');
  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  const toggleFullscreen = async () => {
    setFullscreenError('');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setFullscreenError('Fullscreen is unavailable in this browser window.');
    }
  };

  return <main className="aud-present">
    <header className="aud-present-head">
      <div className="aud-present-identity"><AudienceBrand /><span>Presenter view</span></div>
      <div className="aud-present-tools">
        <ThemeToggle />
        {status && <ConnectionLabel status={status} />}
        {status && <Button type="button" className="aud-present-tool" onClick={() => setView(value => value === 'questions' ? 'poll' : 'questions')}>{view === 'questions' ? 'Show poll' : 'Show Q&A'}</Button>}
        {document.fullscreenEnabled && <Button type="button" className="aud-present-tool" aria-label={fullscreen ? 'Exit full screen' : 'Enter full screen'} title={fullscreen ? 'Exit full screen' : 'Enter full screen'} onClick={toggleFullscreen}><FullscreenIcon /></Button>}
      </div>
    </header>
    {fullscreenError && <p className="aud-present-alert" role="alert">{fullscreenError}</p>}
    {children}
  </main>;
}

function AudienceInvite({ event, joinUrl }) {
  return <aside className="aud-invite" aria-labelledby="aud-invite-title">
    <p className="eyebrow">Participate on your device</p>
    <h2 id="aud-invite-title">Join the event</h2>
    {joinUrl && <a className="aud-qr" href={joinUrl} target="_blank" rel="noreferrer" aria-label="Open the event join page in a new tab"><QRCode value={joinUrl} className="aud-qr-image" /></a>}
    <p className="aud-invite-code-label">Event code</p>
    <p className="aud-present-code">{event.code.slice(0, 3)} <span>{event.code.slice(3)}</span></p>
    <p className="aud-invite-note">{joinUrl ? 'Scan the QR code or enter the event code.' : 'Enter the code on the Pulse join page.'}</p>
  </aside>;
}

function PresenterQuestionList({ questions, view }) {
  const full = view === 'questions';
  const visible = full ? questions : questions.slice(-2);
  return <section className={full ? 'aud-present-questions' : 'aud-present-questions aud-present-questions--compact'} aria-labelledby="aud-present-questions-title">
    <h2 id="aud-present-questions-title">Audience Q&amp;A</h2>
    {visible.length ? <ul>{visible.map(question => <li key={question.id}>{question.text}</li>)}</ul> : <p>No published questions yet.</p>}
  </section>;
}

export default function Present() {
  const [token] = useState(() => eventId && displayToken(eventId));
  const [snapshot, setSnapshot] = useState(null);
  const [view, setView] = useState('poll');
  const [error, setError] = useState('');
  const onSnapshot = useCallback(next => {
    setSnapshot(previous => !previous || next.version >= previous.version ? next : previous);
    setError('');
  }, []);
  const onError = useCallback(failure => {
    if ([401, 403, 404].includes(failure?.status)) {
      setError(failure.message || 'This presenter link is no longer available.');
      setSnapshot(null);
    }
  }, []);
  const status = useLiveSnapshot({ eventId: token ? eventId : '', role: 'display', token, onSnapshot, onError });

  if (!eventId || !token || error) return <PresenterLayout view={view} setView={setView}><section className="aud-present-empty"><p className="eyebrow">Presenter access</p><h1>Presenter view unavailable</h1><p role="alert">{error || 'Open the presenter link from the host console.'}</p></section></PresenterLayout>;
  if (!snapshot) return <PresenterLayout status={status} view={view} setView={setView}><div className="aud-present-empty"><h1>Connecting to the event</h1><p role="status">Waiting for the stage to load…</p></div></PresenterLayout>;

  const { event, poll, questions } = snapshot;
  const joinUrl = event.joinLink && new URL(`/join/${encodeURIComponent(event.joinLink)}`, location.origin).href;
  const focused = poll && poll.status !== 'ready';
  const visible = Number.isInteger(poll?.results?.totalResponses ?? poll?.totalVotes);
  const label = event.status === 'closed' ? 'Event ended' : poll?.status === 'open' ? 'Poll open' : poll?.status === 'closed' ? 'Poll closed' : 'Waiting for the host';

  return <PresenterLayout status={status} view={view} setView={setView}>
    <div className="aud-stage">
      <section className="aud-stage-main" aria-labelledby="aud-stage-title">
        <div className="aud-stage-event"><p className="eyebrow">{event.title}</p><span className={`aud-pill${poll?.status === 'open' ? ' aud-pill--active' : ''}`} role="status">{label}</span></div>
        {view === 'poll' ? <>
          <h1 id="aud-stage-title">{focused ? poll.question : label}</h1>
          {!focused ? event.status !== 'closed' && <p className="aud-stage-note">The poll will appear when the host opens it.</p> : visible ? <PollSummary poll={poll} /> : <p className="aud-stage-note">{poll.visibility === 'after-close' && poll.status === 'open' ? 'Results will be shared after the poll closes.' : 'The host has kept the results private.'}</p>}
          {questions.length > 0 && <PresenterQuestionList questions={questions} view={view} />}
        </> : <><h1 id="aud-stage-title">Questions from the room</h1><PresenterQuestionList questions={questions} view={view} /></>}
      </section>
      <AudienceInvite event={event} joinUrl={joinUrl} />
    </div>
  </PresenterLayout>;
}
