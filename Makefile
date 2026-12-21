EMBER_DIR ?= ../ember-v1

.PHONY: core test
# Refresh both inputs together from the same Ember checkout. Ordinary package
# builds consume the checked-in inputs and need neither Rust nor Docker.
core:
	$(MAKE) -C "$(EMBER_DIR)/edge/sdk/go" wasm
	node refresh.mjs "$(EMBER_DIR)"

test:
	npm test
	npm run test:next
