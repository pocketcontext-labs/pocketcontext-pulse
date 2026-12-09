package pulseruntime

import (
	"fmt"
	"strings"
)

func (q *Query) Report(id string) string {
	event := q.event(id)
	if event["status"] != "closed" {
		fail(409, "EVENT_OPEN", "Close the event before exporting its final results.")
	}
	polls := q.polls(id)
	var csv strings.Builder
	if len(polls) == 0 || (len(polls) == 1 && polls[0]["type"] == "multiple_choice") {
		csv.WriteString("event,poll,option,votes\r\n")
		if len(polls) == 1 {
			poll := q.pollView(polls[0], "host")
			for _, row := range poll["options"].([]object) {
				fmt.Fprintf(&csv, "%s,%s,%s,%d\r\n", csvCell(event["title"]), csvCell(poll["question"]), csvCell(row["label"]), row["count"])
			}
		}
		return csv.String()
	}
	csv.WriteString("event,poll_id,poll,type,answer,responses\r\n")
	for _, raw := range polls {
		poll := q.pollView(raw, "host")
		prefix := fmt.Sprintf("%s,%s,%s,%s", csvCell(event["title"]), csvCell(poll["id"]), csvCell(poll["question"]), csvCell(poll["type"]))
		row := func(answer any, count any) {
			fmt.Fprintf(&csv, "%s,%s,%v\r\n", prefix, csvCell(answer), count)
		}
		results := poll["results"].(object)
		switch poll["type"] {
		case "multiple_choice", "checkboxes", "dropdown":
			for _, tally := range results["options"].([]object) {
				row(tally["label"], tally["votes"])
			}
		case "yes_no":
			row("Yes", results["yes"])
			row("No", results["no"])
		case "date":
			for _, bucket := range results["dates"].([]object) {
				row(bucket["date"], bucket["count"])
			}
		case "number":
			for _, ballot := range q.rows("SELECT answer FROM pulse_ballots WHERE poll_id=? ORDER BY rowid", poll["id"]) {
				row(ballot["answer"], 1)
			}
		default:
			for _, response := range poll["responses"].([]object) {
				row(response["answer"], 1)
			}
		}
		row("", results["totalResponses"])
	}
	return csv.String()
}
