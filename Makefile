GO ?= go
VERSION ?= dev
COMMIT ?= $(shell git rev-parse HEAD)
TAGS := $(shell cat build-tags.txt)
COMMAND := ./cmd/pocketcontext-pulse
BUILD_METADATA := -X pc-pulse/internal/appconfig.PulseVersion=$(VERSION) -X pc-pulse/internal/appconfig.PulseCommit=$(COMMIT)
CLI := ./pocketcontext-pulse
LINUX_AMD64 := ./pocketcontext-pulse-linux-amd64
AMD64_CC ?= gcc
CORE := github.com/pocketcontext-labs/pocketcontext-core
POCKETBASE := ganigeorgiev.com/pocketbase/pocketbase
export GOWORK := off

.PHONY: build build-linux-amd64 frontend check-deps check-artifacts test

build:
	CGO_ENABLED=1 $(GO) build -mod=readonly -trimpath -tags "$(TAGS)" -ldflags "$(BUILD_METADATA)" -o "$(CLI)" $(COMMAND)

build-linux-amd64:
	CGO_ENABLED=1 GOOS=linux GOARCH=amd64 CC="$(AMD64_CC)" $(GO) build -mod=readonly -trimpath -tags "$(TAGS),netgo" -ldflags "$(BUILD_METADATA) -s -w -extldflags=-static" -o "$(LINUX_AMD64)" $(COMMAND)

frontend:
	npm --prefix frontend ci
	npm --prefix frontend run build

check-deps:
	$(GO) mod verify
	$(GO) list -mod=readonly -m -f '{{.Path}} {{.Version}}{{with .Replace}} => {{.Path}}{{end}}' $(CORE) $(POCKETBASE) | awk '$$2 !~ /^v[0-9]+\.[0-9]+\.[0-9]+$$/ || NF != 2 { bad = 1 } END { exit bad || NR != 2 }'
	test -z "$$($(GO) list -mod=readonly -m -f '{{with .Replace}}{{.Path}}{{end}}' all | sed '/^$$/d')"
	diff -u "$$($(GO) list -mod=readonly -m -f '{{.Dir}}' $(CORE))/build-tags.txt" build-tags.txt

check-artifacts:
	test "$$($(CLI) version)" = "pocketcontext-pulse $(VERSION) ($(COMMIT))"
	$(GO) version -m "$(LINUX_AMD64)" | grep -Eq 'GOARCH=amd64'
	$(GO) version -m "$(LINUX_AMD64)" | grep -Eq 'GOOS=linux'
	file "$(LINUX_AMD64)" | grep -Eq 'x86-64.*statically linked'
	test "$$(wc -c < "$(LINUX_AMD64)")" -le 104857600

test:
	CGO_ENABLED=1 $(GO) test -mod=readonly -tags "$(TAGS)" ./...
	node --test frontend/tests/client.test.mjs tests/bundles.test.mjs
	PULSE_TEST_BINARY="$(abspath $(CLI))" node --test tests/foundation.test.mjs tests/prepared-polls.test.mjs
	PULSE_TEST_BINARY="$(abspath $(CLI))" node tests/pilot.mjs
