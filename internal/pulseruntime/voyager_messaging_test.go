package pulseruntime

import (
	"encoding/json"
	"testing"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func TestCanonicalConversationKey(t *testing.T) {
	want := "urn:li:messagingThread:2-MjAyNjEyMjctconv123=="
	cases := []string{
		"urn:li:msg_conversation:(urn:li:fsd_profile:ACoAAOWNER,2-MjAyNjEyMjctconv123==)",
		"urn:li:msg_conversation:(urn:li:fsd_profile:ACoAAOWNER,2-MjAyNjEyMjctconv123%3D%3D)",
		"urn:li:messagingThread:2-MjAyNjEyMjctconv123==",
		"urn:li:msg_conversation:2-MjAyNjEyMjctconv123==",
		"urn:li:fs_conversation:2-MjAyNjEyMjctconv123==",
		"2-MjAyNjEyMjctconv123==",
	}
	for _, raw := range cases {
		if got := CanonicalConversationKey(raw); got != want {
			t.Fatalf("CanonicalConversationKey(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestExtractVoyagerNestedMessagingGraphQL(t *testing.T) {
	// Realistic nested GraphQL response from /voyager/api/voyagerMessagingGraphQL/graphql
	// where Conversation uses entityUrn tuple and Message uses backendConversationUrn.
	convPayload := `{
		"data": {
			"messengerConversationsBySyncToken": {
				"elements": [
					{
						"$type": "com.linkedin.messenger.Conversation",
						"entityUrn": "urn:li:msg_conversation:(urn:li:fsd_profile:ACoAAOWNER,2-conv123==)",
						"backendUrn": "urn:li:messagingThread:2-conv123==",
						"lastActivityAt": 1798371000000,
						"conversationParticipants": [
							{
								"hostIdentityUrn": "urn:li:fsd_profile:ACoAAOWNER",
								"participantType": {
									"member": {
										"firstName": {"text": "Alberto"},
										"lastName": {"text": "Miorin"},
										"profileUrl": "https://www.linkedin.com/in/alberto-miorin/"
									}
								}
							},
							{
								"hostIdentityUrn": "urn:li:fsd_profile:ACoAAADA",
								"participantType": {
									"member": {
										"firstName": {"text": "Ada"},
										"lastName": {"text": "Lovelace"},
										"headline": {"text": "Chief Scientist at Babbage"},
										"profileUrl": "https://www.linkedin.com/in/ada-lovelace/"
									}
								}
							}
						],
						"messages": {
							"elements": [
								{
									"$type": "com.linkedin.messenger.Message",
									"entityUrn": "urn:li:msg_message:(urn:li:fsd_profile:ACoAAOWNER,2-msg999==)",
									"backendConversationUrn": "urn:li:messagingThread:2-conv123==",
									"deliveredAt": 1798371000000,
									"body": {"text": "Hey Alberto, loved your PocketContext Pulse post!"},
									"sender": {
										"hostIdentityUrn": "urn:li:fsd_profile:ACoAAADA",
										"participantType": {
											"member": {
												"firstName": {"text": "Ada"},
												"lastName": {"text": "Lovelace"},
												"profileUrl": "https://www.linkedin.com/in/ada-lovelace/"
											}
										}
									}
								},
								{
									"$type": "com.linkedin.messenger.Message",
									"entityUrn": "urn:li:msg_message:(urn:li:fsd_profile:ACoAAOWNER,2-msg900==)",
									"backendConversationUrn": "urn:li:messagingThread:2-conv123==",
									"deliveredAt": 1798300000000,
									"body": {"text": "Older greeting from yesterday"},
									"sender": {
										"hostIdentityUrn": "urn:li:fsd_profile:ACoAAOWNER",
										"participantType": {
											"member": {
												"firstName": {"text": "Alberto"},
												"lastName": {"text": "Miorin"},
												"profileUrl": "https://www.linkedin.com/in/alberto-miorin/"
											}
										}
									}
								}
							]
						}
					}
				]
			}
		}
	}`

	batch := ExtractVoyagerBatch(VoyagerPayload{
		URL:        "https://www.linkedin.com/voyager/api/voyagerMessagingGraphQL/graphql?queryId=messengerConversations.abc",
		PageURL:    "https://www.linkedin.com/messaging/",
		CapturedAt: "2026-12-27T12:00:00Z",
		Body:       json.RawMessage(convPayload),
	})

	wantConvURN := "urn:li:messagingThread:2-conv123=="
	if len(batch.Conversations) != 1 {
		t.Fatalf("expected 1 conversation, got %d", len(batch.Conversations))
	}
	if batch.Conversations[0].ConversationURN != wantConvURN {
		t.Fatalf("expected canonical conversation URN %q, got %q", wantConvURN, batch.Conversations[0].ConversationURN)
	}
	if batch.Conversations[0].ParticipantNames != "Alberto Miorin, Ada Lovelace" {
		t.Fatalf("unexpected participant names: %q", batch.Conversations[0].ParticipantNames)
	}
	if batch.Conversations[0].LastMessageText != "Hey Alberto, loved your PocketContext Pulse post!" {
		t.Fatalf("unexpected preview: %q", batch.Conversations[0].LastMessageText)
	}
	if len(batch.Messages) != 2 {
		t.Fatalf("expected 2 nested messages, got %d", len(batch.Messages))
	}
	for _, m := range batch.Messages {
		if m.ConversationURN != wantConvURN {
			t.Fatalf("expected canonical conv urn %q on message, got %q", wantConvURN, m.ConversationURN)
		}
	}

	// Ingest Voyager payload + DOM fallback + CSV import for the SAME thread and
	// verify only 1 conversation exists, all messages are attached without duplicates,
	// and older messages never overwrite last_message_preview.
	app, _ := newTestApp(t)
	if _, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "messaging",
		VoyagerPayloads: []VoyagerPayload{{
			URL:  "https://www.linkedin.com/voyager/api/voyagerMessagingGraphQL/graphql?queryId=messengerConversations.abc",
			Body: json.RawMessage(convPayload),
		}},
	}, "extension"); err != nil {
		t.Fatalf("IngestBatch Voyager failed: %v", err)
	}

	// Simulate DOM fallback arriving for the same thread (different URN format, no event_urn/sent_at).
	if _, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "messaging",
		Conversations: []ConversationInput{{
			ConversationURN:  "urn:li:msg_conversation:2-conv123==",
			ParticipantNames: "Ada Lovelace",
		}},
		Messages: []MessageInput{{
			ConversationURN: "urn:li:msg_conversation:2-conv123==",
			SenderName:      "Ada Lovelace",
			Body:            "Hey Alberto, loved your PocketContext Pulse post!",
		}},
	}, "extension"); err != nil {
		t.Fatalf("IngestBatch DOM fallback failed: %v", err)
	}

	// Simulate standalone messengerMessagesBySyncToken response with a new message.
	msgPayload := `{
		"data": {
			"messengerMessagesBySyncToken": {
				"elements": [
					{
						"$type": "com.linkedin.messenger.Message",
						"entityUrn": "urn:li:msg_message:(urn:li:fsd_profile:ACoAAOWNER,2-msg1000==)",
						"deliveredAt": 1798372000000,
						"body": {"text": "Let's catch up next week."},
						"conversation": {
							"entityUrn": "urn:li:msg_conversation:(urn:li:fsd_profile:ACoAAOWNER,2-conv123==)"
						},
						"actor": {
							"hostIdentityUrn": "urn:li:fsd_profile:ACoAAADA",
							"participantType": {
								"member": {
									"firstName": {"text": "Ada"},
									"lastName": {"text": "Lovelace"},
									"profileUrl": "https://www.linkedin.com/in/ada-lovelace/"
								}
							}
						}
					}
				]
			}
		}
	}`
	if _, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "messaging",
		VoyagerPayloads: []VoyagerPayload{{
			URL:  "https://www.linkedin.com/voyager/api/voyagerMessagingGraphQL/graphql?queryId=messengerMessages.xyz",
			Body: json.RawMessage(msgPayload),
		}},
	}, "extension"); err != nil {
		t.Fatalf("IngestBatch standalone message failed: %v", err)
	}

	convs, err := app.FindAllRecords("conversations")
	if err != nil {
		t.Fatalf("list conversations: %v", err)
	}
	if len(convs) != 1 {
		t.Fatalf("expected exactly 1 unified conversation, got %d", len(convs))
	}
	if got := convs[0].GetString("participant_names"); got != "Alberto Miorin, Ada Lovelace" {
		t.Fatalf("unexpected merged participant_names: %q", got)
	}
	if got := convs[0].GetString("last_message_preview"); got != "Let's catch up next week." {
		t.Fatalf("expected newest preview, got %q", got)
	}
	msgs, err := app.FindRecordsByFilter("messages", "conversation_id = {:cid}", "sent_at", 50, 0, dbx.Params{"cid": convs[0].Id})
	if err != nil {
		t.Fatalf("list messages: %v", err)
	}
	if len(msgs) != 3 {
		t.Fatalf("expected 3 deduplicated messages attached to single conversation, got %d", len(msgs))
	}
}

func TestMigrateCanonicalizeConversationsMergesSplitThreads(t *testing.T) {
	app, _ := newTestApp(t)

	convCol, err := app.FindCollectionByNameOrId("conversations")
	if err != nil {
		t.Fatal(err)
	}
	msgCol, err := app.FindCollectionByNameOrId("messages")
	if err != nil {
		t.Fatal(err)
	}

	// Seed pre-migration split state:
	// 1) Tuple URN conversation with both participants and 0 messages.
	tupleKey := "urn:li:msg_conversation:(urn:li:fsd_profile:ACoAAOWNER,2-fabio==)"
	cTuple := core.NewRecord(convCol)
	cTuple.Id = RecordID("conversations", tupleKey)
	cTuple.Set("natural_key", tupleKey)
	cTuple.Set("conversation_urn", tupleKey)
	cTuple.Set("participant_names", "Alberto Miorin, Fabio Saccon")
	cTuple.Set("participant_profile_ids_json", `["p1","p2"]`)
	cTuple.Set("last_message_at", "2026-12-27T10:29:00Z")
	cTuple.Set("last_message_preview", "Ciao Fabio, ho creato un prodotto...")
	cTuple.Set("message_count", 0)
	cTuple.Set("first_seen_at", "2026-12-27T10:29:00Z")
	cTuple.Set("last_seen_at", "2026-12-27T10:29:00Z")
	if err := app.Save(cTuple); err != nil {
		t.Fatal(err)
	}

	// 2) Backend thread URN conversation with only sender name and the actual messages.
	threadKey := "urn:li:messagingThread:2-fabio=="
	cThread := core.NewRecord(convCol)
	cThread.Id = RecordID("conversations", threadKey)
	cThread.Set("natural_key", threadKey)
	cThread.Set("conversation_urn", threadKey)
	cThread.Set("participant_names", "Alberto Miorin")
	cThread.Set("participant_profile_ids_json", `["p1"]`)
	cThread.Set("last_message_at", "2026-12-27T10:29:00Z")
	cThread.Set("last_message_preview", "Ciao Campione! Older message")
	cThread.Set("message_count", 2)
	cThread.Set("first_seen_at", "2026-12-27T10:29:00Z")
	cThread.Set("last_seen_at", "2026-12-27T10:30:00Z")
	if err := app.Save(cThread); err != nil {
		t.Fatal(err)
	}

	// Attach messages to cThread (plus a DOM duplicate without event_urn).
	mNew := core.NewRecord(msgCol)
	mNew.Id = RecordID("messages", "urn:li:msg_message:2-new")
	mNew.Set("natural_key", "urn:li:msg_message:2-new")
	mNew.Set("event_urn", "urn:li:msg_message:2-new")
	mNew.Set("conversation_id", cThread.Id)
	mNew.Set("sender_name", "Alberto Miorin")
	mNew.Set("body", "Ciao Fabio, ho creato un prodotto...")
	mNew.Set("sent_at", "2026-12-27T10:29:00Z")
	if err := app.Save(mNew); err != nil {
		t.Fatal(err)
	}

	mOld := core.NewRecord(msgCol)
	mOld.Id = RecordID("messages", "urn:li:msg_message:2-old")
	mOld.Set("natural_key", "urn:li:msg_message:2-old")
	mOld.Set("event_urn", "urn:li:msg_message:2-old")
	mOld.Set("conversation_id", cThread.Id)
	mOld.Set("sender_name", "Alberto Miorin")
	mOld.Set("body", "Ciao Campione! Older message")
	mOld.Set("sent_at", "2026-12-20T08:00:00Z")
	if err := app.Save(mOld); err != nil {
		t.Fatal(err)
	}

	mDomDup := core.NewRecord(msgCol)
	mDomDup.Id = RecordID("messages", "msg:dom-dup")
	mDomDup.Set("natural_key", "msg:dom-dup")
	mDomDup.Set("conversation_id", cTuple.Id)
	mDomDup.Set("sender_name", "Alberto Miorin")
	mDomDup.Set("body", "Ciao Fabio, ho creato un prodotto...")
	if err := app.Save(mDomDup); err != nil {
		t.Fatal(err)
	}

	// Run canonicalization migration.
	if err := migrate1810900100CanonicalizeConversations(app); err != nil {
		t.Fatalf("migration failed: %v", err)
	}

	convs, err := app.FindAllRecords("conversations")
	if err != nil {
		t.Fatal(err)
	}
	if len(convs) != 1 {
		t.Fatalf("expected 1 merged conversation after migration, got %d", len(convs))
	}
	merged := convs[0]
	if merged.GetString("conversation_urn") != threadKey {
		t.Fatalf("expected canonical URN %q, got %q", threadKey, merged.GetString("conversation_urn"))
	}
	if merged.GetString("participant_names") != "Alberto Miorin, Fabio Saccon" {
		t.Fatalf("expected merged participant names, got %q", merged.GetString("participant_names"))
	}
	if merged.GetInt("message_count") != 2 {
		t.Fatalf("expected message_count=2 after DOM dup cleanup, got %d", merged.GetInt("message_count"))
	}
	if merged.GetString("last_message_preview") != "Ciao Fabio, ho creato un prodotto..." {
		t.Fatalf("expected newest message preview, got %q", merged.GetString("last_message_preview"))
	}
	msgs, err := app.FindRecordsByFilter("messages", "conversation_id = {:cid}", "sent_at", 20, 0, dbx.Params{"cid": merged.Id})
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 2 {
		t.Fatalf("expected 2 messages on merged conversation, got %d", len(msgs))
	}
}
