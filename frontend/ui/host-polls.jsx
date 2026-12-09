import { useId, useRef, useState } from 'react';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { Badge, Button, ConsoleIcon, Dialog, Feedback, TextField } from './host-shared.jsx';
import { PollControl, PollSummary, pollTypes } from './poll-controls.jsx';

const choiceTypes = new Set(['multiple_choice', 'checkboxes', 'dropdown']);
const textLimits = { short_text: 120, long_text: 2000 };
const visibilityChoices = [
  ['live', 'Show while voting'],
  ['after-close', 'Show after the poll closes'],
  ['never', 'Keep private'],
];
const typeLabels = Object.fromEntries(pollTypes);
const visibilityLabels = Object.fromEntries(visibilityChoices);
const statusLabels = { ready: 'Prepared', open: 'Poll open', closed: 'Poll closed' };
const pollActions = {
  ready: ['open_poll', 'Open poll'],
  open: ['close_poll', 'Close poll'],
  closed: ['reopen_poll', 'Reopen poll'],
};

function PollSelect({ label, items, value, onValueChange, disabled }) {
  return <Field className="console-field">
    <FieldLabel>{label}</FieldLabel>
    <Select value={value} onValueChange={onValueChange} disabled={disabled}
      items={items.map(([value, label]) => ({ value, label }))}>
      <SelectTrigger><SelectValue /></SelectTrigger>
      <SelectContent>{items.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
    </Select>
  </Field>;
}

function PollEditor({ poll, busy, error, onSave, onDismiss }) {
  const titleId = useId();
  const [type, setType] = useState(poll?.type ?? 'multiple_choice');
  const [question, setQuestion] = useState(poll?.question ?? '');
  const [choices, setChoices] = useState(() => poll?.options?.length ? poll.options : [
    { id: 'choice-1', label: '' },
    { id: 'choice-2', label: '' },
  ]);
  const nextChoice = useRef(3);
  const [visibility, setVisibility] = useState(poll?.visibility ?? 'live');
  const [placeholder, setPlaceholder] = useState(poll?.settings?.placeholder ?? '');
  const [maxLength, setMaxLength] = useState(poll?.settings?.maxLength ?? '');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewValue, setPreviewValue] = useState(null);
  const [validation, setValidation] = useState('');
  const [attempted, setAttempted] = useState(false);
  const hasChoices = choiceTypes.has(type);
  const hasTextLimit = Object.hasOwn(textLimits, type);
  const hasPlaceholder = hasTextLimit || type === 'email' || type === 'number';
  const settings = {
    ...(hasPlaceholder && placeholder.trim() ? { placeholder: placeholder.trim() } : {}),
    ...(hasTextLimit && maxLength ? { maxLength: Number(maxLength) } : {}),
  };

  function submit(event) {
    event.preventDefault();
    setValidation('');
    setAttempted(false);
    const prompt = question.trim();
    const options = hasChoices ? choices.map(({ label }) => label.trim()) : [];
    if (!prompt || options.some(option => !option)) {
      setValidation('Enter a question and a label for each choice.');
      return;
    }
    if (new Set(options.map(option => option.toLowerCase())).size !== options.length) {
      setValidation('Give each answer choice a distinct label.');
      return;
    }
    setAttempted(true);
    onSave({ question: prompt, type, options, visibility, settings });
  }

  return <Dialog title={poll ? 'Edit poll' : 'Add poll'} initialFocus={`[id="${titleId}"]`} dismissible={!busy} onDismiss={onDismiss}>
    <form className="console-form" onSubmit={submit}>
      <TextField id={titleId} label="Poll question" value={question} onValueChange={setQuestion} maxLength={240} required disabled={busy} />
      <PollSelect label="Question type" items={pollTypes} value={type} onValueChange={value => {
        if (value) {
          setType(value);
          setPreviewValue(null);
        }
      }} disabled={busy} />
      {hasChoices && <fieldset disabled={busy}>
        <legend>Answer choices</legend>
        {choices.map(({ id, label }, index) => <div className="console-option-row" key={id}>
          <TextField label={`Choice ${index + 1}`} value={label} onValueChange={label => {
            setChoices(current => current.map(choice => choice.id === id ? { id, label } : choice));
          }} maxLength={100} required />
          {choices.length > 2 && <Button variant="quiet" aria-label={`Remove choice ${index + 1}`} onClick={() => {
            setChoices(current => current.filter(choice => choice.id !== id));
            setPreviewValue(null);
          }}><ConsoleIcon name="close" /></Button>}
        </div>)}
        {choices.length < 10 && <Button variant="quiet" onClick={() => {
          const id = `choice-${nextChoice.current++}`;
          setChoices(current => [...current, { id, label: '' }]);
        }}><ConsoleIcon name="plus" /> Add choice</Button>}
      </fieldset>}
      {hasPlaceholder && <TextField label="Answer placeholder (optional)" maxLength={200} disabled={busy}
        value={placeholder} onValueChange={setPlaceholder} />}
      {hasTextLimit && <TextField label="Character limit (optional)" type="number" min={1} max={5000} step={1} disabled={busy}
        placeholder={String(textLimits[type])} value={maxLength} onValueChange={setMaxLength} />}
      <PollSelect label="Audience results" items={visibilityChoices} value={visibility} onValueChange={setVisibility} disabled={busy} />
      <Feedback error={validation || (attempted ? error : '')} />
      <div className="console-actions">
        <Button variant="quiet" disabled={busy} onClick={onDismiss}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Saving…' : 'Save poll'}</Button>
      </div>
    </form>
    <details className="console-poll-preview" onToggle={event => setPreviewOpen(event.currentTarget.open)}>
      <summary>Audience preview</summary>
      {previewOpen && <>
        <p className="console-poll-title">{question.trim() || 'Your poll question'}</p>
        <PollControl key={type} poll={{
          question,
          type,
          settings,
          options: choices.map(({ id, label }, index) => ({ id, label: label.trim() || `Choice ${index + 1}` })),
        }} value={previewValue} onValueChange={setPreviewValue} />
      </>}
    </details>
  </Dialog>;
}

function PollResults({ poll }) {
  return <div className="console-card-content">
    <p className="console-poll-title">{poll.question}</p>
    <PollSummary poll={poll} />
    {!!poll.responses?.length && <ul className="console-queue console-poll-responses" aria-label="Individual responses">
      {poll.responses.map(({ id, answer }) => <li className="console-question" key={id}>{answer}</li>)}
    </ul>}
  </div>;
}

export function PollQueue({ polls, focusedPoll, ended, busy, error, onCommand }) {
  const [dialog, setDialog] = useState(null);
  const selectedPoll = dialog?.pollId ? polls.find(poll => poll.id === dialog.pollId) : null;
  const active = focusedPoll?.status === 'open' ? focusedPoll : null;

  function move(index, offset) {
    const pollIds = polls.map(({ id }) => id);
    [pollIds[index], pollIds[index + offset]] = [pollIds[index + offset], pollIds[index]];
    onCommand('reorder_polls', { pollIds });
  }

  async function submit(action, payload) {
    if (await onCommand(action, payload)) setDialog(null);
  }

  return <section className="console-card" aria-labelledby="poll-title">
    <div className="console-card-header">
      <div>
        <h2 id="poll-title">Poll questions</h2>
        <p className="console-muted console-subhead">{active ? 'Opening another poll closes the live poll.' : ended ? 'Event closed' : 'No poll is live'}</p>
      </div>
      {!ended && <Button variant="primary" disabled={busy} onClick={() => setDialog({ mode: 'add' })}><ConsoleIcon name="plus" /> Add poll</Button>}
    </div>
    {polls.length ? <ol className="console-poll-list">
      {polls.map((poll, index) => {
        const [action, label] = pollActions[poll.status];
        const ready = poll.status === 'ready';
        return <li className="console-poll-row" key={poll.id} data-state={poll.status}>
          <div className="console-poll-row-header">
            <div>
              <h3>{poll.question}</h3>
              <p className="console-muted console-subhead">{typeLabels[poll.type ?? 'multiple_choice']} · {visibilityLabels[poll.visibility]}</p>
            </div>
            <Badge state={poll.status}>{statusLabels[poll.status]}</Badge>
          </div>
          {poll.status === 'open' && <div className="console-live-results"><PollSummary poll={poll} /></div>}
          <div className="console-actions">
            {!ended && <Button variant={poll.status === 'open' ? 'light' : 'primary'} disabled={busy}
              onClick={() => onCommand(action, { pollId: poll.id })}>{label}</Button>}
            {!ready && <Button disabled={busy} onClick={() => setDialog({ mode: 'results', pollId: poll.id })}>View results</Button>}
            {!ended && ready && <>
              <Button disabled={busy} onClick={() => setDialog({ mode: 'edit', pollId: poll.id })}>Edit</Button>
              <Button variant="quiet" disabled={busy} onClick={() => setDialog({ mode: 'remove', pollId: poll.id })}>Remove</Button>
            </>}
            {!ended && polls.length > 1 && <>
              <Button variant="quiet" disabled={busy || index === 0} title="Move up" aria-label={`Move ${poll.question} up`} onClick={() => move(index, -1)}>↑</Button>
              <Button variant="quiet" disabled={busy || index === polls.length - 1} title="Move down" aria-label={`Move ${poll.question} down`} onClick={() => move(index, 1)}>↓</Button>
            </>}
          </div>
        </li>;
      })}
    </ol> : <div className="console-card-content"><p className="console-muted">No poll questions yet.</p></div>}
    {(dialog?.mode === 'add' || (dialog?.mode === 'edit' && selectedPoll)) && <PollEditor
      poll={selectedPoll} busy={busy} error={error} onDismiss={() => setDialog(null)}
      onSave={draft => submit(selectedPoll ? 'edit_poll' : 'add_poll', { ...draft, ...(selectedPoll ? { pollId: selectedPoll.id } : {}) })} />}
    {dialog?.mode === 'results' && selectedPoll && <Dialog title="Poll results" onDismiss={() => setDialog(null)}>
      <PollResults poll={selectedPoll} />
    </Dialog>}
    {dialog?.mode === 'remove' && selectedPoll && <Dialog title="Remove this poll?" dismissible={!busy} onDismiss={() => setDialog(null)}>
      <div className="console-card-content">
        <p className="console-description">{selectedPoll.question}</p>
        <Feedback error={error} />
        <div className="console-end">
          <Button disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => submit('remove_poll', { pollId: selectedPoll.id })}>Remove poll</Button>
        </div>
      </div>
    </Dialog>}
  </section>;
}
