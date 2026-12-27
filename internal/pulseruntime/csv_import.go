package pulseruntime

import (
	"bytes"
	"encoding/csv"
	"io"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// ImportLinkedInCSV parses an official LinkedIn GDPR CSV export (Connections.csv
// or messages.csv) and ingests it idempotently via IngestBatch.
func ImportLinkedInCSV(app core.App, kind, filename string, raw []byte) (*IngestResult, error) {
	// Strip UTF-8 BOM if present.
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, badRequest("CSV file is empty")
	}

	// LinkedIn Connections.csv starts with a 3-line "Notes:" preamble before the real header.
	lines := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n")
	headerIdx := -1
	detectedKind := strings.ToLower(strings.TrimSpace(kind))
	for i := 0; i < len(lines) && i < 12; i++ {
		lower := strings.ToLower(strings.TrimSpace(lines[i]))
		if strings.Contains(lower, "first name") && strings.Contains(lower, "last name") && (strings.Contains(lower, "connected on") || strings.Contains(lower, "url")) {
			headerIdx = i
			if detectedKind == "" || detectedKind == "auto" {
				detectedKind = "connections"
			}
			break
		}
		if strings.Contains(lower, "conversation id") && strings.Contains(lower, "from") && strings.Contains(lower, "content") {
			headerIdx = i
			if detectedKind == "" || detectedKind == "auto" {
				detectedKind = "messages"
			}
			break
		}
	}
	if headerIdx < 0 {
		return nil, badRequest("unrecognized LinkedIn CSV format; expected Connections.csv or messages.csv headers")
	}

	trimmed := strings.Join(lines[headerIdx:], "\n")
	r := csv.NewReader(strings.NewReader(trimmed))
	r.FieldsPerRecord = -1
	r.LazyQuotes = true

	headers, err := r.Read()
	if err != nil {
		return nil, badRequest("failed to read CSV headers: " + err.Error())
	}
	colIdx := map[string]int{}
	for i, h := range headers {
		colIdx[strings.ToLower(strings.TrimSpace(h))] = i
	}
	cell := func(row []string, names ...string) string {
		for _, n := range names {
			if idx, ok := colIdx[n]; ok && idx < len(row) {
				if v := strings.TrimSpace(row[idx]); v != "" {
					return v
				}
			}
		}
		return ""
	}

	batch := IngestBatchRequest{
		Source:     "csv_import",
		Surface:    detectedKind,
		PageURL:    filename,
		ObservedAt: NowUTC(),
	}

	switch detectedKind {
	case "connections":
		for {
			row, err := r.Read()
			if err == io.EOF {
				break
			}
			if err != nil {
				continue
			}
			first := cell(row, "first name")
			last := cell(row, "last name")
			full := strings.TrimSpace(first + " " + last)
			profURL := cell(row, "url", "profile url")
			email := cell(row, "email address", "email")
			company := cell(row, "company")
			position := cell(row, "position")
			connRaw := cell(row, "connected on")
			if full == "" && profURL == "" {
				continue
			}
			connAt, prec := parseLinkedInCSVDate(connRaw)
			headline := position
			if position != "" && company != "" {
				headline = position + " at " + company
			} else if company != "" {
				headline = company
			}
			pubID, canonURL := ExtractProfilePublicID(profURL, "")
			batch.Connections = append(batch.Connections, ConnectionInput{
				ProfilePublicID:    pubID,
				ProfileURL:         canonURL,
				ProfileName:        full,
				Headline:           headline,
				CurrentCompany:     company,
				CurrentTitle:       position,
				Email:              email,
				ConnectedAt:        connAt,
				ConnectedPrecision: prec,
				Status:             "connected",
				Source:             "csv_import",
			})
		}

	case "messages":
		for {
			row, err := r.Read()
			if err == io.EOF {
				break
			}
			if err != nil {
				continue
			}
			convID := cell(row, "conversation id")
			convTitle := cell(row, "conversation title")
			from := cell(row, "from")
			fromURL := cell(row, "sender profile url")
			dateRaw := cell(row, "date")
			subject := cell(row, "subject")
			content := cell(row, "content")
			if convID == "" || (content == "" && subject == "") {
				continue
			}
			body := content
			if subject != "" && body != "" {
				body = "[" + subject + "] " + body
			} else if body == "" {
				body = subject
			}
			sentAt, prec := parseLinkedInCSVDate(dateRaw)
			pubID, canonURL := ExtractProfilePublicID(fromURL, "")
			batch.Messages = append(batch.Messages, MessageInput{
				ConversationURN:  convID,
				ConversationName: convTitle,
				SenderPublicID:   pubID,
				SenderProfileURL: canonURL,
				SenderName:       from,
				Body:             body,
				SentAt:           sentAt,
				SentPrecision:    prec,
				Source:           "csv_import",
			})
		}

	default:
		return nil, badRequest("unsupported CSV kind: " + detectedKind)
	}

	return IngestBatch(app, batch, "csv_import")
}

func parseLinkedInCSVDate(raw string) (string, string) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", ""
	}
	layouts := []struct {
		layout string
		prec   string
	}{
		{time.RFC3339, "exact"},
		{"2006-01-02 15:04:05 UTC", "exact"},
		{"2006-01-02 15:04:05", "exact"},
		{"2006-01-02 15:04 UTC", "minute"},
		{"02 Jan 2006", "day"},
		{"2 Jan 2006", "day"},
		{"Jan 2, 2006", "day"},
		{"2006-01-02", "day"},
	}
	for _, l := range layouts {
		if t, err := time.Parse(l.layout, s); err == nil {
			return t.UTC().Format(time.RFC3339), l.prec
		}
	}
	return s, "approximate"
}
