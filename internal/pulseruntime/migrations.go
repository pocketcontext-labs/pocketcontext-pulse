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

	core.AppMigrations.Register(migrate1810900200TrackedPosts, func(app core.App) error {
		return nil
	}, "1810900200_tracked_posts.js")

	core.AppMigrations.Register(migrate1810900300PostAnalytics, func(app core.App) error {
		return nil
	}, "1810900300_post_analytics.js")

	core.AppMigrations.Register(migrate1810900400ProfileAvatarData, func(app core.App) error {
		return nil
	}, "1810900400_profile_avatar_data.js")

	core.AppMigrations.Register(migrate1810900500RepairProfileURLs, func(app core.App) error {
		return nil
	}, "1810900500_repair_profile_urls.js")

	core.AppMigrations.Register(migrate1810900600ProfilesSearchAndIndexes, func(app core.App) error {
		return nil
	}, "1810900600_profiles_search_and_indexes.js")

	core.AppMigrations.Register(migrate1810900700Follows, func(app core.App) error {
		return nil
	}, "1810900700_follows.js")

	core.AppMigrations.Register(migrate1810900800PulseTextLimits, func(app core.App) error {
		return nil
	}, "1810900800_pulse_text_limits.js")

	core.AppMigrations.Register(migrate1810900900RepairPostAuthorsAndText, func(app core.App) error {
		return nil
	}, "1810900900_repair_post_authors_and_text.js")

	core.AppMigrations.Register(migrate1810901000DedupeProfiles, func(app core.App) error {
		return nil
	}, "1810901000_dedupe_profiles.js")

	core.AppMigrations.Register(migrate1810901100ExperiencesAndCompanies, func(app core.App) error {
		return nil
	}, "1810901100_experiences_and_companies.js")

	core.AppMigrations.Register(migrate1810901300ConversationNotes, func(app core.App) error {
		return nil
	}, "1810901300_conversation_notes.js")

	core.AppMigrations.Register(migrate1810901400ProfileExperiencesSynced, func(app core.App) error {
		return nil
	}, "1810901400_profile_experiences_synced.js")

	core.AppMigrations.Register(migrate1810901500DropAudienceTags, func(app core.App) error {
		return nil
	}, "1810901500_drop_audience_tags.js")

	core.AppMigrations.Register(migrate1810901600CleanFooterAbout, func(app core.App) error {
		return nil
	}, "1810901600_clean_footer_about.js")

	core.AppMigrations.Register(migrate1810901700CleanConversationTitles, func(app core.App) error {
		return nil
	}, "1810901700_clean_conversation_titles.js")

	core.AppMigrations.Register(migrate1810901800DropNotificationIsRead, func(app core.App) error {
		return nil
	}, "1810901800_drop_notification_is_read.js")

	core.AppMigrations.Register(migrate1810901900CleanMutualHighlightExperiences, func(app core.App) error {
		return nil
	}, "1810901900_clean_mutual_highlight_experiences.js")

	core.AppMigrations.Register(migrate1810902000CatchupEvents, func(app core.App) error {
		return nil
	}, "1810902000_catchup_events.js")

	core.AppMigrations.Register(migrate1810902100MirrorTextLimits, func(app core.App) error {
		return nil
	}, "1810902100_mirror_text_limits.js")

	core.AppMigrations.Register(migrate1810901200HealCommentThreads, func(app core.App) error {
		return nil
	}, "1810901200_heal_comment_threads.js")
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

func migrate1810900200TrackedPosts(app core.App) error {
	if err := ensureBaseCollection(app, "tracked_posts", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "post_id", Required: true},
			&core.TextField{Name: "post_urn"},
			&core.TextField{Name: "url", Required: true},
			&core.TextField{Name: "title"},
			&core.TextField{Name: "notes"},
			&core.BoolField{Name: "is_sponsored"},
			&core.BoolField{Name: "priority_enrich"},
			&core.TextField{Name: "status"},
		)
		addAutodates(c)
		c.AddIndex("idx_tracked_posts_natural_key", true, "natural_key", "")
		c.AddIndex("idx_tracked_posts_post_id", false, "post_id", "")
	}); err != nil {
		return err
	}

	return nil
}

func migrate1810900300PostAnalytics(app core.App) error {
	c, err := app.FindCollectionByNameOrId("posts")
	if err != nil || c == nil {
		return err
	}
	changed := false
	if c.Fields.GetByName("impressions_count") == nil {
		c.Fields.Add(&core.NumberField{Name: "impressions_count", OnlyInt: true})
		changed = true
	}
	if c.Fields.GetByName("is_mine") == nil {
		c.Fields.Add(&core.BoolField{Name: "is_mine"})
		changed = true
	}
	if c.Fields.GetByName("analytics_updated_at") == nil {
		c.Fields.Add(&core.TextField{Name: "analytics_updated_at"})
		changed = true
	}
	if !changed {
		return nil
	}
	return app.Save(c)
}

func migrate1810900400ProfileAvatarData(app core.App) error {
	c, err := app.FindCollectionByNameOrId("profiles")
	if err != nil || c == nil {
		return err
	}
	if c.Fields.GetByName("avatar_data") != nil {
		return nil
	}
	c.Fields.Add(&core.TextField{Name: "avatar_data"})
	return app.Save(c)
}

// migrate1810900500RepairProfileURLs fixes profiles whose public_id / profile_url
// were saved as lowercased LinkedIn opaque IDs (acoaa..., which always 404 on
// LinkedIn) by recovering exact case from member_urn or promoting a vanity slug
// alias from profile_aliases, and clearing unrecoverable 404 URLs.
func migrate1810900500RepairProfileURLs(app core.App) error {
	profiles, err := app.FindAllRecords("profiles")
	if err != nil || len(profiles) == 0 {
		return err
	}

	// Build profile_id -> best non-corrupted slug from profile_aliases.
	var aliases []struct {
		ProfileID  string `db:"profile_id"`
		AliasKind  string `db:"alias_kind"`
		AliasValue string `db:"alias_value"`
	}
	_ = app.DB().NewQuery(`SELECT profile_id, alias_kind, alias_value FROM profile_aliases`).All(&aliases)

	bestAliasSlug := map[string]string{}
	bestAliasURN := map[string]string{}
	for _, a := range aliases {
		switch a.AliasKind {
		case "public_id":
			if ShouldUpgradeProfileSlug(bestAliasSlug[a.ProfileID], a.AliasValue) {
				bestAliasSlug[a.ProfileID] = a.AliasValue
			}
		case "url":
			if s, _ := ExtractProfilePublicID(a.AliasValue, ""); ShouldUpgradeProfileSlug(bestAliasSlug[a.ProfileID], s) {
				bestAliasSlug[a.ProfileID] = s
			}
		case "urn":
			if exact := ExtractMemberIDFromURN(a.AliasValue); exact != "" && bestAliasURN[a.ProfileID] == "" {
				bestAliasURN[a.ProfileID] = a.AliasValue
			}
		}
	}

	return app.RunInTransaction(func(tx core.App) error {
		for _, p := range profiles {
			origPub := strings.TrimSpace(p.GetString("public_id"))
			origURL := strings.TrimSpace(p.GetString("profile_url"))
			memberURN := strings.TrimSpace(p.GetString("member_urn"))
			if memberURN == "" {
				memberURN = bestAliasURN[p.Id]
			}

			repairedPub, repairedURL := RepairProfileSlugAndURL(origPub, origURL, memberURN)
			if aliasSlug := bestAliasSlug[p.Id]; ShouldUpgradeProfileSlug(repairedPub, aliasSlug) {
				repairedPub, repairedURL = ExtractProfilePublicID("", aliasSlug)
			}

			if repairedPub != origPub || repairedURL != origURL || (memberURN != "" && p.GetString("member_urn") == "") {
				if memberURN != "" && p.GetString("member_urn") == "" {
					p.Set("member_urn", memberURN)
				}
				p.Set("public_id", repairedPub)
				p.Set("profile_url", repairedURL)
				if err := tx.Save(p); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// migrate1810900600ProfilesSearchAndIndexes adds materialized engagement/message/connection
// rollup columns to profiles, B-tree indexes across profiles and child foreign keys,
// and an FTS5 prefix search table (profiles_fts) maintained via SQLite triggers so
// search, typeahead, filtering, and sorting stay sub-millisecond across thousands of profiles.
func migrate1810900600ProfilesSearchAndIndexes(app core.App) error {
	// 1. Add rollup columns to profiles collection.
	if pCol, err := app.FindCollectionByNameOrId("profiles"); err == nil && pCol != nil {
		changed := false
		ensureNum := func(name string) {
			if pCol.Fields.GetByName(name) == nil {
				pCol.Fields.Add(&core.NumberField{Name: name, OnlyInt: true})
				changed = true
			}
		}
		ensureText := func(name string) {
			if pCol.Fields.GetByName(name) == nil {
				pCol.Fields.Add(&core.TextField{Name: name})
				changed = true
			}
		}
		ensureBool := func(name string) {
			if pCol.Fields.GetByName(name) == nil {
				pCol.Fields.Add(&core.BoolField{Name: name})
				changed = true
			}
		}

		ensureNum("detail_rank")
		ensureBool("is_connected")
		ensureText("connected_at")
		ensureNum("messages_count")
		ensureText("last_message_at")
		ensureNum("posts_count")
		ensureText("last_post_at")
		ensureNum("comments_count")
		ensureText("last_comment_at")
		ensureNum("notifications_count")
		ensureText("last_notification_at")
		ensureNum("engagements_count")
		ensureText("last_engagement_at")

		if changed {
			if err := app.Save(pCol); err != nil {
				return err
			}
		}
	}

	// 2. Create covering & foreign-key B-tree indexes.
	indexDDLs := []string{
		// Child foreign-key indexes (eliminates full table scans on rollup refresh & profile.get)
		`CREATE INDEX IF NOT EXISTS idx_messages_sender_sent ON messages (sender_profile_id, sent_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_comments_author_pub ON comments (author_profile_id, published_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_notifications_actor_occ ON notifications (actor_profile_id, occurred_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_posts_author_pub ON posts (author_profile_id, published_at DESC)`,
		// Profiles sort & filter indexes
		`CREATE INDEX IF NOT EXISTS idx_profiles_detail_level ON profiles (detail_level)`,
		`CREATE INDEX IF NOT EXISTS idx_profiles_last_engagement ON profiles (last_engagement_at DESC, engagements_count DESC, last_seen_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_profiles_last_message ON profiles (last_message_at DESC, messages_count DESC, last_seen_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_profiles_first_seen ON profiles (first_seen_at DESC, last_seen_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_profiles_connected_at ON profiles (connected_at DESC, is_connected DESC, last_seen_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_profiles_followers ON profiles (follower_count DESC, last_seen_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_profiles_detail_rank ON profiles (detail_rank DESC, follower_count DESC, last_seen_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_profiles_full_name_nocase ON profiles (full_name COLLATE NOCASE)`,
		`CREATE INDEX IF NOT EXISTS idx_profiles_flags ON profiles (detail_rank, is_connected, messages_count, engagements_count)`,
	}
	for _, ddl := range indexDDLs {
		if _, err := app.DB().NewQuery(ddl).Execute(); err != nil {
			return err
		}
	}

	// 3. Backfill rollup columns & detail_rank for all existing profiles in one transaction.
	if err := backfillAllProfileRollups(app); err != nil {
		return err
	}

	// 4. Create FTS5 prefix search table + triggers for automatic real-time sync.
	ftsDDLs := []string{
		`CREATE VIRTUAL TABLE IF NOT EXISTS profiles_fts USING fts5(
			profile_id UNINDEXED,
			full_name,
			headline,
			current_company,
			current_title,
			location,
			public_id,
			industry,
			notes,
			tokenize = 'unicode61 remove_diacritics 2',
			prefix = '2 3'
		)`,
		`DROP TRIGGER IF EXISTS trg_profiles_fts_ai`,
		`DROP TRIGGER IF EXISTS trg_profiles_fts_ad`,
		`DROP TRIGGER IF EXISTS trg_profiles_fts_au`,
		`CREATE TRIGGER trg_profiles_fts_ai AFTER INSERT ON profiles BEGIN
			INSERT INTO profiles_fts(rowid, profile_id, full_name, headline, current_company, current_title, location, public_id, industry, notes)
			VALUES (
				NEW.rowid,
				NEW.id,
				COALESCE(NEW.full_name, ''),
				COALESCE(NEW.headline, ''),
				COALESCE(NEW.current_company, ''),
				COALESCE(NEW.current_title, ''),
				COALESCE(NEW.location, ''),
				COALESCE(NEW.public_id, ''),
				COALESCE(NEW.industry, ''),
				COALESCE(NEW.notes, '')
			);
		END`,
		`CREATE TRIGGER trg_profiles_fts_ad AFTER DELETE ON profiles BEGIN
			DELETE FROM profiles_fts WHERE rowid = OLD.rowid;
		END`,
		`CREATE TRIGGER trg_profiles_fts_au AFTER UPDATE OF full_name, headline, current_company, current_title, location, public_id, industry, notes ON profiles BEGIN
			DELETE FROM profiles_fts WHERE rowid = OLD.rowid;
			INSERT INTO profiles_fts(rowid, profile_id, full_name, headline, current_company, current_title, location, public_id, industry, notes)
			VALUES (
				NEW.rowid,
				NEW.id,
				COALESCE(NEW.full_name, ''),
				COALESCE(NEW.headline, ''),
				COALESCE(NEW.current_company, ''),
				COALESCE(NEW.current_title, ''),
				COALESCE(NEW.location, ''),
				COALESCE(NEW.public_id, ''),
				COALESCE(NEW.industry, ''),
				COALESCE(NEW.notes, '')
			);
		END`,
		`DELETE FROM profiles_fts`,
		`INSERT INTO profiles_fts(rowid, profile_id, full_name, headline, current_company, current_title, location, public_id, industry, notes)
		 SELECT
			rowid,
			id,
			COALESCE(full_name, ''),
			COALESCE(headline, ''),
			COALESCE(current_company, ''),
			COALESCE(current_title, ''),
			COALESCE(location, ''),
			COALESCE(public_id, ''),
			COALESCE(industry, ''),
			COALESCE(notes, '')
		 FROM profiles`,
	}
	for _, ddl := range ftsDDLs {
		if _, err := app.DB().NewQuery(ddl).Execute(); err != nil {
			return err
		}
	}

	return nil
}

// migrate1810900700Follows creates the indexed follows collection (storing
// LinkedIn Followers and Following relationships) and adds materialized
// is_follower / is_following / followed_at columns on profiles.
func migrate1810900700Follows(app core.App) error {
	if err := ensureBaseCollection(app, "follows", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "profile_id", Required: true},
			&core.TextField{Name: "direction", Required: true}, // follower | following
			&core.BoolField{Name: "is_mutual"},
			&core.TextField{Name: "source"},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_follows_natural_key", true, "natural_key", "")
		c.AddIndex("idx_follows_profile_dir", false, "profile_id, direction", "")
		c.AddIndex("idx_follows_dir_seen", false, "direction, last_seen_at", "")
	}); err != nil {
		return err
	}

	if pCol, err := app.FindCollectionByNameOrId("profiles"); err == nil && pCol != nil {
		changed := false
		if pCol.Fields.GetByName("is_follower") == nil {
			pCol.Fields.Add(&core.BoolField{Name: "is_follower"})
			changed = true
		}
		if pCol.Fields.GetByName("is_following") == nil {
			pCol.Fields.Add(&core.BoolField{Name: "is_following"})
			changed = true
		}
		if pCol.Fields.GetByName("followed_at") == nil {
			pCol.Fields.Add(&core.TextField{Name: "followed_at"})
			changed = true
		}
		if changed {
			if err := app.Save(pCol); err != nil {
				return err
			}
		}
	}

	for _, ddl := range []string{
		`CREATE INDEX IF NOT EXISTS idx_follows_dir_last_seen_desc ON follows (direction, last_seen_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_follows_dir_mutual ON follows (direction, is_mutual, last_seen_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_profiles_follows ON profiles (is_follower, is_following, last_seen_at DESC)`,
	} {
		if _, err := app.DB().NewQuery(ddl).Execute(); err != nil {
			return err
		}
	}
	return nil
}

// migrate1810900800PulseTextLimits raises PocketBase TextField Max limits above
// the 5000-character default on fields that store base64 avatar_data URIs (up to
// 48 KiB encoded) or long LinkedIn posts, messages, comments, bios, and notes.
func migrate1810900800PulseTextLimits(app core.App) error {
	limitsByCollection := map[string]map[string]int{
		"profiles": {
			"avatar_data": 65536,
			"avatar_url":  8192,
			"about":       32768,
			"notes":       32768,
		},
		"organizations": {
			"tagline": 16384,
		},
		"connections": {
			"notes": 16384,
		},
		"posts": {
			"text": 65536,
			"url":  8192,
		},
		"comments": {
			"text": 32768,
		},
		"conversations": {
			"participant_names":            16384,
			"participant_profile_ids_json": 65536,
		},
		"messages": {
			"body": 65536,
		},
		"notifications": {
			"text":       16384,
			"target_url": 8192,
		},
		"tracked_posts": {
			"url":   8192,
			"notes": 16384,
		},
		"pulse_settings": {
			"value_json": 65536,
		},
	}
	for colName, fieldLimits := range limitsByCollection {
		col, err := app.FindCollectionByNameOrId(colName)
		if err != nil || col == nil {
			continue
		}
		changed := false
		for fieldName, wantMax := range fieldLimits {
			if tf, ok := col.Fields.GetByName(fieldName).(*core.TextField); ok && tf != nil {
				if tf.Max < wantMax {
					tf.Max = wantMax
					changed = true
				}
			}
		}
		if changed {
			if err := app.Save(col); err != nil {
				return err
			}
		}
	}
	return nil
}

// migrate1810900900RepairPostAuthorsAndText heals existing posts whose
// author_profile_id was linked to a commenter (causing wrong avatar/headline)
// or whose text contained a leading author headline or leaked trailing comments.
func migrate1810900900RepairPostAuthorsAndText(app core.App) error {
	posts, err := app.FindAllRecords("posts")
	if err != nil || len(posts) == 0 {
		return err
	}
	touchedProfiles := map[string]bool{}
	return app.RunInTransaction(func(tx core.App) error {
		for _, p := range posts {
			changed := false
			oldPID := strings.TrimSpace(p.GetString("author_profile_id"))
			postName := strings.TrimSpace(p.GetString("author_name"))

			// Heal legacy sidebar-polluted third-party posts that got stamped with
			// author_name="Premium" and the logged-in user's sidebar impressions/is_mine.
			if strings.EqualFold(postName, "premium") {
				p.Set("is_mine", false)
				p.Set("impressions_count", 0)
				p.Set("author_profile_id", "")
				p.Set("author_name", "")
				if oldPID != "" {
					touchedProfiles[oldPID] = true
				}
				// Recover real author name from line 0 if present (e.g. "Oz Nimrode\nCo-Founder at ...").
				rawLines := strings.Split(strings.TrimSpace(p.GetString("text")), "\n")
				if len(rawLines) >= 2 {
					first := strings.TrimSpace(rawLines[0])
					if len(first) >= 3 && len(first) <= 60 && !strings.ContainsAny(first, ".!?|@:") && len(strings.Fields(first)) <= 4 {
						p.Set("author_name", first)
					}
				}
				changed = true
			} else {
				trueAuthor := resolveTruePostAuthorProfile(tx, p)
				var knownHeadline string
				if trueAuthor != nil {
					knownHeadline = strings.TrimSpace(trueAuthor.GetString("headline"))
					if trueAuthor.Id != oldPID {
						p.Set("author_profile_id", trueAuthor.Id)
						if oldPID != "" {
							touchedProfiles[oldPID] = true
						}
						touchedProfiles[trueAuthor.Id] = true
						changed = true
					}
				} else if oldPID != "" {
					// Clear provably mismatched commenter profile ID if true author isn't in profiles yet.
					if oldProf, err := tx.FindRecordById("profiles", oldPID); err == nil && oldProf != nil {
						oldName := strings.TrimSpace(oldProf.GetString("full_name"))
						if oldName != "" && postName != "" && !strings.EqualFold(oldName, postName) {
							p.Set("author_profile_id", "")
							touchedProfiles[oldPID] = true
							changed = true
						}
					}
				}

				origText := p.GetString("text")
				cleanBody, _ := SplitAuthorHeadlineFromPostText(origText, knownHeadline)
				if cleanBody != origText && cleanBody != "" {
					p.Set("text", cleanBody)
					changed = true
				}
			}

			if changed {
				if err := tx.Save(p); err != nil {
					return err
				}
			}
		}

		// Backfill `connections` for every existing 1st-degree profile that was
		// visited directly (e.g. /in/rodrigue-schäfer-...) without appearing on
		// the top-20 Connections page.
		var firstDegree []struct {
			ID         string `db:"id"`
			LastSeenAt string `db:"last_seen_at"`
		}
		if err := tx.DB().NewQuery(`
			SELECT p.id, COALESCE(p.last_seen_at, '') AS last_seen_at
			FROM profiles p
			WHERE lower(TRIM(COALESCE(p.connection_degree, ''))) = '1st'
			  AND NOT EXISTS (SELECT 1 FROM connections c WHERE c.profile_id = p.id)
		`).All(&firstDegree); err == nil {
			now := NowUTC()
			for _, fp := range firstDegree {
				obs := fp.LastSeenAt
				if obs == "" {
					obs = now
				}
				if created, err := ensureConnectionForProfile(tx, fp.ID, "extension", obs); err == nil && created {
					touchedProfiles[fp.ID] = true
				}
			}
		}

		// Also heal tracked_posts.title when it captured a leaked bio/headline line.
		if tracked, err := tx.FindAllRecords("tracked_posts"); err == nil {
			for _, tp := range tracked {
				t := strings.TrimSpace(tp.GetString("title"))
				if t == "" || strings.Count(t, " | ") < 2 {
					continue
				}
				if pRec, err := tx.FindRecordById("posts", tp.GetString("post_id")); err == nil && pRec != nil {
					cleanBody := CleanPostText(pRec.GetString("text"))
					if firstLine := strings.TrimSpace(strings.SplitN(cleanBody, "\n", 2)[0]); firstLine != "" && firstLine != t {
						tp.Set("title", truncateStr(firstLine, 84))
						_ = tx.Save(tp)
					}
				}
			}
		}

		if len(touchedProfiles) > 0 {
			pids := make([]string, 0, len(touchedProfiles))
			for pid := range touchedProfiles {
				pids = append(pids, pid)
			}
			_ = refreshProfileRollups(tx, pids)
		}
		return nil
	})
}

// migrate1810901000DedupeProfiles merges duplicate profile records for the exact
// same person (e.g. a Voyager messaging profile with opaque member_urn + a DOM
// profile captured via /in/<vanity-slug>/ with the same full_name & headline),
// re-pointing all connections, follows, messages, posts, comments, notifications,
// audience tags, and profile aliases cleanly to the single winning profile.
func migrate1810901000DedupeProfiles(app core.App) error {
	profiles, err := app.FindAllRecords("profiles")
	if err != nil || len(profiles) < 2 {
		return err
	}

	byName := map[string][]*core.Record{}
	for _, p := range profiles {
		name := strings.TrimSpace(p.GetString("full_name"))
		if len(strings.Fields(name)) < 2 {
			continue
		}
		key := strings.ToLower(name)
		byName[key] = append(byName[key], p)
	}

	canMergePair := func(a, b *core.Record) bool {
		aURN := CanonicalURN(a.GetString("member_urn"))
		bURN := CanonicalURN(b.GetString("member_urn"))
		if aURN != "" && bURN != "" && aURN != bURN {
			return false
		}
		aPub := strings.TrimSpace(a.GetString("public_id"))
		bPub := strings.TrimSpace(b.GetString("public_id"))
		sameHL, conflictHL := headlinesCompatibleForMerge(a.GetString("headline"), b.GetString("headline"))
		if isVanityProfileSlug(aPub) && isVanityProfileSlug(bPub) && !strings.EqualFold(aPub, bPub) {
			return sameHL
		}
		if sameHL {
			return true
		}
		if conflictHL {
			return false
		}
		// One lacks vanity slug (opaque ACoAA... or empty) and the other has vanity slug, or same decoded slug.
		if aPub != "" && bPub != "" && strings.EqualFold(aPub, bPub) {
			return true
		}
		return isVanityProfileSlug(aPub) != isVanityProfileSlug(bPub)
	}

	profileScore := func(p *core.Record) int {
		s := 0
		if p.GetInt("messages_count") > 0 {
			s += 10000 + p.GetInt("messages_count")*10
		}
		if p.GetInt("engagements_count") > 0 {
			s += 2000 + p.GetInt("engagements_count")*5
		}
		if CanonicalURN(p.GetString("member_urn")) != "" {
			s += 1000
		}
		s += DetailRank(p.GetString("detail_level")) * 200
		if isVanityProfileSlug(p.GetString("public_id")) {
			s += 150
		}
		if strings.TrimSpace(p.GetString("avatar_data")) != "" {
			s += 100
		}
		if p.GetInt("follower_count") > 0 {
			s += 50
		}
		return s
	}

	keys := make([]string, 0, len(byName))
	for k, grp := range byName {
		if len(grp) > 1 {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 {
		return nil
	}
	sort.Strings(keys)

	return app.RunInTransaction(func(tx core.App) error {
		touchedWinners := map[string]bool{}
		for _, k := range keys {
			grp := byName[k]
			sort.Slice(grp, func(i, j int) bool {
				si, sj := profileScore(grp[i]), profileScore(grp[j])
				if si != sj {
					return si > sj
				}
				return grp[i].Id < grp[j].Id
			})

			deleted := map[string]bool{}
			for i := 0; i < len(grp); i++ {
				winner := grp[i]
				if deleted[winner.Id] {
					continue
				}
				for j := i + 1; j < len(grp); j++ {
					dup := grp[j]
					if deleted[dup.Id] || !canMergePair(winner, dup) {
						continue
					}
					if err := mergeDuplicateProfileTx(tx, winner, dup); err != nil {
						return err
					}
					deleted[dup.Id] = true
					touchedWinners[winner.Id] = true
				}
			}
		}

		if len(touchedWinners) > 0 {
			pids := make([]string, 0, len(touchedWinners))
			for pid := range touchedWinners {
				pids = append(pids, pid)
			}
			if err := refreshProfileRollups(tx, pids); err != nil {
				return err
			}
		}
		return nil
	})
}

func mergeDuplicateProfileTx(tx core.App, winner, dup *core.Record) error {
	// 1. Merge identity & profile fields onto winner with never-regress semantics.
	if CanonicalURN(winner.GetString("member_urn")) == "" {
		setIfEmpty(winner, "member_urn", CanonicalURN(dup.GetString("member_urn")))
	}
	winPub := strings.TrimSpace(winner.GetString("public_id"))
	dupPub := strings.TrimSpace(dup.GetString("public_id"))
	if ShouldUpgradeProfileSlug(winPub, dupPub) {
		pSlug, pURL := RepairProfileSlugAndURL(dupPub, dup.GetString("profile_url"), winner.GetString("member_urn"))
		if pSlug != "" {
			winner.Set("public_id", pSlug)
			winner.Set("profile_url", pURL)
		}
	}
	for _, field := range []string{
		"full_name", "first_name", "last_name", "headline", "location",
		"current_company", "current_title", "about", "industry", "email",
		"connection_degree", "avatar_url", "avatar_data", "notes",
	} {
		wVal := strings.TrimSpace(winner.GetString(field))
		dVal := strings.TrimSpace(dup.GetString(field))
		if dVal != "" && (wVal == "" || (field != "avatar_data" && field != "avatar_url" && len(dVal) > len(wVal))) {
			winner.Set(field, dVal)
		}
	}
	if dup.GetInt("follower_count") > winner.GetInt("follower_count") {
		winner.Set("follower_count", dup.GetInt("follower_count"))
	}
	if DetailRank(dup.GetString("detail_level")) > DetailRank(winner.GetString("detail_level")) {
		winner.Set("detail_level", dup.GetString("detail_level"))
		winner.Set("detail_rank", DetailRank(dup.GetString("detail_level")))
	}
	winner.Set("first_seen_at", MinTimestamp(winner.GetString("first_seen_at"), dup.GetString("first_seen_at")))
	winner.Set("last_seen_at", MaxTimestamp(winner.GetString("last_seen_at"), dup.GetString("last_seen_at")))
	if err := tx.Save(winner); err != nil {
		return err
	}

	// 2. Merge & deduplicate connections pointing to dup.
	dupConns, _ := tx.FindRecordsByFilter("connections", "profile_id = {:did}", "", 20, 0, dbx.Params{"did": dup.Id})
	winConn, _ := tx.FindFirstRecordByFilter("connections", "profile_id = {:wid}", dbx.Params{"wid": winner.Id})
	for _, dc := range dupConns {
		if winConn != nil {
			// Preserve earliest/exact connected_at & notes on winning connection before deleting duplicate.
			if ca := strings.TrimSpace(dc.GetString("connected_at")); ca != "" &&
				(winConn.GetString("connected_at") == "" || dc.GetString("connected_precision") == "exact") {
				winConn.Set("connected_at", ca)
				setIfNonEmpty(winConn, "connected_precision", dc.GetString("connected_precision"))
			}
			setIfEmpty(winConn, "notes", dc.GetString("notes"))
			winConn.Set("first_seen_at", MinTimestamp(winConn.GetString("first_seen_at"), dc.GetString("first_seen_at")))
			winConn.Set("last_seen_at", MaxTimestamp(winConn.GetString("last_seen_at"), dc.GetString("last_seen_at")))
			_ = tx.Save(winConn)
			if err := tx.Delete(dc); err != nil {
				return err
			}
		} else {
			dc.Set("profile_id", winner.Id)
			dc.Set("natural_key", "conn:"+winner.Id)
			if err := tx.Save(dc); err != nil {
				return err
			}
			winConn = dc
		}
	}

	// 3. Merge & deduplicate follows pointing to dup.
	dupFollows, _ := tx.FindRecordsByFilter("follows", "profile_id = {:did}", "", 20, 0, dbx.Params{"did": dup.Id})
	for _, df := range dupFollows {
		dir := df.GetString("direction")
		winFl, _ := tx.FindFirstRecordByFilter("follows", "profile_id = {:wid} && direction = {:dir}", dbx.Params{"wid": winner.Id, "dir": dir})
		if winFl != nil {
			if df.GetBool("is_mutual") && !winFl.GetBool("is_mutual") {
				winFl.Set("is_mutual", true)
				_ = tx.Save(winFl)
			}
			if err := tx.Delete(df); err != nil {
				return err
			}
		} else {
			df.Set("profile_id", winner.Id)
			df.Set("natural_key", dir+":"+winner.Id)
			if err := tx.Save(df); err != nil {
				return err
			}
		}
	}

	// 4. Re-point simple foreign keys across messages, posts, comments, notifications, profile_aliases.
	for _, q := range []string{
		`UPDATE messages SET sender_profile_id = {:wid} WHERE sender_profile_id = {:did}`,
		`UPDATE posts SET author_profile_id = {:wid} WHERE author_profile_id = {:did}`,
		`UPDATE comments SET author_profile_id = {:wid} WHERE author_profile_id = {:did}`,
		`UPDATE notifications SET actor_profile_id = {:wid} WHERE actor_profile_id = {:did}`,
		`UPDATE profile_aliases SET profile_id = {:wid} WHERE profile_id = {:did}`,
	} {
		if _, err := tx.DB().NewQuery(q).Bind(dbx.Params{"wid": winner.Id, "did": dup.Id}).Execute(); err != nil {
			return err
		}
	}

	// 5b. Re-point participant_profile_ids_json inside conversations mentioning dup.Id.
	if convs, err := tx.FindRecordsByFilter("conversations", "participant_profile_ids_json ~ {:did}", "", 50, 0, dbx.Params{"did": dup.Id}); err == nil {
		for _, cv := range convs {
			raw := strings.TrimSpace(cv.GetString("participant_profile_ids_json"))
			var ids []string
			if raw != "" && json.Unmarshal([]byte(raw), &ids) == nil {
				seen := map[string]bool{}
				out := make([]string, 0, len(ids))
				changed := false
				for _, pid := range ids {
					if pid == dup.Id {
						pid = winner.Id
						changed = true
					}
					if pid != "" && !seen[pid] {
						seen[pid] = true
						out = append(out, pid)
					}
				}
				if changed {
					if b, err := json.Marshal(out); err == nil {
						cv.Set("participant_profile_ids_json", string(b))
						_ = tx.Save(cv)
					}
				}
			}
		}
	}

	// 6. Delete the duplicate profile record (triggers clean profiles_fts).
	return tx.Delete(dup)
}

// migrate1810901100ExperiencesAndCompanies creates the `profile_experiences`
// table, adds company logo columns to `organizations`, reconciles existing
// profiles' current_company values into Companies, heals leaked social-proof
// reaction lines ("Name and 16 others" -> 17 reactions), and cleans "Verify in ..."
// promo strings from headlines.
func migrate1810901100ExperiencesAndCompanies(app core.App) error {
	if err := ensureBaseCollection(app, "profile_experiences", func(c *core.Collection) {
		ownerOnlyRules(c)
		c.Fields.Add(
			&core.TextField{Name: "natural_key", Required: true},
			&core.TextField{Name: "profile_id", Required: true},
			&core.TextField{Name: "organization_id"},
			&core.TextField{Name: "title"},
			&core.TextField{Name: "company_name"},
			&core.TextField{Name: "company_slug"},
			&core.TextField{Name: "company_url"},
			&core.TextField{Name: "employment_type"},
			&core.TextField{Name: "date_range"},
			&core.TextField{Name: "duration"},
			&core.TextField{Name: "location"},
			&core.TextField{Name: "description", Max: 32000},
			&core.TextField{Name: "skills_json", Max: 8000},
			&core.BoolField{Name: "is_current"},
			&core.NumberField{Name: "sort_order", OnlyInt: true},
			&core.TextField{Name: "first_seen_at"},
			&core.TextField{Name: "last_seen_at"},
		)
		addAutodates(c)
		c.AddIndex("idx_profile_experiences_natural_key", true, "natural_key", "")
		c.AddIndex("idx_profile_experiences_profile", false, "profile_id", "")
		c.AddIndex("idx_profile_experiences_org", false, "organization_id", "")
	}); err != nil {
		return err
	}

	if orgsCol, err := app.FindCollectionByNameOrId("organizations"); err == nil && orgsCol != nil {
		changed := false
		if orgsCol.Fields.GetByName("logo_url") == nil {
			orgsCol.Fields.Add(&core.TextField{Name: "logo_url"})
			changed = true
		}
		if orgsCol.Fields.GetByName("logo_data") == nil {
			orgsCol.Fields.Add(&core.TextField{Name: "logo_data", Max: 65536})
			changed = true
		}
		if changed {
			if err := app.Save(orgsCol); err != nil {
				return err
			}
		}
	}

	return app.RunInTransaction(func(tx core.App) error {
		now := NowUTC()

		// 1. Heal existing posts: recover true reaction count from leaked "Name and N others" lines & strip them.
		if posts, err := tx.FindAllRecords("posts"); err == nil {
			for _, p := range posts {
				rawText := p.GetString("text")
				socialReactions := ExtractSocialProofReactions(rawText)
				cleaned := CleanPostText(rawText)
				changed := false
				if socialReactions > p.GetInt("reactions_count") {
					p.Set("reactions_count", socialReactions)
					changed = true
				}
				if cleaned != rawText {
					p.Set("text", cleaned)
					changed = true
				}
				if changed {
					_ = tx.Save(p)
				}
			}
		}

		// 2. Clean "Verify in ..." promo headlines & trailing "... more" on About,
		// and backfill `organizations` + `profile_experiences` from existing `current_company`.
		if profiles, err := tx.FindAllRecords("profiles"); err == nil {
			for _, p := range profiles {
				changed := false
				if hl := strings.TrimSpace(p.GetString("headline")); verifyBadgeRe.MatchString(hl) {
					p.Set("headline", "")
					changed = true
				}
				if about := strings.TrimSpace(p.GetString("about")); about != "" {
					cleanAbout := strings.TrimSpace(trailingMoreRe.ReplaceAllString(about, ""))
					if cleanAbout != about {
						p.Set("about", cleanAbout)
						changed = true
					}
				}
				if changed {
					_ = tx.Save(p)
				}
				company := strings.TrimSpace(p.GetString("current_company"))
				if isValidCompanyName(company) {
					ts := p.GetString("last_seen_at")
					if ts == "" {
						ts = now
					}
					_ = upsertProfileExperience(tx, p.Id, ExperienceInput{
						Title:       strings.TrimSpace(p.GetString("current_title")),
						CompanyName: company,
						IsCurrent:   true,
					}, 0, ts)
				}
			}
		}

		return nil
	})
}

// migrate1810901200HealCommentThreads cleans leaked author names, headlines,
// "N impressions", and badge noise from existing comments, deduplicates
// repeated captures of the same comment, cleans polluted profile names,
// and reconstructs 2-level LinkedIn parent-child reply relationships.
func migrate1810901200HealCommentThreads(app core.App) error {
	return app.RunInTransaction(func(tx core.App) error {
		// 1. Clean polluted profile names ("Premium Profile 2nd", "Verified Profile 1st", "Open to work").
		profileByID := map[string]*core.Record{}
		if profiles, err := tx.FindAllRecords("profiles"); err == nil {
			for _, p := range profiles {
				rawName := strings.TrimSpace(p.GetString("full_name"))
				cleanName := CleanDisplayName(rawName)
				if cleanName != "" && cleanName != rawName {
					p.Set("full_name", cleanName)
					_ = tx.Save(p)
				}
				profileByID[p.Id] = p
			}
		}

		// 2. Group all existing comments by post_id.
		allComments, err := tx.FindAllRecords("comments")
		if err != nil || len(allComments) == 0 {
			return err
		}
		byPost := map[string][]*core.Record{}
		for _, c := range allComments {
			pid := strings.TrimSpace(c.GetString("post_id"))
			byPost[pid] = append(byPost[pid], c)
		}

		touchedProfiles := map[string]bool{}
		for postID, list := range byPost {
			var postRec *core.Record
			if postID != "" {
				postRec, _ = tx.FindRecordById("posts", postID)
			}

			// 2a. Clean every comment's author_name and text in-memory first.
			cleanedTextByID := map[string]string{}
			for _, c := range list {
				aid := strings.TrimSpace(c.GetString("author_profile_id"))
				authorName := CleanDisplayName(c.GetString("author_name"))
				authorHL := ""
				if p := profileByID[aid]; p != nil {
					if authorName == "" {
						authorName = CleanDisplayName(p.GetString("full_name"))
					}
					authorHL = strings.TrimSpace(p.GetString("headline"))
				}
				cleanText := CleanCommentText(c.GetString("text"), authorName, authorHL)
				cleanedTextByID[c.Id] = cleanText
				changed := false
				if authorName != "" && authorName != c.GetString("author_name") {
					c.Set("author_name", authorName)
					changed = true
				}
				if cleanText != "" && cleanText != c.GetString("text") {
					c.Set("text", cleanText)
					changed = true
				}
				if changed {
					_ = tx.Save(c)
				}
			}

			// 2b. Deduplicate comments by the same (post_id, author_profile_id) when their cleaned
			// texts match / overlap (e.g. truncated vs expanded, or with/without leaked headline).
			sort.Slice(list, func(i, j int) bool {
				ti := cleanedTextByID[list[i].Id]
				tj := cleanedTextByID[list[j].Id]
				// Prefer comments with real URN, then paragraph spacing, then longer clean text.
				ui := list[i].GetString("comment_urn") != ""
				uj := list[j].GetString("comment_urn") != ""
				if ui != uj {
					return ui
				}
				if len(ti) != len(tj) {
					return len(ti) > len(tj)
				}
				return list[i].Id < list[j].Id
			})

			survivors := make([]*core.Record, 0, len(list))
			deleted := map[string]bool{}
			for i := 0; i < len(list); i++ {
				winner := list[i]
				if deleted[winner.Id] {
					continue
				}
				wText := cleanedTextByID[winner.Id]
				if wText == "" {
					_ = tx.Delete(winner)
					deleted[winner.Id] = true
					continue
				}
				wAuthor := strings.TrimSpace(winner.GetString("author_profile_id"))
				if wAuthor == "" {
					wAuthor = "name:" + strings.ToLower(CleanDisplayName(winner.GetString("author_name")))
				}
				for j := i + 1; j < len(list); j++ {
					dup := list[j]
					if deleted[dup.Id] {
						continue
					}
					dAuthor := strings.TrimSpace(dup.GetString("author_profile_id"))
					if dAuthor == "" {
						dAuthor = "name:" + strings.ToLower(CleanDisplayName(dup.GetString("author_name")))
					}
					if dAuthor != wAuthor {
						continue
					}
					if commentsLookDuplicate(wText, cleanedTextByID[dup.Id]) {
						// Merge useful metadata onto winner before deleting duplicate.
						wChanged := false
						if dup.GetInt("reactions_count") > winner.GetInt("reactions_count") {
							winner.Set("reactions_count", dup.GetInt("reactions_count"))
							wChanged = true
						}
						if winner.GetString("parent_comment_id") == "" && dup.GetString("parent_comment_id") != "" && dup.GetString("parent_comment_id") != winner.Id {
							winner.Set("parent_comment_id", dup.GetString("parent_comment_id"))
							wChanged = true
						}
						if winner.GetString("published_at") == "" && dup.GetString("published_at") != "" {
							winner.Set("published_at", dup.GetString("published_at"))
							wChanged = true
						}
						if wChanged {
							_ = tx.Save(winner)
						}
						// Re-point any children pointing to dup -> winner.
						_, _ = tx.DB().NewQuery(`UPDATE comments SET parent_comment_id = {:wid} WHERE parent_comment_id = {:did}`).
							Bind(dbx.Params{"wid": winner.Id, "did": dup.Id}).Execute()
						_ = tx.Delete(dup)
						deleted[dup.Id] = true
						if aid := strings.TrimSpace(winner.GetString("author_profile_id")); aid != "" {
							touchedProfiles[aid] = true
						}
					}
				}
				survivors = append(survivors, winner)
			}

			// 2c. Reconstruct parent_comment_id for replies starting with @ParentName
			// (linking replies to root comments in a clean 2-level LinkedIn thread).
			// Pass 1: link comments starting with another commenter's name (not self).
			for _, c := range survivors {
				if strings.TrimSpace(c.GetString("parent_comment_id")) != "" {
					continue
				}
				aid := strings.TrimSpace(c.GetString("author_profile_id"))
				if parentID := inferParentByLeadingMention(survivors, postRec, cleanedTextByID[c.Id], aid); parentID != "" && parentID != c.Id {
					c.Set("parent_comment_id", parentID)
					_ = tx.Save(c)
				}
			}
			// Pass 2: flatten any 3-level nesting cleanly to LinkedIn's 2-level thread root.
			survivorByID := map[string]*core.Record{}
			for _, c := range survivors {
				survivorByID[c.Id] = c
			}
			for _, c := range survivors {
				pid := strings.TrimSpace(c.GetString("parent_comment_id"))
				if pid == "" {
					continue
				}
				if _, exists := survivorByID[pid]; !exists {
					c.Set("parent_comment_id", "")
					_ = tx.Save(c)
					continue
				}
				root := pid
				for step := 0; step < 5; step++ {
					pRec := survivorByID[root]
					if pRec == nil {
						break
					}
					next := strings.TrimSpace(pRec.GetString("parent_comment_id"))
					if next == "" || next == root || next == c.Id {
						break
					}
					root = next
				}
				if root != pid {
					c.Set("parent_comment_id", root)
					_ = tx.Save(c)
				}
			}
		}

		if len(touchedProfiles) > 0 {
			pids := make([]string, 0, len(touchedProfiles))
			for pid := range touchedProfiles {
				pids = append(pids, pid)
			}
			_ = refreshProfileRollups(tx, pids)
		}
		return nil
	})
}

func migrate1810901300ConversationNotes(app core.App) error {
	col, err := app.FindCollectionByNameOrId("conversations")
	if err != nil {
		return nil
	}
	if col.Fields.GetByName("notes") == nil {
		col.Fields.Add(&core.TextField{Name: "notes", Max: 20000})
		return app.Save(col)
	}
	return nil
}

func migrate1810901400ProfileExperiencesSynced(app core.App) error {
	col, err := app.FindCollectionByNameOrId("profiles")
	if err != nil {
		return nil
	}
	if col.Fields.GetByName("experiences_synced_at") == nil {
		col.Fields.Add(&core.TextField{Name: "experiences_synced_at"})
		return app.Save(col)
	}
	return nil
}

func migrate1810901500DropAudienceTags(app core.App) error {
	if col, err := app.FindCollectionByNameOrId("audience_tags"); err == nil && col != nil {
		if err := app.Delete(col); err != nil {
			return err
		}
	}
	_, _ = app.DB().NewQuery(`DROP TABLE IF EXISTS audience_tags`).Execute()
	return nil
}

// IsLinkedInFooterBoilerplate reports whether a scraped text block is actually
// LinkedIn's global page footer ("Accessibility / Talent Solutions / Ad Choices...").
func IsLinkedInFooterBoilerplate(text string) bool {
	low := strings.ToLower(strings.TrimSpace(text))
	if low == "" {
		return false
	}
	markers := []string{
		"accessibility",
		"talent solutions",
		"community guidelines",
		"marketing solutions",
		"privacy & terms",
		"ad choices",
		"sales solutions",
		"safety center",
		"linkedin corporation",
		"small business",
	}
	hits := 0
	for _, m := range markers {
		if strings.Contains(low, m) {
			hits++
			if hits >= 2 {
				return true
			}
		}
	}
	return false
}

func migrate1810901600CleanFooterAbout(app core.App) error {
	profiles, err := app.FindRecordsByFilter("profiles", "about != ''", "", 5000, 0)
	if err != nil {
		return nil
	}
	for _, p := range profiles {
		if IsLinkedInFooterBoilerplate(p.GetString("about")) {
			p.Set("about", "")
			_ = app.Save(p)
		}
	}
	return nil
}

func migrate1810901700CleanConversationTitles(app core.App) error {
	convs, err := app.FindRecordsByFilter("conversations", "", "", 5000, 0)
	if err != nil {
		return nil
	}
	for _, cv := range convs {
		changed := false
		rawNames := cv.GetString("participant_names")
		cleanNames := MergeParticipantNames("", rawNames)
		if cleanNames != "" && cleanNames != rawNames {
			cv.Set("participant_names", cleanNames)
			changed = true
		}
		rawTitle := cv.GetString("title")
		if rawTitle != "" {
			cleanTitle := MergeParticipantNames("", rawTitle)
			if cleanTitle != rawTitle {
				if cleanTitle != "" {
					cv.Set("title", cleanTitle)
				} else if cleanNames != "" {
					cv.Set("title", cleanNames)
				}
				changed = true
			}
		}
		if changed {
			_ = app.Save(cv)
		}
	}
	return nil
}

func migrate1810901800DropNotificationIsRead(app core.App) error {
	col, err := app.FindCollectionByNameOrId("notifications")
	if err != nil || col == nil {
		return nil
	}
	if col.Fields.GetByName("is_read") != nil {
		col.Fields.RemoveByName("is_read")
		return app.Save(col)
	}
	return nil
}

func migrate1810901900CleanMutualHighlightExperiences(app core.App) error {
	// Purge fake experience rows created from LinkedIn top-card mutual highlight banners
	// (e.g., "You both worked at PocketContext").
	if exps, err := app.FindRecordsByFilter("profile_experiences", "", "", 5000, 0); err == nil {
		for _, exp := range exps {
			if isMutualHighlightNoise(exp.GetString("title")) || isMutualHighlightNoise(exp.GetString("company_name")) {
				_ = app.Delete(exp)
			}
		}
	}
	if orgs, err := app.FindRecordsByFilter("organizations", "", "", 5000, 0); err == nil {
		for _, org := range orgs {
			if isMutualHighlightNoise(org.GetString("name")) {
				_ = app.Delete(org)
			}
		}
	}
	if profiles, err := app.FindRecordsByFilter("profiles", "current_company != ''", "", 5000, 0); err == nil {
		for _, p := range profiles {
			if isMutualHighlightNoise(p.GetString("current_company")) {
				p.Set("current_company", "")
				_ = app.Save(p)
			}
		}
	}
	return nil
}

func migrate1810902000CatchupEvents(app core.App) error {
	if _, err := app.FindCollectionByNameOrId("catchup_events"); err == nil {
		return nil
	}
	c := core.NewBaseCollection("catchup_events")
	ownerOnlyRules(c)
	c.Fields.Add(
		&core.TextField{Name: "natural_key", Required: true},
		&core.TextField{Name: "profile_id"},
		&core.TextField{Name: "person_name"},
		&core.TextField{Name: "person_public_id"},
		&core.TextField{Name: "person_profile_url"},
		&core.TextField{Name: "category"},
		&core.TextField{Name: "headline"},
		&core.TextField{Name: "company_name"},
		&core.TextField{Name: "organization_id"},
		&core.TextField{Name: "suggested_message"},
		&core.TextField{Name: "event_date"},
		&core.NumberField{Name: "reactions_count"},
		&core.NumberField{Name: "comments_count"},
		&core.TextField{Name: "target_url"},
		&core.TextField{Name: "first_seen_at"},
		&core.TextField{Name: "last_seen_at"},
	)
	addAutodates(c)
	c.AddIndex("idx_catchup_events_natural_key", true, "natural_key", "")
	c.AddIndex("idx_catchup_events_category", false, "category", "")
	c.AddIndex("idx_catchup_events_profile", false, "profile_id", "")
	c.AddIndex("idx_catchup_events_last_seen", false, "last_seen_at", "")
	return app.Save(c)
}

// migrate1810902100MirrorTextLimits ensures all large text / JSON columns
// satisfy pocketcontext-core/mirror.CheckTextFieldLimits (>= 16384).
func migrate1810902100MirrorTextLimits(app core.App) error {
	col, err := app.FindCollectionByNameOrId("profile_experiences")
	if err != nil || col == nil {
		return nil
	}
	if tf, ok := col.Fields.GetByName("skills_json").(*core.TextField); ok && tf != nil && tf.Max < 32768 {
		tf.Max = 32768
		return app.Save(col)
	}
	return nil
}
