package pulseruntime

import (
	"encoding/json"
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

type pollDefinition struct {
	question   string
	kind       string
	visibility string
	settings   object
	labels     []string
}

func parsePoll(body object) pollDefinition {
	poll := pollDefinition{
		question:   input(body["question"], "Poll question", 240),
		kind:       str(body["type"]),
		visibility: "live",
		settings:   object{},
	}
	if visibility, ok := body["visibility"]; ok {
		poll.visibility = str(visibility)
	}
	switch poll.visibility {
	case "live", "after-close", "never":
	default:
		fail(400, "INVALID_INPUT", "Choose a supported results visibility.")
	}

	switch poll.kind {
	case "multiple_choice", "checkboxes", "dropdown":
		options, ok := body["options"].([]any)
		if !ok || len(options) < 2 || len(options) > 10 {
			fail(400, "INVALID_INPUT", "Provide 2 to 10 answer choices.")
		}
		seen := map[string]bool{}
		for _, option := range options {
			label := input(option, "Answer choice", 100)
			folded := strings.ToLower(label)
			if seen[folded] {
				fail(400, "INVALID_INPUT", "Provide distinct answer choices.")
			}
			seen[folded] = true
			poll.labels = append(poll.labels, label)
		}
	case "yes_no", "short_text", "long_text", "email", "number", "date":
	default:
		fail(400, "INVALID_INPUT", "Choose a supported question type.")
	}

	if raw, present := body["settings"]; present {
		settings, ok := raw.(map[string]any)
		if !ok {
			fail(400, "INVALID_INPUT", "Include valid question settings.")
		}
		if value, present := settings["placeholder"]; present {
			placeholder, ok := value.(string)
			placeholder = strings.TrimSpace(placeholder)
			if !ok || utf8.RuneCountInString(placeholder) > 200 || strings.ContainsRune(placeholder, 0) {
				fail(400, "INVALID_INPUT", "The placeholder must be at most 200 characters.")
			}
			poll.settings["placeholder"] = placeholder
		}
		if value, present := settings["maxLength"]; present {
			if poll.kind != "short_text" && poll.kind != "long_text" {
				fail(400, "INVALID_INPUT", "Only text questions support a maximum length.")
			}
			length := positive(value, "Set a maximum length from 1 to 5000 characters.")
			if length > 5000 {
				fail(400, "INVALID_INPUT", "Set a maximum length from 1 to 5000 characters.")
			}
			poll.settings["maxLength"] = length
		}
	}
	return poll
}

func decode(value any) any {
	var result any
	check(json.Unmarshal([]byte(str(value)), &result))
	return result
}

func (q *Query) polls(id string) []object {
	return q.rows("SELECT * FROM pulse_polls WHERE event_id=? ORDER BY position", id)
}

func (q *Query) focusedPoll(id string) object {
	return q.one(`SELECT pulse_polls.* FROM pulse_poll_focus
		JOIN pulse_polls ON pulse_polls.event_id=pulse_poll_focus.event_id AND pulse_polls.id=pulse_poll_focus.poll_id
		WHERE pulse_poll_focus.event_id=?`, id)
}

func (q *Query) pollTarget(id string, body object, legacy bool) object {
	if value, present := body["pollId"]; present {
		pollID := input(value, "Poll ID", 128)
		poll := q.one("SELECT * FROM pulse_polls WHERE event_id=? AND id=?", id, pollID)
		if poll == nil {
			fail(404, "POLL_NOT_FOUND", "Poll not found.")
		}
		return poll
	}
	if legacy {
		polls := q.polls(id)
		if len(polls) == 1 {
			return polls[0]
		}
	}
	transition("Choose which poll to update.")
	return nil
}

func (q *Query) addPoll(id string, definition pollDefinition) string {
	pollID := uuid()
	q.exec(`INSERT INTO pulse_polls (id,event_id,position,question,type,settings,visibility)
		VALUES (?,?,(SELECT coalesce(max(position)+1,0) FROM pulse_polls WHERE event_id=?),?,?,?,?)`,
		pollID, id, id, definition.question, definition.kind, encode(definition.settings), definition.visibility)
	q.saveOptions(pollID, definition.labels)
	return pollID
}

func (q *Query) saveOptions(pollID string, labels []string) {
	for position, label := range labels {
		q.exec("INSERT INTO pulse_options VALUES (?,?,?,?)", pollID, uuid(), label, position)
	}
}

func (q *Query) preparePoll(id, action string, body object) {
	resource := id
	switch action {
	case "add_poll":
		resource = q.addPoll(id, parsePoll(body))
	case "edit_poll", "remove_poll":
		poll := q.pollTarget(id, body, false)
		if poll["status"] != "ready" {
			transition("Only a prepared poll can be changed or removed.")
		}
		resource = str(poll["id"])
		q.exec("DELETE FROM pulse_options WHERE poll_id=?", resource)
		if action == "remove_poll" {
			q.exec("DELETE FROM pulse_polls WHERE event_id=? AND id=?", id, resource)
		} else {
			definition := parsePoll(body)
			q.exec(`UPDATE pulse_polls SET question=?,type=?,settings=?,visibility=? WHERE event_id=? AND id=?`,
				definition.question, definition.kind, encode(definition.settings), definition.visibility, id, resource)
			q.saveOptions(resource, definition.labels)
		}
	case "reorder_polls":
		polls := q.polls(id)
		values, ok := body["pollIds"].([]any)
		if !ok || len(values) != len(polls) {
			fail(400, "INVALID_INPUT", "Supply every poll in the new order.")
		}
		remaining := map[string]bool{}
		for _, poll := range polls {
			remaining[str(poll["id"])] = true
		}
		// Moving current positions below zero avoids uniqueness collisions.
		q.exec("UPDATE pulse_polls SET position=-position-1 WHERE event_id=?", id)
		for position, value := range values {
			pollID := str(value)
			if !remaining[pollID] {
				fail(400, "INVALID_INPUT", "Supply every poll once in the new order.")
			}
			delete(remaining, pollID)
			q.exec("UPDATE pulse_polls SET position=? WHERE event_id=? AND id=?", position, id, pollID)
		}
	}
	q.record(id, action, resource, "host", false, true)
}

func (q *Query) pollCommand(id, action string, body object) {
	var resource string
	switch action {
	case "add_poll", "edit_poll", "remove_poll", "reorder_polls":
		q.preparePoll(id, action, body)
		return
	case "open_poll", "reopen_poll":
		poll := q.pollTarget(id, body, true)
		resource = str(poll["id"])
		required := "ready"
		if action == "reopen_poll" {
			required = "closed"
		}
		if poll["status"] != required {
			transition("This poll cannot open from its current state.")
		}
		q.exec("UPDATE pulse_polls SET status='closed' WHERE event_id=? AND status='open'", id)
		q.exec("UPDATE pulse_polls SET status='open',generation=generation+1 WHERE id=?", resource)
		q.exec(`INSERT INTO pulse_poll_focus VALUES (?,?) ON CONFLICT(event_id) DO UPDATE SET poll_id=excluded.poll_id`, id, resource)
		q.exec("UPDATE pulse_events SET status='live' WHERE id=?", id)
	case "close_poll":
		poll := q.pollTarget(id, body, true)
		resource = str(poll["id"])
		if poll["status"] != "open" {
			transition("Only an open poll can be closed.")
		}
		q.exec("UPDATE pulse_polls SET status='closed' WHERE id=?", resource)
	case "close_event":
		now := time.Now()
		q.exec("UPDATE pulse_polls SET status='closed' WHERE event_id=? AND status='open'", id)
		q.exec("UPDATE pulse_events SET status='closed',closed_at=? WHERE id=?", stamp(now), id)
		q.exec("UPDATE pulse_code_reservations SET release_at=? WHERE event_id=?", now.Add(15*time.Minute).UnixMilli(), id)
		resource = id
	default:
		fail(400, "INVALID_INPUT", "Unknown event command.")
	}
	q.record(id, action, resource, "host", true, true)
}

func (q *Query) options(poll any) []object {
	return q.rows("SELECT id,label FROM pulse_options WHERE poll_id=? ORDER BY position", poll)
}

func privateAnswer(kind string) bool {
	return kind == "short_text" || kind == "long_text" || kind == "email"
}

func (q *Query) pollView(poll object, role string) object {
	options := q.options(poll["id"])
	kind := str(poll["type"])
	visibility := poll["visibility"]
	view := object{"id": poll["id"], "question": poll["question"], "options": options,
		"visibility": visibility, "status": poll["status"], "generation": poll["generation"],
		"type": kind, "settings": decode(poll["settings"]), "results": nil}
	// The position of a focused poll would disclose the private prepared order.
	if role == "host" {
		view["position"] = poll["position"]
	}
	if role != "host" && visibility != "live" && (visibility != "after-close" || poll["status"] != "closed") {
		return view
	}

	total := q.one("SELECT count(*) AS total FROM pulse_ballots WHERE poll_id=?", poll["id"])["total"]
	results := object{"totalResponses": total}
	view["totalVotes"] = total
	view["results"] = results
	switch kind {
	case "multiple_choice", "checkboxes", "dropdown":
		tallies := make([]object, 0, len(options))
		counts := map[string]int64{}
		// json_each emits one row for scalar selections and one per element for checkboxes.
		for _, row := range q.rows(`SELECT choice.value AS id,count(*) AS votes
			FROM pulse_ballots, json_each(pulse_ballots.answer) AS choice
			WHERE poll_id=? GROUP BY choice.value`, poll["id"]) {
			counts[str(row["id"])] = number(row["votes"])
		}
		for _, option := range options {
			votes := counts[str(option["id"])]
			option["count"] = votes
			tallies = append(tallies, object{"id": option["id"], "label": option["label"], "votes": votes})
		}
		results["options"] = tallies
	case "yes_no":
		yes := number(q.one("SELECT count(*) AS total FROM pulse_ballots WHERE poll_id=? AND answer='true'", poll["id"])["total"])
		results["yes"], results["no"] = yes, number(total)-yes
	case "number":
		if number(total) > 0 {
			mean := 0.0
			for i, ballot := range q.rows("SELECT answer FROM pulse_ballots WHERE poll_id=? ORDER BY rowid", poll["id"]) {
				next := decode(ballot["answer"]).(float64)
				n := float64(i + 1)
				if math.Signbit(mean) == math.Signbit(next) {
					mean += (next - mean) / n
				} else {
					mean = mean - mean/n + next/n
				}
			}
			results["mean"] = mean
		}
	case "date":
		results["dates"] = q.rows(`SELECT json_extract(answer,'$') AS date,count(*) AS count
			FROM pulse_ballots WHERE poll_id=? GROUP BY answer ORDER BY answer`, poll["id"])
	default:
		if role == "host" && privateAnswer(kind) {
			responses := q.rows("SELECT receipt_id AS id,answer FROM pulse_ballots WHERE poll_id=? ORDER BY rowid", poll["id"])
			for _, row := range responses {
				row["answer"] = decode(row["answer"])
			}
			view["responses"] = responses
		}
	}
	return view
}

func (q *Query) Snapshot(id, role, participant string) object {
	event, focused := q.event(id), q.focusedPoll(id)
	version := event["version"]
	switch role {
	case "participant", "display":
		version = event["public_version"]
	case "moderator":
		version = event["moderator_version"]
	}
	where := "WHERE event_id=?"
	if publicRole(role) {
		where += " AND status='approved'"
	}
	questions := q.rows("SELECT id,text,status,created_at AS createdAt FROM pulse_questions "+where+" ORDER BY created_at,id", id)
	result := object{"version": version, "event": q.summary(event, role), "poll": nil, "questions": questions}
	if role == "host" {
		queue := q.polls(id)
		for i, poll := range queue {
			view := q.pollView(poll, role)
			queue[i] = view
			if poll["id"] == focused["id"] || (focused == nil && len(queue) == 1) {
				result["poll"] = view
			}
		}
		result["polls"] = queue
	} else if focused != nil {
		result["poll"] = q.pollView(focused, role)
		if role == "participant" {
			ballot := q.one("SELECT answer,legacy FROM pulse_ballots WHERE poll_id=? AND participant_id=?", focused["id"], participant)
			if ballot != nil {
				answer := decode(ballot["answer"])
				view := object{"generation": focused["generation"]}
				if ballot["legacy"] == int64(1) {
					view["optionId"] = answer
				} else {
					view["pollId"], view["answer"] = focused["id"], answer
				}
				result["myVote"] = view
			}
		}
	}
	return result
}
