import { ThemeToggle } from './theme.jsx';
import { useEffect, useRef, useState } from 'react';
import { Badge, Brand, ConsoleIcon, EmptyQuestions, Feedback, QuestionList, useConsoleEvent } from './host-shared.jsx';
import './host.css';

const eventId = location.pathname.match(/^\/moderate\/([\w-]+)\/?$/)?.[1];
const messages = { approve_question: 'Question published.', dismiss_question: 'Question dismissed.', restore_question: 'Question restored to review.' };

function readModeratorToken(id) {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('token');
  try {
    if (fromLink) sessionStorage.setItem(`pulse.moderator.${id}`, fromLink);
    return fromLink || sessionStorage.getItem(`pulse.moderator.${id}`);
  } catch {
    return fromLink;
  }
}

function ModeratorFrame({ children }) {
  return <div className="pulse-console">
    <header className="console-moderator-header"><div className="console-topline"><Brand /><div className="aud-head-tools"><span className="console-muted">Guest moderator</span><ThemeToggle /></div></div></header>
    <main className="console-workspace console-moderator">{children}</main>
  </div>;
}

export default function Moderate() {
  const [token] = useState(() => eventId && readModeratorToken(eventId));
  const { snapshot, connection, error, authError, busy, command } = useConsoleEvent({ eventId: token ? eventId : '', role: 'moderator', token });
  const [notice, setNotice] = useState('');
  const pendingHeading = useRef(null);
  useEffect(() => {
    // Keep the original fragment when browser storage is blocked so refresh can still recover.
    if (token && location.hash) {
      try {
        if (sessionStorage.getItem(`pulse.moderator.${eventId}`) === token) {
          history.replaceState(null, '', location.pathname + location.search);
        }
      } catch {
        // The link remains usable when session storage is disabled.
      }
    }
  }, [token]);

  if (!eventId || !token || authError) return <ModeratorFrame><section className="console-card console-card-content"><h1 className="console-heading">Moderator link unavailable</h1><p className="console-description" role="alert">{error || 'Ask the event host for a moderator link.'}</p></section></ModeratorFrame>;
  if (!snapshot) return <ModeratorFrame><p className="console-muted" role="status">Connecting to the review queue…</p></ModeratorFrame>;

  const { event, questions } = snapshot;
  const ended = event.status === 'closed';
  const pending = questions.filter(question => question.status === 'pending');
  const reviewed = questions.filter(question => question.status !== 'pending');
  const statusLabel = { live: 'Live updates', connecting: 'Connecting', reconnecting: 'Reconnecting', offline: 'Updates offline', polling: 'Periodic updates' };

  async function review(action, id) {
    setNotice('');
    if (await command(action, id)) {
      setNotice(messages[action]);
      pendingHeading.current?.focus();
    }
  }

  return <ModeratorFrame>
    <header className="console-moderator-title">
      <div><Badge state={ended ? 'closed' : event.status === 'live' ? 'open' : 'ready'}>{ended ? 'Event closed' : event.status === 'live' ? 'Event live' : 'Ready to start'}</Badge><h1 className="console-heading">{event.title}</h1><p className="console-description">Review anonymous questions before they appear for the audience.</p></div>
      <span className="console-muted" role="status">{statusLabel[connection]}</span>
    </header>
    <Feedback error={error} notice={notice} />
    <div className="console-moderator-grid">
      <section className="console-card" aria-labelledby="pending-title">
        <div className="console-card-header"><div><h2 id="pending-title" ref={pendingHeading} tabIndex={-1}>Review queue</h2><p className="console-subhead console-muted">{pending.length} awaiting review</p></div><span className="console-empty-icon"><ConsoleIcon name="bubble" /></span></div>
        <div className="console-card-content">{pending.length ? <QuestionList questions={pending} disabled={busy} onCommand={ended ? undefined : review} /> : <EmptyQuestions pendingOnly />}</div>
      </section>
      {reviewed.length > 0 && <section className="console-card" aria-labelledby="reviewed-title">
        <div className="console-card-header"><h2 id="reviewed-title">Reviewed questions</h2></div>
        <div className="console-card-content"><QuestionList questions={reviewed} disabled={busy} onCommand={ended ? undefined : review} /></div>
      </section>}
    </div>
  </ModeratorFrame>;
}
