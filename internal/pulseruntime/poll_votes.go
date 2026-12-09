package pulseruntime

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

var pollEmail = regexp.MustCompile(`^[^\s\p{Z}@]+@[^\s\p{Z}@]+\.[^\s\p{Z}@]+$`)

// Adapted from PocketContext Forms' ValidateAnswer. Pulse requires an answer
// for each ballot and uses stable option IDs instead of choice labels.
func pollAnswer(poll object, value any) any {
	if len(encode(value)) > 8192 {
		fail(400, "INVALID_INPUT", "The answer is too large.")
	}
	kind := str(poll["type"])
	switch kind {
	case "multiple_choice", "dropdown":
		return input(value, "Option ID", 128)
	case "checkboxes":
		values, ok := value.([]any)
		if !ok || len(values) == 0 || len(values) > 10 {
			fail(400, "INVALID_INPUT", "Choose one or more options.")
		}
		choices := make([]string, len(values))
		for i, choice := range values {
			choices[i] = input(choice, "Option ID", 128)
		}
		slices.Sort(choices)
		if len(slices.Compact(slices.Clone(choices))) != len(choices) {
			fail(400, "INVALID_INPUT", "Each option can only be chosen once.")
		}
		return choices
	case "yes_no":
		answer, ok := value.(bool)
		if !ok {
			fail(400, "INVALID_INPUT", "Choose Yes or No.")
		}
		return answer
	case "short_text", "long_text":
		answer := str(value)
		limit := 120
		if kind == "long_text" {
			limit = 2000
		}
		if settings, ok := decode(poll["settings"]).(map[string]any); ok {
			if length, ok := settings["maxLength"].(float64); ok {
				limit = int(length)
			}
		}
		if strings.TrimSpace(answer) == "" || strings.ContainsRune(answer, 0) || utf8.RuneCountInString(answer) > limit {
			fail(400, "INVALID_INPUT", fmt.Sprintf("Enter an answer of 1–%d characters.", limit))
		}
		return answer
	case "email":
		answer := strings.TrimSpace(str(value))
		if len(answer) > 254 || !pollEmail.MatchString(answer) || strings.ContainsRune(answer, 0) {
			fail(400, "INVALID_INPUT", "Enter a valid email address.")
		}
		return answer
	case "number":
		answer, ok := value.(float64)
		if !ok || math.IsNaN(answer) || math.IsInf(answer, 0) {
			fail(400, "INVALID_INPUT", "Enter a valid number.")
		}
		if answer == 0 {
			return float64(0)
		}
		return answer
	case "date":
		answer := strings.TrimSpace(str(value))
		parsed, err := time.Parse(time.DateOnly, answer)
		if err != nil || parsed.Year() < 1 || parsed.Format(time.DateOnly) != answer {
			fail(400, "INVALID_INPUT", "Enter a valid date (YYYY-MM-DD).")
		}
		return answer
	default:
		fail(400, "INVALID_INPUT", "Choose a supported question type.")
		return nil
	}
}

func (q *Query) validateChoices(poll object, answer any) {
	var choices []string
	switch poll["type"] {
	case "multiple_choice", "dropdown":
		choices = []string{str(answer)}
	case "checkboxes":
		choices = answer.([]string)
	default:
		return
	}
	allowed := map[string]bool{}
	for _, option := range q.options(poll["id"]) {
		allowed[str(option["id"])] = true
	}
	for _, choice := range choices {
		if !allowed[choice] {
			fail(400, "INVALID_INPUT", "Choose an answer from the current poll.")
		}
	}
}

func ballotReceipt(pollID string, answer any, receiptID any, generation any, legacy bool) object {
	result := object{"id": receiptID, "status": "accepted", "generation": generation}
	if legacy {
		result["optionId"] = answer
	} else {
		result["pollId"], result["answer"] = pollID, answer
	}
	return result
}

func (q *Query) Vote(id, participant string, body object) object {
	requestID := input(body["requestId"], "Request ID", 128)
	generation := positive(body["generation"], "Include the open poll generation.")
	value, legacy := body["optionId"]
	var pollID, signature string
	var answer any
	if legacy {
		_, hasPoll := body["pollId"]
		_, hasAnswer := body["answer"]
		if hasPoll || hasAnswer {
			fail(400, "INVALID_INPUT", "Send either a legacy option ID or a poll ID with an answer.")
		}
		answer = input(value, "Option ID", 128)
		signature = digest(answer, generation)
	} else {
		pollID = input(body["pollId"], "Poll ID", 128)
		poll := q.one("SELECT * FROM pulse_polls WHERE event_id=? AND id=?", id, pollID)
		if poll == nil {
			fail(409, "POLL_CLOSED", "This poll is closed.")
		}
		answer = pollAnswer(poll, body["answer"])
		signature = digest(pollID, generation, answer)
	}
	return q.receipt(id, participant, "vote", requestID, signature, func() object {
		poll := q.focusedPoll(id)
		if legacy {
			// A persisted legacy request has no poll ID. Resolve the choice in
			// its own poll, including when a different poll is now open.
			target := q.one(`SELECT p.id,p.type FROM pulse_polls p JOIN pulse_options o ON p.id=o.poll_id
				WHERE p.event_id=? AND o.id=?`, id, answer)
			if poll["status"] == "open" && target == nil {
				fail(400, "INVALID_INPUT", "Choose an answer from the current poll.")
			}
			if target != nil && target["type"] != "multiple_choice" {
				fail(400, "INVALID_INPUT", "Include the poll ID and a typed answer.")
			}
			pollID = str(target["id"])
		}
		if poll["status"] != "open" || poll["id"] != pollID {
			fail(409, "POLL_CLOSED", "This poll is closed.")
		}
		if poll["generation"] != generation {
			fail(409, "STALE_GENERATION", "This submission is for an earlier opening of the poll.")
		}
		q.validateChoices(poll, answer)
		encoded := encode(answer)
		previous := q.one("SELECT answer,receipt_id,generation FROM pulse_ballots WHERE poll_id=? AND participant_id=?", pollID, participant)
		if previous != nil {
			if previous["answer"] != encoded {
				fail(409, "ALREADY_VOTED", "Your vote is already recorded.")
			}
			return ballotReceipt(pollID, answer, previous["receipt_id"], previous["generation"], legacy)
		}
		receiptID := uuid()
		q.exec(`INSERT INTO pulse_ballots (event_id,participant_id,poll_id,answer,legacy,receipt_id,generation)
			VALUES (?,?,?,?,?,?,?)`, id, participant, pollID, encoded, legacy, receiptID, generation)
		q.record(id, "vote_accepted", pollID, "participant", poll["visibility"] == "live", false)
		return ballotReceipt(pollID, answer, receiptID, generation, legacy)
	})
}
