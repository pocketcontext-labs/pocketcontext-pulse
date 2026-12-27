# build-tags.txt lists the SQLite features and the tailscale.com features the tunnel omits.
TAGS := $(shell cat build-tags.txt)
VERSION ?= $(shell git describe --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X github.com/pocketcontext-labs/pocketcontext-pulse/internal/buildinfo.Version=$(VERSION)
GOBUILD := go build -trimpath -tags $(TAGS) -ldflags "$(LDFLAGS)"

.PHONY: ui ui-install ext ext-install dev dev-watch dev-public build build-fast drop-build test
ui-install:
	cd ui && pnpm install --frozen-lockfile
ui:
	@if [ ! -f ui/node_modules/.modules.yaml ] || [ ui/package.json -nt ui/node_modules/.modules.yaml ]; then \
		(cd ui && pnpm install); \
	fi
	cd ui && pnpm build
ext-install:
	cd extension && pnpm install
ext:
	@if [ ! -f extension/node_modules/.modules.yaml ] || [ extension/package.json -nt extension/node_modules/.modules.yaml ]; then \
		(cd extension && pnpm install); \
	fi
	cd extension && pnpm build
dev:
	node scripts/dev.mjs --db "$(DB)"
dev-watch:
	node scripts/dev.mjs --db "$(DB)" --watch-go
dev-public:
	node scripts/dev.mjs --db "$(DB)" --public-domain "$(PUBLIC_DOMAIN)" --watch-go $(if $(DEV_HTTP_ADDRESS),--dev-http-address "$(DEV_HTTP_ADDRESS)",)
build:
	CGO_ENABLED=1 $(GOBUILD) -o bin/pocketcontext-pulse ./cmd/pocketcontext-pulse
build-fast:
	CGO_ENABLED=1 go build -trimpath -tags $(TAGS) -o bin/pocketcontext-pulse ./cmd/pocketcontext-pulse
drop-build:
	bash drop/build.sh --dev
test:
	CGO_ENABLED=1 go test -tags $(TAGS) ./...
	CGO_ENABLED=1 go test -tags "$(TAGS),pulse_drop" ./internal/dropsupervisor ./internal/appconfig ./internal/pulseruntime
	cd extension && pnpm test
