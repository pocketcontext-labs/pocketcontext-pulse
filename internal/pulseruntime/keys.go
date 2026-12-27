package pulseruntime

import (
	"crypto/sha256"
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
func MergeParticipantNames(existing, incoming string) string {
	var out []string
	seen := map[string]bool{}
	add := func(raw string) {
		for _, part := range strings.Split(raw, ",") {
			name := strings.TrimSpace(part)
			if name == "" {
				continue
			}
			low := strings.ToLower(name)
			if seen[low] {
				continue
			}
			seen[low] = true
			out = append(out, name)
		}
	}
	add(existing)
	add(incoming)
	return strings.Join(out, ", ")
}

var (
	inSlugPattern  = regexp.MustCompile(`(?i)^/in/([^/?#]+)`)
	orgSlugPattern = regexp.MustCompile(`(?i)^/(?:company|school)/([^/?#]+)`)
	snowflakeIDRe  = regexp.MustCompile(`(\d{15,20})`)
)

// ExtractProfilePublicID extracts the canonical lowercase LinkedIn /in/<slug>
// identifier from a profile URL or raw publicIdentifier.
func ExtractProfilePublicID(rawURL, rawPublicID string) (publicID, canonicalURL string) {
	id := strings.TrimSpace(rawPublicID)
	id = strings.Trim(id, "/")
	if id != "" && !strings.Contains(id, "/") && !strings.HasPrefix(id, "urn:") {
		if dec, err := url.PathUnescape(id); err == nil && dec != "" {
			id = dec
		}
		id = strings.ToLower(strings.TrimSpace(id))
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
				slug = strings.ToLower(strings.TrimSpace(slug))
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

// NowUTC returns the current UTC timestamp in RFC3339 format.
func NowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}
