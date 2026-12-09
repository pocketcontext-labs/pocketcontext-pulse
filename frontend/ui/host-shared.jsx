import { useRef, useState } from 'react';
import { Button as SDKButton } from '@ui-sdk/react/button';
import { Dialog as SDKDialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from '@ui-sdk/react/dialog';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { api, eventPath, useLiveSnapshot } from './client.js';

const paths = {
  pulse: 'M3 12h4l2.5-6 4.5 12 2.5-6H21',
  plus: 'M12 5v14M5 12h14',
  calendar: 'M7 3v4m10-4v4M3 9h18M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
  display: 'M4 4h16a1 1 0 0 1 1 1v11H3V5a1 1 0 0 1 1-1ZM12 16v4m-4 0h8',
  link: 'M10 13.5a3 3 0 0 0 4 0l4-4a3 3 0 0 0-4-4l-1.6 1.6M14 10.5a3 3 0 0 0-4 0l-4 4a3 3 0 0 0 4 4l1.6-1.6',
  bubble: 'M21 11.5a7.5 7.5 0 0 1-7.5 7.5H7l-4 2v-9.5A7.5 7.5 0 0 1 10.5 4h3a7.5 7.5 0 0 1 7.5 7.5Z',
  exit: 'M10 5H5v14h5m5-12 5 5-5 5m5-5H9',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  arrow: 'M7 17 17 7M7 7h10v10',
  close: 'M6 6l12 12M18 6 6 18',
  chevron: 'm9 6 6 6-6 6',
};

export function ConsoleIcon({ name, size = 17 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function Brand() {
  return <a className="console-brand" href="/" aria-label="Pulse host console"><span className="brand-mark"><ConsoleIcon name="pulse" size={19} /></span>Pulse</a>;
}

export function Button({ variant = 'light', type = 'button', children, ...props }) {
  return <SDKButton className={`console-button console-button-${variant}`} type={type} {...props}>{children}</SDKButton>;
}

export function ButtonLink({ variant = 'light', children, ...props }) {
  return <a className={`console-link-button console-button-${variant}`} {...props}>{children}</a>;
}

export function Badge({ children, state }) {
  return <span className="console-badge" data-state={state}><span className="console-dot" aria-hidden="true" />{children}</span>;
}

export function Feedback({ error, notice }) {
  return <>{error && <p className="console-message" role="alert">{error}</p>}{notice && <p className="console-message" role="status">{notice}</p>}</>;
}

export function EmptyQuestions({ pendingOnly = false }) {
  return <div className="console-empty">
    <span className="console-empty-icon"><ConsoleIcon name="bubble" size={19} /></span>
    <strong>{pendingOnly ? 'No questions waiting' : 'No questions yet'}</strong>
    <p className="console-muted">{pendingOnly ? 'New submissions will appear here for review.' : 'Questions from your participants will appear here for review.'}</p>
  </div>;
}

const labels = { pending: 'Awaiting review', approved: 'Published', dismissed: 'Dismissed' };

export function QuestionList({ questions, disabled, onCommand }) {
  return <ul className="console-queue">{questions.map(question => <li className="console-question" key={question.id}>
    <p>{question.text}</p>
    <span className="console-question-state">{labels[question.status]} · Anonymous</span>
    {onCommand && <div className="console-actions">
      {question.status === 'pending' && <Button variant="primary" disabled={disabled} onClick={() => onCommand('approve_question', question.id)}>Approve</Button>}
      {question.status !== 'dismissed' && <Button disabled={disabled} onClick={() => onCommand('dismiss_question', question.id)}>Dismiss</Button>}
      {question.status === 'dismissed' && <Button disabled={disabled} onClick={() => onCommand('restore_question', question.id)}>Restore to review</Button>}
    </div>}
  </li>)}</ul>;
}

export function TextField({ label, ...props }) {
  return <Field className="console-field"><FieldLabel>{label}</FieldLabel><Input {...props} /></Field>;
}

export function Dialog({ title, children, onDismiss, dismissible = true, initialFocus }) {
  return <SDKDialog defaultOpen closeOnOutsidePress={false} dismissible={dismissible} onOpenChange={open => { if (!open) onDismiss(); }}>
    <DialogBackdrop className="console-dialog-backdrop" />
    <DialogContent className="console-dialog" initialFocus={initialFocus}>
      <div className="console-card-header">
        <DialogTitle>{title}</DialogTitle>
        <DialogClose className="console-button console-button-quiet" aria-label="Close dialog" disabled={!dismissible}><ConsoleIcon name="close" /></DialogClose>
      </div>
      {children}
    </DialogContent>
  </SDKDialog>;
}

export function useConsoleEvent({ eventId, role = 'host', token, initialSnapshot }) {
  const [snapshot, setSnapshot] = useState(initialSnapshot ?? null);
  const [error, setError] = useState('');
  const [authError, setAuthError] = useState(false);
  const [busy, setBusy] = useState(false);
  const commandInFlight = useRef(false);
  const access = { role, token };

  function accept(next) {
    if (!next?.event || next.event.id !== eventId) return;
    setSnapshot(previous => (previous?.version > next.version ? previous : next));
  }

  function readFailed(problem) {
    if ([401, 403, 404].includes(problem.status)) {
      setAuthError(true);
      setSnapshot(null);
    }
    setError(problem.message || 'The event could not be loaded.');
  }

  const connection = useLiveSnapshot({ eventId, ...access, onSnapshot: accept, onError: readFailed });

  async function command(action, fields) {
    if (!snapshot || commandInFlight.current) return false;
    commandInFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const payload = typeof fields === 'string' ? { questionId: fields } : fields;
      const next = await api(eventPath(eventId, '/commands'), {
        ...access, method: 'POST', body: { ...payload, action, expectedRevision: snapshot.event.revision },
      });
      accept(next);
      return true;
    } catch (problem) {
      if (problem.status === 409) {
        try {
          accept(await api(eventPath(eventId, '/snapshot'), access));
        } catch (readProblem) {
          readFailed(readProblem);
          return false;
        }
      }
      if (problem.status === 401 || problem.status === 403) readFailed(problem);
      else setError(problem.message || 'The event could not be updated.');
      return false;
    } finally {
      commandInFlight.current = false;
      setBusy(false);
    }
  }

  return { snapshot, connection, error, authError, busy, command };
}
