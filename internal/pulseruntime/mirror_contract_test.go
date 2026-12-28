package pulseruntime

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

func TestMirrorTextFieldLimits(t *testing.T) {
	app, _ := newTestApp(t)

	violations, err := mirror.CheckTextFieldLimits(app, mirror.TextFieldLintOptions{})
	if err != nil {
		t.Fatalf("CheckTextFieldLimits failed: %v", err)
	}
	if len(violations) > 0 {
		t.Fatalf("mirror TextField.Max violations found:\n- %s", strings.Join(violations, "\n- "))
	}
}

func TestMirrorMemoryBudget(t *testing.T) {
	app, _ := newTestApp(t)

	rep, err := mirror.CheckMemoryBudget(140<<20, 120<<20, func() error {
		// Simulate a realistic multi-surface ingest burst (profiles, posts, comments, messages).
		for i := 0; i < 20; i++ {
			payload := fmt.Sprintf(`{
				"included": [
					{
						"$type": "com.linkedin.voyager.dash.identity.profile.Profile",
						"entityUrn": "urn:li:fsd_profile:ACoAABUDGET%03d",
						"publicIdentifier": "budget-member-%03d",
						"firstName": "Member",
						"lastName": "Num%03d",
						"headline": "Staff Engineer at Example Corp",
						"locationName": "Remote",
						"summary": "Testing Pulse memory budget under realistic ingest."
					},
					{
						"$type": "com.linkedin.voyager.dash.feed.Update",
						"entityUrn": "urn:li:fsd_update:(urn:li:activity:7279000000000000%03d,FEED_DETAIL,EMPTY,DEFAULT,false)",
						"actor": {
							"urn": "urn:li:fsd_profile:ACoAABUDGET%03d",
							"name": {"text": "Member Num%03d"},
							"navigationUrl": "https://www.linkedin.com/in/budget-member-%03d/"
						},
						"commentary": {"text": {"text": "Memory budget post body #%d with synthetic text."}}
					}
				]
			}`, i, i, i, i, i, i, i, i)
			if _, err := IngestBatch(app, IngestBatchRequest{
				Source:  "extension",
				Surface: "feed",
				PageURL: "https://www.linkedin.com/feed/",
				VoyagerPayloads: []VoyagerPayload{{
					URL:  "https://www.linkedin.com/voyager/api/graphql?queryId=feed",
					Body: json.RawMessage(payload),
				}},
			}, "extension"); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("CheckMemoryBudget failed (report=%+v): %v", rep, err)
	}
}
