# Pulse client contract

The existing event API paths, JSON responses, input shapes, IDs, report format, and event links stay in use. The former `/api/host/login`, `/api/host/logout`, and `/api/host/session` routes are retired.

| Client | Request |
| --- | --- |
| Host console | Use Core sign-in and send `Authorization: Bearer <PocketBase token>` on every owner API request, including the report download and live stream. Core provides `GET /api/bundle/auth-mode` and `POST /api/collections/users/auth-refresh`. |
| Join screen | `POST /api/join` accepts its existing JSON body, including a previous participant token when rejoining. |
| Participant, moderator, display | Send the existing token in `X-Pulse-Event-Token` with `X-Pulse-Role: participant`, `moderator`, or `display`. |
| Live clients | Fetch `GET /api/events/{id}/stream` with the appropriate headers. No credentials in the stream URL. |

Existing `/join`, `/join/{link}`, `/present/{eventId}`, and `/moderate/{eventId}` links still resolve to their embedded screens. Existing query and fragment state stays with the client. A moderator can review questions on the main origin. Owner actions and the report require the Core owner session.

Pulse JSON errors retain `{"error":{"code":"…","message":"…","details":{…}}}`, omitting details when absent. Check the HTTP status when Core or a proxy returns its own error body.

The stream sends `snapshot` for the initial and subsequent changed projections. Snapshot IDs equal the version in the JSON data. `access-revoked` carries `{}` and terminates the stream. Heartbeats are `:` comments. On EOF or transport error, use the same credentials for `GET /api/events/{id}/snapshot` while reconnecting. The server bounds an individual stream to allow Core maintenance to drain it.

The managed guest should acknowledge durable writes before responding to `POST /api/join`, `POST /api/events`, and `POST /api/events/{id}/{commands,votes,questions}`. GET streams require flushing and cancellation during drain.
