EMBER_DIR ?= ../ember-v1
IMAGE := ember-nextjs-builder:1.100.1
RUN = docker run --rm -v "$(abspath $(EMBER_DIR)):/sdk/ember:ro" -v "$(CURDIR)/native:/sdk/native" \
	-v ember-cargo:/usr/local/cargo/registry -v ember-nextjs-target:/target -e CARGO_TARGET_DIR=/target \
	-w /sdk/native $(IMAGE)

.PHONY: builder lock native test
builder:
	docker build -t $(IMAGE) - < native/Dockerfile

lock: builder
	$(RUN) sh -ec 'cargo generate-lockfile && chown $(shell id -u):$(shell id -g) Cargo.lock'

native: builder
	$(RUN) cargo build --locked --release --target x86_64-unknown-linux-gnu --target aarch64-unknown-linux-gnu -j 10
	$(RUN) cat /target/x86_64-unknown-linux-gnu/release/libember_nextjs.so > native/linux-x64.node
	$(RUN) cat /target/aarch64-unknown-linux-gnu/release/libember_nextjs.so > native/linux-arm64.node

test:
	npm test
	npm run test:next
