import { Checkbox, CheckboxGroup, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { Textarea } from '@ui-sdk/react/textarea';
import './poll-controls.css';

export const pollTypes = [
  ['multiple_choice', 'Multiple choice'],
  ['checkboxes', 'Checkboxes'],
  ['dropdown', 'Dropdown'],
  ['yes_no', 'Yes / No'],
  ['short_text', 'Short text'],
  ['long_text', 'Long text'],
  ['email', 'Email'],
  ['number', 'Number'],
  ['date', 'Date'],
];

const yesNo = [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }];
const scalarFields = {
  short_text: { label: 'Your answer', type: 'text', placeholder: 'Type your answer', maxLength: 120 },
  long_text: { label: 'Your answer', placeholder: 'Write your answer', maxLength: 2000 },
  email: { label: 'Email address', type: 'email', placeholder: 'name@example.com' },
  number: { label: 'Your answer', type: 'number', placeholder: '0', step: 'any' },
  date: { label: 'Your answer', type: 'date' },
};

export function pollAnswer(poll, value) {
  switch (poll.type) {
    case 'checkboxes':
      return Array.isArray(value) && value.length ? value : undefined;
    case 'yes_no':
      return typeof value === 'boolean' ? value : undefined;
    case 'number':
      if (value == null || value === '') return undefined;
      return Number.isFinite(Number(value)) ? Number(value) : undefined;
    default:
      return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }
}

export function PollControl({ poll, value, onValueChange }) {
  const options = poll.options ?? [];
  const type = poll.type ?? 'multiple_choice';
  if (type === 'multiple_choice' || type === 'yes_no') {
    const binary = type === 'yes_no';
    const selection = binary && value != null ? (value ? 'yes' : 'no') : value ?? null;
    return <Field>
      <FieldLabel className="aud-option-label">Choose one answer</FieldLabel>
      <RadioGroup className="aud-options" name="choice" value={selection} onValueChange={next => onValueChange(binary && next != null ? next === 'yes' : next)}>
        {(binary ? yesNo : options).map(option => <label key={option.id} className="aud-option">
          <Radio value={option.id}><RadioIndicator /></Radio>
          <span>{option.label}</span>
        </label>)}
      </RadioGroup>
    </Field>;
  }
  if (type === 'checkboxes') {
    return <Field>
      <FieldLabel className="aud-option-label">Choose one or more answers</FieldLabel>
      <CheckboxGroup className="aud-options" name="choices" value={Array.isArray(value) ? value : []} onValueChange={onValueChange}>
        {options.map(option => <label key={option.id} className="aud-option">
          <Checkbox value={option.id}><CheckboxIndicator /></Checkbox>
          <span>{option.label}</span>
        </label>)}
      </CheckboxGroup>
    </Field>;
  }
  if (type === 'dropdown') {
    return <Field>
      <FieldLabel className="aud-option-label">Choose one answer</FieldLabel>
      <Select name="choice" value={value ?? null} onValueChange={onValueChange} placeholder="Select an option">
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map(option => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>;
  }
  const field = scalarFields[type];
  if (!field) return null;
  const { label, ...defaults } = field;
  const props = {
    ...defaults,
    value: value == null ? '' : String(value),
    onValueChange,
    placeholder: poll.settings?.placeholder || defaults.placeholder,
    maxLength: poll.settings?.maxLength ?? defaults.maxLength,
    required: true,
  };
  return <Field>
    <FieldLabel className="aud-option-label">{label}</FieldLabel>
    {type === 'long_text' ? <Textarea {...props} rows={4} /> : <Input {...props} />}
  </Field>;
}

function ResponseCount({ count, noun = 'response' }) {
  return <p className="aud-total">{count} {noun}{count === 1 ? '' : 's'}</p>;
}

export function PollSummary({ poll, selected }) {
  const results = poll.results;
  const total = results?.totalResponses ?? poll.totalVotes;
  if (!Number.isInteger(total)) return null;
  const type = poll.type ?? 'multiple_choice';
  let rows;
  if (type === 'multiple_choice' || type === 'dropdown' || type === 'checkboxes') {
    rows = (results?.options ?? poll.options ?? []).map(option => ({
      ...option, count: option.votes ?? option.count ?? 0,
    }));
  } else if (type === 'yes_no') {
    rows = yesNo.map(option => ({ ...option, count: results?.[option.id] ?? 0 }));
    selected = typeof selected === 'boolean' ? (selected ? 'yes' : 'no') : null;
  } else if (type === 'date') {
    rows = results?.dates?.map(({ date, count }) => ({ id: date, label: date, count })) ?? [];
  } else {
    return <div className="aud-results">
      {type === 'number' && Number.isFinite(results?.mean) && <p className="aud-result-average">Average <strong>{new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 }).format(results.mean)}</strong></p>}
      <ResponseCount count={total} />
    </div>;
  }
  const most = Math.max(0, ...rows.map(row => row.count));
  const unit = type === 'checkboxes' ? 'selection' : type === 'date' ? 'response' : 'vote';
  return <div className="aud-results">
    {rows.length > 0 && <ul className="aud-result-list" aria-label="Poll results">
      {rows.map(({ id, label, count }) => {
        const percent = total ? Math.round((count / total) * 100) : 0;
        const chosen = Array.isArray(selected) ? selected.includes(id) : selected === id;
        return <li key={id} className={count > 0 && count === most ? 'aud-result-row aud-result-row--leading' : 'aud-result-row'}>
          <div className="aud-result-detail"><span>{label}{chosen && <small>Your {unit}</small>}</span><span className="aud-result-value"><small>{count} {unit}{count === 1 ? '' : 's'}</small><strong>{percent}%</strong></span></div>
          <div className="aud-result-track" aria-hidden="true"><span style={{ width: `${percent}%` }} /></div>
        </li>;
      })}
    </ul>}
    <ResponseCount count={total} noun={unit === 'vote' ? 'vote' : 'response'} />
  </div>;
}
