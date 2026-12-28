package pulseruntime

import (
	"encoding/json"
	"net/http"
)

type apiError struct {
	Status  int
	Message string
}

func (e *apiError) Error() string { return e.Message }

func badRequest(msg string) error { return &apiError{Status: http.StatusBadRequest, Message: msg} }
func notFound(msg string) error   { return &apiError{Status: http.StatusNotFound, Message: msg} }
func forbidden(msg string) error  { return &apiError{Status: http.StatusForbidden, Message: msg} }

// IngestBatchRequest is the payload accepted by POST /api/ingest/batch and pulse_write ingest.batch.
type IngestBatchRequest struct {
	Source          string              `json:"source,omitempty"`  // extension, csv_import, mcp, api
	Surface         string              `json:"surface,omitempty"` // feed, profile, network, messaging, notifications, mixed
	PageURL         string              `json:"page_url,omitempty"`
	ObservedAt      string              `json:"observed_at,omitempty"`
	VoyagerPayloads []VoyagerPayload    `json:"voyager_payloads,omitempty"`
	Organizations   []OrganizationInput `json:"organizations,omitempty"`
	Profiles        []ProfileInput      `json:"profiles,omitempty"`
	Connections     []ConnectionInput   `json:"connections,omitempty"`
	Follows         []FollowInput       `json:"follows,omitempty"`
	Posts           []PostInput         `json:"posts,omitempty"`
	Comments        []CommentInput      `json:"comments,omitempty"`
	Conversations   []ConversationInput `json:"conversations,omitempty"`
	Messages        []MessageInput      `json:"messages,omitempty"`
	Notifications   []NotificationInput `json:"notifications,omitempty"`
	CatchupEvents   []CatchupEventInput `json:"catchup_events,omitempty"`
}

// VoyagerPayload wraps a raw passively intercepted LinkedIn Voyager API or SSR JSON payload.
type VoyagerPayload struct {
	URL        string          `json:"url"`
	PageURL    string          `json:"page_url,omitempty"`
	CapturedAt string          `json:"captured_at,omitempty"`
	Body       json.RawMessage `json:"body"`
}

type OrganizationInput struct {
	OrgURN   string `json:"org_urn,omitempty"`
	Slug     string `json:"slug,omitempty"`
	Name     string `json:"name,omitempty"`
	Industry string `json:"industry,omitempty"`
	Tagline  string `json:"tagline,omitempty"`
	Website  string `json:"website,omitempty"`
	OrgURL   string `json:"org_url,omitempty"`
	LogoURL  string `json:"logo_url,omitempty"`
	LogoData string `json:"logo_data,omitempty"`
}

type ExperienceInput struct {
	Title          string   `json:"title,omitempty"`
	CompanyName    string   `json:"company_name,omitempty"`
	CompanySlug    string   `json:"company_slug,omitempty"`
	CompanyURL     string   `json:"company_url,omitempty"`
	CompanyLogoURL string   `json:"company_logo_url,omitempty"`
	EmploymentType string   `json:"employment_type,omitempty"`
	DateRange      string   `json:"date_range,omitempty"`
	Duration       string   `json:"duration,omitempty"`
	Location       string   `json:"location,omitempty"`
	Description    string   `json:"description,omitempty"`
	Skills         []string `json:"skills,omitempty"`
	IsCurrent      bool     `json:"is_current,omitempty"`
}

type ProfileInput struct {
	MemberURN        string            `json:"member_urn,omitempty"`
	PublicID         string            `json:"public_id,omitempty"`
	ProfileURL       string            `json:"profile_url,omitempty"`
	FullName         string            `json:"full_name,omitempty"`
	FirstName        string            `json:"first_name,omitempty"`
	LastName         string            `json:"last_name,omitempty"`
	Headline         string            `json:"headline,omitempty"`
	Location         string            `json:"location,omitempty"`
	CurrentCompany   string            `json:"current_company,omitempty"`
	CurrentTitle     string            `json:"current_title,omitempty"`
	About            string            `json:"about,omitempty"`
	Industry         string            `json:"industry,omitempty"`
	Email            string            `json:"email,omitempty"`
	FollowerCount    int               `json:"follower_count,omitempty"`
	ConnectionDegree string            `json:"connection_degree,omitempty"`
	AvatarURL        string            `json:"avatar_url,omitempty"`
	AvatarData       string            `json:"avatar_data,omitempty"`
	DetailLevel       string            `json:"detail_level,omitempty"` // ref, card, full
	Notes             string            `json:"notes,omitempty"`
	Experiences       []ExperienceInput `json:"experiences,omitempty"`
	ExperiencesSynced bool              `json:"experiences_synced,omitempty"`
}

type ConnectionInput struct {
	ProfileURN         string `json:"profile_urn,omitempty"`
	ProfilePublicID    string `json:"profile_public_id,omitempty"`
	ProfileURL         string `json:"profile_url,omitempty"`
	ProfileName        string `json:"profile_name,omitempty"`
	Headline           string `json:"headline,omitempty"`
	CurrentCompany     string `json:"current_company,omitempty"`
	CurrentTitle       string `json:"current_title,omitempty"`
	Email              string `json:"email,omitempty"`
	ConnectedAt        string `json:"connected_at,omitempty"`
	ConnectedPrecision string `json:"connected_precision,omitempty"`
	Status             string `json:"status,omitempty"` // connected, removed
	Source             string `json:"source,omitempty"`
	Notes              string `json:"notes,omitempty"`
}

type FollowInput struct {
	Direction       string `json:"direction,omitempty"` // follower | following
	ProfileURN      string `json:"profile_urn,omitempty"`
	ProfilePublicID string `json:"profile_public_id,omitempty"`
	ProfileURL      string `json:"profile_url,omitempty"`
	ProfileName     string `json:"profile_name,omitempty"`
	Headline        string `json:"headline,omitempty"`
	CurrentCompany  string `json:"current_company,omitempty"`
	CurrentTitle    string `json:"current_title,omitempty"`
	AvatarURL       string `json:"avatar_url,omitempty"`
	AvatarData      string `json:"avatar_data,omitempty"`
	IsMutual        bool   `json:"is_mutual,omitempty"`
	Source          string `json:"source,omitempty"`
}

type PostInput struct {
	PostURN            string `json:"post_urn,omitempty"`
	URL                string `json:"url,omitempty"`
	AuthorProfileURN   string `json:"author_profile_urn,omitempty"`
	AuthorPublicID     string `json:"author_public_id,omitempty"`
	AuthorProfileURL   string `json:"author_profile_url,omitempty"`
	AuthorOrgURN       string `json:"author_org_urn,omitempty"`
	AuthorName         string `json:"author_name,omitempty"`
	AuthorHeadline     string `json:"author_headline,omitempty"`
	RepostOfURN        string `json:"repost_of_urn,omitempty"`
	Text               string `json:"text,omitempty"`
	PublishedAt        string `json:"published_at,omitempty"`
	PublishedPrecision string `json:"published_precision,omitempty"`
	ReactionsCount     int    `json:"reactions_count,omitempty"`
	CommentsCount      int    `json:"comments_count,omitempty"`
	RepostsCount       int    `json:"reposts_count,omitempty"`
	ImpressionsCount   int    `json:"impressions_count,omitempty"`
	IsSponsored        bool   `json:"is_sponsored,omitempty"`
	IsMine             bool   `json:"is_mine,omitempty"`
	AnalyticsUpdatedAt string `json:"analytics_updated_at,omitempty"`
	Source             string `json:"source,omitempty"`
}

type CommentInput struct {
	CommentURN           string `json:"comment_urn,omitempty"`
	PostURN              string `json:"post_urn,omitempty"`
	PostURL              string `json:"post_url,omitempty"`
	ParentCommentURN     string `json:"parent_comment_urn,omitempty"`
	ParentAuthorPublicID string `json:"parent_author_public_id,omitempty"`
	ParentAuthorName     string `json:"parent_author_name,omitempty"`
	ParentTextPrefix     string `json:"parent_text_prefix,omitempty"`
	AuthorProfileURN     string `json:"author_profile_urn,omitempty"`
	AuthorPublicID       string `json:"author_public_id,omitempty"`
	AuthorProfileURL     string `json:"author_profile_url,omitempty"`
	AuthorName           string `json:"author_name,omitempty"`
	AuthorHeadline       string `json:"author_headline,omitempty"`
	Text                 string `json:"text,omitempty"`
	PublishedAt          string `json:"published_at,omitempty"`
	PublishedPrecision   string `json:"published_precision,omitempty"`
	ReactionsCount       int    `json:"reactions_count,omitempty"`
}

type ConversationInput struct {
	ConversationURN  string         `json:"conversation_urn,omitempty"`
	Title            string         `json:"title,omitempty"`
	ParticipantNames string         `json:"participant_names,omitempty"`
	Participants     []ProfileInput `json:"participants,omitempty"`
	LastMessageAt    string         `json:"last_message_at,omitempty"`
	LastMessageText  string         `json:"last_message_preview,omitempty"`
}

type MessageInput struct {
	EventURN         string `json:"event_urn,omitempty"`
	ConversationURN  string `json:"conversation_urn,omitempty"`
	ConversationName string `json:"conversation_title,omitempty"`
	SenderProfileURN string `json:"sender_profile_urn,omitempty"`
	SenderPublicID   string `json:"sender_public_id,omitempty"`
	SenderProfileURL string `json:"sender_profile_url,omitempty"`
	SenderName       string `json:"sender_name,omitempty"`
	Body             string `json:"body,omitempty"`
	SentAt           string `json:"sent_at,omitempty"`
	SentPrecision    string `json:"sent_precision,omitempty"`
	IsFromMe         bool   `json:"is_from_me,omitempty"`
	Source           string `json:"source,omitempty"`
}

type NotificationInput struct {
	NotificationURN   string `json:"notification_urn,omitempty"`
	Kind              string `json:"kind,omitempty"`
	ActorProfileURN   string `json:"actor_profile_urn,omitempty"`
	ActorPublicID     string `json:"actor_public_id,omitempty"`
	ActorProfileURL   string `json:"actor_profile_url,omitempty"`
	ActorName         string `json:"actor_name,omitempty"`
	Text              string `json:"text,omitempty"`
	TargetURL         string `json:"target_url,omitempty"`
	OccurredAt        string `json:"occurred_at,omitempty"`
	OccurredPrecision string `json:"occurred_precision,omitempty"`
}

type CatchupEventInput struct {
	PersonProfileURN string `json:"person_profile_urn,omitempty"`
	PersonPublicID   string `json:"person_public_id,omitempty"`
	PersonProfileURL string `json:"person_profile_url,omitempty"`
	PersonName       string `json:"person_name,omitempty"`
	PersonAvatarURL  string `json:"person_avatar_url,omitempty"`
	Category         string `json:"category,omitempty"` // job_change, birthday, work_anniversary, education, other
	Headline         string `json:"headline,omitempty"`
	CompanyName      string `json:"company_name,omitempty"`
	SuggestedMessage string `json:"suggested_message,omitempty"`
	EventDate        string `json:"event_date,omitempty"`
	ReactionsCount   int    `json:"reactions_count,omitempty"`
	CommentsCount    int    `json:"comments_count,omitempty"`
	TargetURL        string `json:"target_url,omitempty"`
}

// IngestResult summarizes one batch ingestion.
type IngestResult struct {
	RunID         string         `json:"run_id"`
	Source        string         `json:"source"`
	Surface       string         `json:"surface"`
	ItemsReceived int            `json:"items_received"`
	ItemsUpserted int            `json:"items_upserted"`
	ItemsSkipped  int            `json:"items_skipped"`
	Counts        map[string]int `json:"counts"`
}

// IngestTokenMeta is the non-secret metadata returned for an ingest token.
type IngestTokenMeta struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	TokenPrefix string `json:"token_prefix"`
	LastUsedAt  string `json:"last_used_at"`
	RevokedAt   string `json:"revoked_at"`
	Created     string `json:"created"`
}
