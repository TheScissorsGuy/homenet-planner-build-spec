# Cross-builds the agent: static binaries (CGO off) for Linux and Windows on amd64 and arm64.
VERSION ?= 0.1.0
LDFLAGS := -s -w -X github.com/homenet/agent/internal/protocol.Version=$(VERSION)
TARGETS := linux/amd64 linux/arm64 windows/amd64 windows/arm64

.PHONY: all test vet clean
all: $(TARGETS)

$(TARGETS):
	@mkdir -p dist
	CGO_ENABLED=0 GOOS=$(word 1,$(subst /, ,$@)) GOARCH=$(word 2,$(subst /, ,$@)) \
		go build -trimpath -ldflags "$(LDFLAGS)" \
		-o dist/homenet-agent-$(word 1,$(subst /, ,$@))-$(word 2,$(subst /, ,$@))$(if $(findstring windows,$@),.exe,) ./cmd/homenet-agent

test:
	go test ./...

vet:
	go vet ./...
	GOOS=windows go vet ./...

clean:
	rm -rf dist
