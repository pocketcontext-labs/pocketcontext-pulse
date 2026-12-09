function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The active session still works when browser storage is unavailable.
  }
}

function alias(entry) {
  return `pulse.entry.${entry.link ? `link.${entry.link}` : `code.${entry.code}`}`;
}

export function resumeToken(entry) {
  const eventId = load(alias(entry), null);
  return eventId ? load(`pulse.participant.${eventId}`, undefined) : undefined;
}

export function activeEntry() {
  try {
    return JSON.parse(sessionStorage.getItem('pulse.activeEntry'));
  } catch {
    return null;
  }
}

export function setActiveEntry(entry) {
  try {
    if (entry) sessionStorage.setItem('pulse.activeEntry', JSON.stringify(entry));
    else sessionStorage.removeItem('pulse.activeEntry');
  } catch {
    // Entry information remains available in the open page.
  }
}

export function saveParticipant(entry, { eventId, token, snapshot }) {
  const key = `pulse.participant.${eventId}`;
  const previous = load(key, null);
  if (previous && previous !== token) saveQueue(eventId, []);
  save(alias(entry), eventId);
  save(alias({ code: snapshot.event.code }), eventId);
  save(key, token);
  setActiveEntry(entry);
}

export function loadQueue(eventId) {
  return load(`pulse.pending.${eventId}`, []);
}

export function saveQueue(eventId, items) {
  save(`pulse.pending.${eventId}`, items);
}

export function displayToken(eventId) {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('token');
  const key = `pulse.display.${eventId}`;
  try {
    if (fromLink) sessionStorage.setItem(key, fromLink);
    return fromLink || sessionStorage.getItem(key);
  } catch {
    return fromLink;
  }
}

export function matchesPoll(vote, poll) {
  if (!vote || !poll || vote.generation !== poll.generation) return false;
  return vote.pollId ? vote.pollId === poll.id : Boolean(poll.options?.some(option => option.id === vote.optionId));
}
