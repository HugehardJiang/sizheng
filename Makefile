.PHONY: pack web build test test-race clean

BINARY := sizheng
PACK_BIN := sizheng-pack

pack:
	go run ./cmd/sizheng-pack --mayuan F:/Projects/mayuan --xigai F:/Projects/xigai --out ./data/built

web:
	cd web && npm.cmd run build

build: pack
	go build -trimpath -ldflags="-s -w" -o bin/$(BINARY) ./cmd/sizheng

test:
	go test ./...

test-race:
	go test -race ./...

clean:
	rm -rf bin data/built
