export function AudienceBrand() {
  return <div className="aud-brand"><span className="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M3 12h4l2.5-6 4.5 12 2.5-6H21" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg></span><span>Pulse</span></div>;
}

export function LockIcon() {
  return <svg viewBox="0 0 24 24" fill="none" width="17" height="17" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2" stroke="currentColor" strokeWidth="1.6"/><path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>;
}

export function ConnectionLabel({ status }) {
  const connected = status === 'live' || status === 'polling';
  const label = connected ? 'Live updates' : status === 'offline' ? 'Offline' : status === 'connecting' ? 'Connecting' : 'Reconnecting';
  return <span className={`aud-connection${connected ? ' aud-connection--live' : ''}`} role="status"><span aria-hidden="true" />{label}</span>;
}

export function PollResults({ options, totalVotes, selectedId }) {
  const mostVotes = Math.max(0, ...options.map(option => option.count || 0));
  return <div className="aud-results">
    <ul className="aud-result-list" aria-label="Poll results">
      {options.map(option => {
        const count = option.count ?? 0;
        const percent = totalVotes ? Math.round((count / totalVotes) * 100) : 0;
        return <li key={option.id} className={`aud-result-row${count > 0 && count === mostVotes ? ' aud-result-row--leading' : ''}`}>
          <div className="aud-result-detail"><span>{option.label}{selectedId === option.id && <small>Your vote</small>}</span><span className="aud-result-value"><small>{count} {count === 1 ? 'vote' : 'votes'}</small><strong>{percent}%</strong></span></div>
          <div className="aud-result-track" aria-hidden="true"><span style={{ width: `${percent}%` }} /></div>
        </li>;
      })}
    </ul>
    <p className="aud-total">{totalVotes} {totalVotes === 1 ? 'vote' : 'votes'}</p>
  </div>;
}

