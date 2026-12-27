package pulseruntime

import (
	"encoding/json"
	"errors"
	"sort"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func init() {
	core.AppMigrations.Register(migrate1810900000PulseSchema, func(app core.App) error {
		return errors.New("Pulse schema rollback requires a deliberate backup restore.")
	}, "1810900000_pulse_schema.js")

	core.AppMigrations.Register(migrate1810900100CanonicalizeConversations, func(app core.App) error {
		return nil
	}, "1810900100_canonicalize_conversations.js")
}

func strPtr(s string) *string { return &s }

func ownerOnlyRules(c *core.Collection) {
	rule := "@request.auth.collectionName = 'users'"
	c.ListRule = strPtr(rule)
	c.ViewRule = strPtr(rule)
	c.CreateRule = strPtr(rule)
	c.UpdateRule = strPtr(rule)
	c.DeleteRule = nil
}

func lockedRules(c *core.Collection) {
	c.ListRule = nil
	c.ViewRule = nil
	c.CreateRule = nil
	c.UpdateRule = nil
	c.DeleteRule = nil
}

func addAutodates(c *core.Collection) {
	c.Fields.Add(
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
}

func addCreatedOnly(c *core.Collection) {
	c.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
}

func ensureBaseCollection(app core.App, name string, setup func(*core.Collection)) error {
	if _, err := app.FindCollectionByNameOrId(name); err == nil {
		return nil
	}
	c := core.NewBaseCollection(name)
	setup(c)
	return app.Save(c)
}

func migrate1810900000PulseSchema(app core.App) error {
	if err := ensureBaseCollection(app, "profiles", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "member_urn"},
			&core.TextField{Name: "public_id"},
			&core.TextField{Name: "profile_url"},
			&core.TextField{Name: "full_name"},
			&core.TextField{Name: "first_name"},
			&core.TextField{Name: "last_name"},
			&core.TextField{Name: "headline"},
			&core.TextField{Name: "location"},
			&core.TextField{Name: "current_company"},
			&core.TextField{Name: "current_title"},
			&core.TextField{Name: "about"},
			&core.TextField{Name: "industry"},
			&core.TextField{Name: "email"},
			&core.NumberField{Name: "follower_count", OnlyInt: true},
			&core.TextField{Name: "connection_degree"},
			&core.TextField{Name: "avatar_url"},
			&core.TextField{Name: "detail_level"},
			&core.TextField{Name: "notes"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_profiles_natural_key", true, "natural_key", "")
		c.AddIndex("idx_profiles_public_id", false, "public_id", "")
		c.AddIndex("idx_profiles_last_seen", false, "last_seen_at", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "profile_aliases", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "profile_id", Required: true},
			&core.TextField{Name: "alias_kind", Required: true},
			&core.TextField{Name: "alias_value", Required: true},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addCreatedOnly(c)
		c.AddIndex("idx_profile_aliases_unique", true, "alias_kind, alias_value", "")
		c.AddIndex("idx_profile_aliases_profile", false, "profile_id", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "organizations", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "org_urn"},
			&core.TextField{Name: "slug"},
			&core.TextField{Name: "name"},
			&core.TextField{Name: "industry"},
			&core.TextField{Name: "tagline"},
			&core.TextField{Name: "website"},
			&core.TextField{Name: "org_url"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_organizations_natural_key", true, "natural_key", "")
		c.AddIndex("idx_organizations_slug", false, "slug", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "connections", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "profile_id", Required: true},
			&core.TextField{Name: "connected_at"},
			&core.TextField{Name: "connected_precision"},
			&core.TextField{Name: "source"},
			&core.TextField{Name: "status"},
			&core.TextField{Name: "notes"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_connections_natural_key", true, "natural_key", "")
		c.AddIndex("idx_connections_profile", false, "profile_id", "")
		c.AddIndex("idx_connections_connected_at", false, "connected_at", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "posts", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "post_urn"},
			&core.TextField{Name: "author_profile_id"},
			&core.TextField{Name: "author_org_id"},
			&core.TextField{Name: "author_name"},
			&core.TextField{Name: "repost_of_urn"},
			&core.TextField{Name: "text"},
			&core.TextField{Name: "url"},
			&core.TextField{Name: "published_at"},
			&core.TextField{Name: "published_precision"},
			&core.NumberField{Name: "reactions_count", OnlyInt: true},
			&core.NumberField{Name: "comments_count", OnlyInt: true},
			&core.NumberField{Name: "reposts_count", OnlyInt: true},
			&core.BoolField{Name: "is_sponsored"},
			&core.TextField{Name: "source"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_posts_natural_key", true, "natural_key", "")
		c.AddIndex("idx_posts_author", false, "author_profile_id", "")
		c.AddIndex("idx_posts_published", false, "published_at", "")
		c.AddIndex("idx_posts_last_seen", false, "last_seen_at", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "comments", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "comment_urn"},
			&core.TextField{Name: "post_id"},
			&core.TextField{Name: "author_profile_id"},
			&core.TextField{Name: "author_name"},
			&core.TextField{Name: "parent_comment_id"},
			&core.TextField{Name: "text"},
			&core.TextField{Name: "published_at"},
			&core.TextField{Name: "published_precision"},
			&core.NumberField{Name: "reactions_count", OnlyInt: true},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_comments_natural_key", true, "natural_key", "")
		c.AddIndex("idx_comments_post", false, "post_id", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "conversations", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "conversation_urn"},
			&core.TextField{Name: "title"},
			&core.TextField{Name: "participant_names"},
			&core.TextField{Name: "participant_profile_ids_json"},
			&core.TextField{Name: "last_message_at"},
			&core.TextField{Name: "last_message_preview"},
			&core.NumberField{Name: "message_count", OnlyInt: true},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_conversations_natural_key", true, "natural_key", "")
		c.AddIndex("idx_conversations_last_msg", false, "last_message_at", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "messages", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "event_urn"},
			&core.TextField{Name: "conversation_id", Required: true},
			&core.TextField{Name: "sender_profile_id"},
			&core.TextField{Name: "sender_name"},
			&core.TextField{Name: "body"},
			&core.TextField{Name: "sent_at"},
			&core.TextField{Name: "sent_precision"},
			&core.BoolField{Name: "is_from_me"},
			&core.TextField{Name: "source"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_messages_natural_key", true, "natural_key", "")
		c.AddIndex("idx_messages_conversation", false, "conversation_id", "")
		c.AddIndex("idx_messages_sent_at", false, "sent_at", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "notifications", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "notification_urn"},
			&core.TextField{Name: "kind"},
			&core.TextField{Name: "actor_profile_id"},
			&core.TextField{Name: "actor_name"},
			&core.TextField{Name: "text"},
			&core.TextField{Name: "target_url"},
			&core.TextField{Name: "occurred_at"},
			&core.TextField{Name: "occurred_precision"},
			&core.BoolField{Name: "is_read"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_notifications_natural_key", true, "natural_key", "")
		c.AddIndex("idx_notifications_occurred", false, "occurred_at", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "ingest_runs", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "source", Required: true},
			&core.TextField{Name: "surface"},
			&core.NumberField{Name: "items_received", OnlyInt: true},
			&core.NumberField{Name: "items_upserted", OnlyInt: true},
			&core.NumberField{Name: "items_skipped", OnlyInt: true},
			&core.TextField{Name: "page_url"},
		)
		addCreatedOnly(c)
	}); err != nil {
		return err
	}

	// Internal security-sensitive tables: NEVER in server.json, locked REST rules,
	// scrubbed from portable backups.
	if err := ensureBaseCollection(app, "ingest_tokens", func(c *core.Collection) {
		lockedRules(c)
		c.Fields.Add(
			&core.TextField{Name: "label", Required: true},
			&core.TextField{Name: "token_prefix", Required: true},
			&core.TextField{Name: "token_hash", Required: true, Hidden: true},
			&core.TextField{Name: "last_used_at"},
			&core.TextField{Name: "revoked_at"},
		)
		addCreatedOnly(c)
		c.AddIndex("idx_ingest_tokens_hash", true, "token_hash", "")
	}); err != nil {
		return err
	}

	if err := ensureBaseCollection(app, "pulse_settings", func(c *core.Collection) {
		lockedRules(c)
		c.Fields.Add(
			&core.TextField{Name: "key", Required: true},
			&core.TextField{Name: "value_json"},
		)
		addAutodates(c)
		c.AddIndex("idx_pulse_settings_key", true, "key", "")
	}); err != nil {
		return err
	}

	return nil
}

// migrate1810900100CanonicalizeConversations merges existing conversations that
// were split across different LinkedIn URN formats (e.g.
// urn:li:msg_conversation:(urn:li:fsd_profile:...,2-...) vs
// urn:li:messagingThread:2-... vs urn:li:msg_conversation:2-... vs bare 2-...),
// re-points their messages, removes DOM-only duplicate messages, and recomputes
// message_count and latest preview.
func migrate1810900100CanonicalizeConversations(app core.App) error {
	convCol, err := app.FindCollectionByNameOrId("conversations")
	if err != nil {
		return nil
	}
	convs, err := app.FindAllRecords("conversations")
	if err != nil || len(convs) == 0 {
		return err
	}

	groups := map[string][]*core.Record{}
	for _, c := range convs {
		key := CanonicalConversationKey(c.GetString("conversation_urn"))
		if key == "" {
			key = CanonicalConversationKey(c.GetString("natural_key"))
		}
		if key == "" {
			continue
		}
		groups[key] = append(groups[key], c)
	}
	keys := make([]string, 0, len(groups))
	for k := range groups {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	return app.RunInTransaction(func(tx core.App) error {
		for _, canonKey := range keys {
			group := groups[canonKey]
			targetID := RecordID("conversations", canonKey)

			var targetRec *core.Record
			var title, participantNames, firstSeen, lastSeen, lastMsgAt, lastMsgPreview string
			var participantIDs []string
			seenPIDs := map[string]bool{}

			for _, rec := range group {
				if rec.Id == targetID {
					targetRec = rec
				}
				if title == "" {
					title = strings.TrimSpace(rec.GetString("title"))
				}
				participantNames = MergeParticipantNames(participantNames, rec.GetString("participant_names"))
				firstSeen = MinTimestamp(firstSeen, rec.GetString("first_seen_at"))
				lastSeen = MaxTimestamp(lastSeen, rec.GetString("last_seen_at"))

				var pids []string
				_ = json.Unmarshal([]byte(rec.GetString("participant_profile_ids_json")), &pids)
				for _, pid := range pids {
					if pid != "" && !seenPIDs[pid] {
						seenPIDs[pid] = true
						participantIDs = append(participantIDs, pid)
					}
				}

				recLastAt := strings.TrimSpace(rec.GetString("last_message_at"))
				recPrev := strings.TrimSpace(rec.GetString("last_message_preview"))
				if recLastAt > lastMsgAt || (recLastAt == lastMsgAt && lastMsgPreview == "" && recPrev != "") {
					if recLastAt != "" {
						lastMsgAt = recLastAt
					}
					if recPrev != "" {
						lastMsgPreview = recPrev
					}
				} else if lastMsgPreview == "" && recPrev != "" {
					lastMsgPreview = recPrev
				}
			}

			// Re-point messages from all non-target duplicate conversation IDs first.
			for _, rec := range group {
				if rec.Id == targetID {
					continue
				}
				if _, err := tx.DB().NewQuery(
					"UPDATE messages SET conversation_id = {:target} WHERE conversation_id = {:old}",
				).Bind(dbx.Params{"target": targetID, "old": rec.Id}).Execute(); err != nil {
					return err
				}
				if err := tx.Delete(rec); err != nil {
					return err
				}
			}

			if targetRec == nil {
				targetRec = core.NewRecord(convCol)
				targetRec.Id = targetID
				targetRec.Set("first_seen_at", firstSeen)
			}
			targetRec.Set("natural_key", canonKey)
			targetRec.Set("conversation_urn", canonKey)
			targetRec.Set("title", title)
			targetRec.Set("participant_names", participantNames)
			if participantIDs == nil {
				participantIDs = []string{}
			}
			if b, err := json.Marshal(participantIDs); err == nil {
				targetRec.Set("participant_profile_ids_json", string(b))
			}
			targetRec.Set("first_seen_at", firstSeen)
			targetRec.Set("last_seen_at", lastSeen)

			// Deduplicate any timestamp-less / URN-less DOM fallback messages that duplicate
			// an already-captured Voyager message in the same conversation, and recompute
			// message_count + latest preview from the true messages.
			msgs, err := tx.FindRecordsByFilter(
				"messages",
				"conversation_id = {:cid}",
				"-sent_at,-created",
				5000,
				0,
				dbx.Params{"cid": targetID},
			)
			if err != nil {
				return err
			}
			voyagerBodies := map[string]bool{}
			for _, m := range msgs {
				if strings.TrimSpace(m.GetString("event_urn")) != "" {
					voyagerBodies[strings.TrimSpace(m.GetString("body"))] = true
				}
			}
			keptCount := 0
			var newestMsg *core.Record
			for _, m := range msgs {
				body := strings.TrimSpace(m.GetString("body"))
				if strings.TrimSpace(m.GetString("event_urn")) == "" && voyagerBodies[body] {
					if err := tx.Delete(m); err != nil {
						return err
					}
					continue
				}
				keptCount++
				if newestMsg == nil {
					newestMsg = m
				} else if m.GetString("sent_at") > newestMsg.GetString("sent_at") {
					newestMsg = m
				}
			}
			if newestMsg != nil {
				if sa := strings.TrimSpace(newestMsg.GetString("sent_at")); sa != "" {
					if sa >= lastMsgAt || lastMsgPreview == "" {
						lastMsgAt = MaxTimestamp(lastMsgAt, sa)
						if b := strings.TrimSpace(newestMsg.GetString("body")); b != "" {
							lastMsgPreview = truncateStr(b, 240)
						}
					}
				} else if lastMsgPreview == "" {
					if b := strings.TrimSpace(newestMsg.GetString("body")); b != "" {
						lastMsgPreview = truncateStr(b, 240)
					}
				}
			}

			targetRec.Set("message_count", keptCount)
			targetRec.Set("last_message_at", lastMsgAt)
			targetRec.Set("last_message_preview", lastMsgPreview)
			if err := tx.Save(targetRec); err != nil {
				return err
			}
		}
		return nil
	})
}
