package pulseruntime

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const idAlphabet = "abcdefghijklmnopqrstuvwxyz0123456789"

// RecordID derives a deterministic 15-character PocketBase-compatible ID from
// a collection name and natural key.
func RecordID(collection, naturalKey string) string {
	sum := sha256.Sum256([]byte(collection + ":" + naturalKey))
	out := make([]byte, 15)
	for i := 0; i < 15; i++ {
		out[i] = idAlphabet[int(sum[i])%len(idAlphabet)]
	}
	return string(out)
}

// ShortHash returns the first 16 hex chars of SHA-256 for composite natural keys.
func ShortHash(parts ...string) string {
	h := sha256.New()
	for i, p := range parts {
		if i > 0 {
			h.Write([]byte{0})
		}
		h.Write([]byte(strings.TrimSpace(p)))
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// CanonicalURN normalizes a LinkedIn URN string.
func CanonicalURN(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// Strip wrapping quotes or whitespace.
	s = strings.Trim(s, `"'`)
	if !strings.HasPrefix(s, "urn:li:") {
		return ""
	}
	return s
}

// CanonicalConversationKey normalizes LinkedIn messaging thread identifiers across
// Voyager GraphQL (entityUrn tuple + backendUrn / backendConversationUrn), RestLi,
// DOM URLs, and GDPR CSV exports into a single deterministic key so the same
// conversation is never split across duplicate rows.
func CanonicalConversationKey(raw string) string {
	s := strings.TrimSpace(strings.Trim(raw, `"'`))
	if s == "" {
		return ""
	}
	if strings.Contains(s, "%") {
		if dec, err := url.PathUnescape(s); err == nil && dec != "" {
			s = strings.TrimSpace(dec)
		}
	}
	for _, prefix := range []string{
		"urn:li:msg_conversation:",
		"urn:li:messagingThread:",
		"urn:li:fs_conversation:",
	} {
		if strings.HasPrefix(s, prefix) {
			rest := strings.TrimSpace(s[len(prefix):])
			if strings.HasPrefix(rest, "(") && strings.HasSuffix(rest, ")") {
				inner := rest[1 : len(rest)-1]
				parts := strings.Split(inner, ",")
				if last := strings.TrimSpace(parts[len(parts)-1]); last != "" {
					rest = last
				}
			}
			if rest != "" {
				return "urn:li:messagingThread:" + rest
			}
			return s
		}
	}
	if strings.HasPrefix(s, "2-") && !strings.ContainsAny(s, " \t\r\n") {
		return "urn:li:messagingThread:" + s
	}
	return s
}

// MergeParticipantNames combines comma-separated participant names without
// losing existing participants or creating case-insensitive duplicates.
// LooksLikeHeadlineFragment reports whether a comma-separated token looks like
// a leaked LinkedIn headline (e.g. "Fabio Saccon Head of AI Product | Ex Zalando")
// rather than a clean participant name.
func LooksLikeHeadlineFragment(raw string) bool {
	s := strings.TrimSpace(raw)
	if s == "" {
		return true
	}
	if len(s) > 55 {
		return true
	}
	if strings.ContainsAny(s, "|@→•·/") {
		return true
	}
	low := strings.ToLower(s)
	if strings.Contains(low, "http://") || strings.Contains(low, "https://") {
		return true
	}
	words := strings.Fields(s)
	if len(words) > 5 {
		return true
	}
	for _, kw := range []string{
		"head of ",
		"founder",
		"co-founder",
		"ex-ceo",
		"ex-cto",
		"svpe",
		"ceo ",
		"cto ",
		"scale without",
		"building ",
		"helping ",
		"recs &",
	} {
		if strings.Contains(low, kw) {
			return true
		}
	}
	return false
}

// MergeParticipantNames deduplicates comma-separated participant names while
// rejecting leaked LinkedIn headline fragments and "Name + Headline" concatenations.
var credentialSuffixRe = regexp.MustCompile(`(?i)^(?:mba|phd|ph\.d\.?|md|m\.d\.?|cpa|cfa|pmp|msc|m\.sc\.?|bsc|b\.sc\.?|ll\.?m\.?|jd|j\.d\.?|cissp|cism|aws|gcp|jr\.?|sr\.?|ii|iii|iv|esq\.?|dr\.?|ing\.?|eng\.?|pe|p\.e\.?|rn|dds|dvm|acca|aca|fca)$`)

func MergeParticipantNames(existing, incoming string) string {
	var out []string
	seen := map[string]bool{}
	add := func(raw string) {
		for _, part := range strings.Split(raw, ",") {
			name := CleanDisplayName(part)
			if name == "" || LooksLikeHeadlineFragment(name) || credentialSuffixRe.MatchString(name) {
				continue
			}
			low := strings.ToLower(name)
			if seen[low] {
				continue
			}
			// Skip if this token is just an already-seen name plus extra trailing words.
			isDuplicatePrefix := false
			for _, ex := range out {
				exLow := strings.ToLower(ex)
				if strings.HasPrefix(low, exLow+" ") {
					isDuplicatePrefix = true
					break
				}
			}
			if isDuplicatePrefix {
				continue
			}
			// If a cleaner shorter name arrives later, replace any previously stored longer prefix version.
			filtered := out[:0]
			for _, ex := range out {
				exLow := strings.ToLower(ex)
				if strings.HasPrefix(exLow, low+" ") {
					delete(seen, exLow)
					continue
				}
				filtered = append(filtered, ex)
			}
			out = filtered
			seen[low] = true
			out = append(out, name)
		}
	}
	add(existing)
	add(incoming)
	return strings.Join(out, ", ")
}

var (
	inSlugPattern            = regexp.MustCompile(`(?i)^/in/([^/?#]+)`)
	orgSlugPattern           = regexp.MustCompile(`(?i)^/(?:company|school)/([^/?#]+)`)
	postSlugURNPattern       = regexp.MustCompile(`(?i)(?:^|[-/])(activity|share|ugcpost)[-: ](\d{15,20})\b`)
	feedUpdateURNRe          = regexp.MustCompile(`(?i)^/feed/update/(urn:li:(?:activity|share|ugcPost):\d{15,20})`)
	opaqueMemberIDRe         = regexp.MustCompile(`^AC[ow][A-Za-z0-9_-]{18,}$`)
	corruptedLowerOpaqueIDRe = regexp.MustCompile(`^ac[ow]a[a-z0-9_-]{17,}$`)
	snowflakeIDRe            = regexp.MustCompile(`(\d{15,20})`)
)

// IsOpaqueMemberID reports whether s is a case-sensitive LinkedIn opaque
// member ID (e.g. ACoAAABBB111...) that MUST NOT be lowercased in URLs.
func IsOpaqueMemberID(s string) bool {
	return opaqueMemberIDRe.MatchString(strings.TrimSpace(s))
}

// IsCorruptedLowerOpaqueID reports whether s looks like an opaque LinkedIn
// member ID that was previously lowercased (which causes LinkedIn 404s).
func IsCorruptedLowerOpaqueID(s string) bool {
	return corruptedLowerOpaqueIDRe.MatchString(strings.TrimSpace(s))
}

// ExtractMemberIDFromURN extracts the raw case-sensitive member ID from
// urn:li:fsd_profile:ACoAA... or urn:li:fs_miniProfile:ACoAA....
func ExtractMemberIDFromURN(urn string) string {
	s := strings.TrimSpace(urn)
	for _, prefix := range []string{"urn:li:fsd_profile:", "urn:li:fs_miniProfile:"} {
		if strings.HasPrefix(s, prefix) {
			id := strings.TrimSpace(strings.TrimPrefix(s, prefix))
			if IsOpaqueMemberID(id) {
				return id
			}
		}
	}
	return ""
}

// ShouldUpgradeProfileSlug reports whether incomingSlug is strictly better than
// existingSlug (e.g. replaces empty, fixes a corrupted lowercased acoaa... ID,
// or upgrades an opaque ACoAA... ID to a human-readable vanity slug).
func ShouldUpgradeProfileSlug(existingSlug, incomingSlug string) bool {
	inc := strings.TrimSpace(incomingSlug)
	if inc == "" || IsCorruptedLowerOpaqueID(inc) {
		return false
	}
	ex := strings.TrimSpace(existingSlug)
	if ex == "" || IsCorruptedLowerOpaqueID(ex) {
		return true
	}
	if IsOpaqueMemberID(ex) && !IsOpaqueMemberID(inc) {
		return true
	}
	return false
}

// RepairProfileSlugAndURL attempts to recover a valid LinkedIn /in/<slug>/ URL
// when public_id or profile_url contains a corrupted lowercased opaque ID
// (acoaa... / acwaa...). Returns ("", "") if unrecoverable so callers never emit
// a guaranteed-404 LinkedIn link.
func RepairProfileSlugAndURL(publicID, profileURL, memberURN string) (string, string) {
	pub, canon := ExtractProfilePublicID(profileURL, publicID)
	if pub != "" && !IsCorruptedLowerOpaqueID(pub) {
		return pub, canon
	}
	if exactID := ExtractMemberIDFromURN(memberURN); exactID != "" {
		return exactID, "https://www.linkedin.com/in/" + url.PathEscape(exactID) + "/"
	}
	return "", ""
}

func normalizeProfileSlugValue(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if IsOpaqueMemberID(s) {
		return s
	}
	return strings.ToLower(s)
}

// ExtractProfilePublicID extracts the canonical lowercase LinkedIn /in/<slug>
// identifier from a profile URL or raw publicIdentifier.
func ExtractProfilePublicID(rawURL, rawPublicID string) (publicID, canonicalURL string) {
	id := strings.TrimSpace(rawPublicID)
	id = strings.Trim(id, "/")
	if id != "" && !strings.Contains(id, "/") && !strings.HasPrefix(id, "urn:") {
		if dec, err := url.PathUnescape(id); err == nil && dec != "" {
			id = dec
		}
		id = normalizeProfileSlugValue(id)
	} else {
		id = ""
	}
	if rawURL != "" {
		u, err := url.Parse(strings.TrimSpace(rawURL))
		if err == nil {
			if m := inSlugPattern.FindStringSubmatch(u.Path); len(m) == 2 {
				slug := m[1]
				if dec, err := url.PathUnescape(slug); err == nil && dec != "" {
					slug = dec
				}
				slug = normalizeProfileSlugValue(slug)
				if slug != "" {
					id = slug
				}
			}
		}
	}
	if id != "" {
		canonicalURL = "https://www.linkedin.com/in/" + url.PathEscape(id) + "/"
	} else if rawURL != "" {
		if u, err := url.Parse(strings.TrimSpace(rawURL)); err == nil && u.Host != "" {
			u.RawQuery = ""
			u.Fragment = ""
			canonicalURL = u.String()
		}
	}
	return id, canonicalURL
}

// ExtractOrgSlug extracts the canonical lowercase LinkedIn /company/<slug> or /school/<slug>.
func ExtractOrgSlug(rawURL, rawSlug string) (slug, canonicalURL string) {
	s := strings.ToLower(strings.Trim(strings.TrimSpace(rawSlug), "/"))
	if rawURL != "" {
		if u, err := url.Parse(strings.TrimSpace(rawURL)); err == nil {
			if m := orgSlugPattern.FindStringSubmatch(u.Path); len(m) == 2 {
				cand := strings.ToLower(strings.TrimSpace(m[1]))
				if cand != "" {
					s = cand
				}
			}
		}
	}
	if s != "" {
		canonicalURL = "https://www.linkedin.com/company/" + url.PathEscape(s) + "/"
	} else if rawURL != "" {
		if u, err := url.Parse(strings.TrimSpace(rawURL)); err == nil && u.Host != "" {
			u.RawQuery = ""
			u.Fragment = ""
			canonicalURL = u.String()
		}
	}
	return s, canonicalURL
}

// ExtractPostSnowflakeID extracts the 15-20 digit LinkedIn numeric post ID from
// a post URN (urn:li:activity/share/ugcPost:...) or a LinkedIn post URL.
func ExtractPostSnowflakeID(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if m := postSlugURNPattern.FindStringSubmatch(s); len(m) == 3 {
		return m[2]
	}
	if strings.Contains(s, "urn:li:activity:") || strings.Contains(s, "urn:li:share:") || strings.Contains(s, "urn:li:ugcPost:") {
		if matches := snowflakeIDRe.FindAllString(s, -1); len(matches) > 0 {
			return matches[len(matches)-1]
		}
	}
	return ""
}

// ExtractPostRefFromURL normalizes a LinkedIn post URL (/posts/..., /feed/update/...,
// /pulse/...), strips tracking query params (utm_*, rcm, lipi, etc.), derives a
// canonical post URN when a snowflake ID is present, and extracts a clean default title.
func ExtractPostRefFromURL(rawURL string) (postURN, canonicalURL, defaultTitle string) {
	canonicalURL = sanitizeLinkedInEnrichmentURL(rawURL)
	if canonicalURL == "" {
		return "", "", ""
	}
	u, err := url.Parse(canonicalURL)
	if err != nil {
		return "", "", ""
	}
	lowPath := strings.ToLower(u.Path)
	if !strings.HasPrefix(lowPath, "/posts/") && !strings.HasPrefix(lowPath, "/feed/update/") && !strings.HasPrefix(lowPath, "/pulse/") {
		return "", "", ""
	}
	if m := feedUpdateURNRe.FindStringSubmatch(u.Path); len(m) == 2 {
		kind := m[1]
		// Normalize ugcpost casing.
		if strings.HasPrefix(strings.ToLower(kind), "urn:li:ugcpost:") {
			kind = "urn:li:ugcPost:" + kind[len("urn:li:ugcpost:"):]
		}
		postURN = CanonicalURN(kind)
	} else if m := postSlugURNPattern.FindStringSubmatch(u.Path); len(m) == 3 {
		kind := strings.ToLower(m[1])
		if kind == "ugcpost" {
			kind = "ugcPost"
		}
		postURN = "urn:li:" + kind + ":" + m[2]
	}

	if strings.HasPrefix(lowPath, "/posts/") {
		slug := strings.Trim(u.Path[len("/posts/"):], "/")
		if idx := strings.IndexByte(slug, '/'); idx >= 0 {
			slug = slug[:idx]
		}
		// Trim trailing -share-<digits>-xxxx or -activity-<digits>-xxxx
		if loc := postSlugURNPattern.FindStringIndex(slug); loc != nil && loc[0] > 0 {
			slug = slug[:loc[0]]
		}
		slug = strings.Trim(slug, "-_")
		if slug != "" {
			words := strings.ReplaceAll(slug, "-", " ")
			words = strings.Join(strings.Fields(words), " ")
			if len(words) > 0 {
				defaultTitle = strings.ToUpper(words[:1]) + words[1:]
			}
		}
	}
	return postURN, canonicalURL, defaultTitle
}

// DecodeSnowflakeTime decodes a LinkedIn snowflake ID embedded in an activity,
// ugcPost, share, or comment URN (top 41 bits = Unix milliseconds).
func DecodeSnowflakeTime(urn string) (string, bool) {
	if !strings.Contains(urn, "activity:") &&
		!strings.Contains(urn, "ugcPost:") &&
		!strings.Contains(urn, "share:") &&
		!strings.Contains(urn, "comment:") {
		return "", false
	}
	// Take the last numeric token in the URN (comment URNs have activity + comment ID).
	matches := snowflakeIDRe.FindAllString(urn, -1)
	if len(matches) == 0 {
		return "", false
	}
	num, err := strconv.ParseInt(matches[len(matches)-1], 10, 64)
	if err != nil || num <= 0 {
		return "", false
	}
	ms := num >> 22
	// Sanity window: 2015-01-01 to 2040-01-01
	const minMS = 1420070400000
	const maxMS = 2208988800000
	if ms < minMS || ms > maxMS {
		return "", false
	}
	return time.UnixMilli(ms).UTC().Format(time.RFC3339), true
}

// FormatUnixMillis converts Unix milliseconds into an RFC3339 UTC timestamp.
func FormatUnixMillis(ms int64) string {
	if ms <= 0 {
		return ""
	}
	// Accept seconds if clearly in seconds range (< 1e11).
	if ms < 100_000_000_000 {
		ms *= 1000
	}
	return time.UnixMilli(ms).UTC().Format(time.RFC3339)
}

// DetailRank ranks profile capture richness so weaker references never overwrite fuller profiles.
func DetailRank(level string) int {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "full":
		return 3
	case "card":
		return 2
	case "ref":
		return 1
	default:
		return 1
	}
}

// MinTimestamp returns the earlier non-empty ISO/RFC3339 timestamp string.
func MinTimestamp(a, b string) string {
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	if a <= b {
		return a
	}
	return b
}

// MaxTimestamp returns the later non-empty ISO/RFC3339 timestamp string.
func MaxTimestamp(a, b string) string {
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	if a >= b {
		return a
	}
	return b
}

// SanitizeAvatarDataURI validates a compact raster avatar data URI
// (image/webp, image/jpeg, or image/png, <= 48 KiB encoded). Rejects SVG and
// malformed payloads so stored avatars are always safe and lightweight in SQLite.
func SanitizeAvatarDataURI(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 49_152 {
		return ""
	}
	var prefix string
	for _, allowed := range []string{
		"data:image/webp;base64,",
		"data:image/jpeg;base64,",
		"data:image/png;base64,",
	} {
		if strings.HasPrefix(s, allowed) {
			prefix = allowed
			break
		}
	}
	if prefix == "" {
		return ""
	}
	b64 := s[len(prefix):]
	if len(b64) < 32 {
		return ""
	}
	decoded, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(decoded) < 24 || len(decoded) > 36_864 {
		return ""
	}
	return prefix + b64
}

// NowUTC returns the current UTC timestamp in RFC3339 format.
func NowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}
