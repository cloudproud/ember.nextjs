.PHONY: build sdk lint test package
build:
	npm run build

SDK_VERSION := $(shell node -p 'require("./package.json").config.emberNodeVersion')
SDK_DIR := node_modules/@cloudproud/ember-nodejs
SDK_ARCHIVE := cloudproud-ember-nodejs-$(SDK_VERSION).tgz

# Fetch a private release only at build time, never from a deployed service.
# NODE_SDK accepts a local npm pack archive for testing before a Node SDK release.
sdk:
	@set -eu; \
	  if [ -z "$(NODE_SDK)" ] && [ -f "$(SDK_DIR)/.installed-$(SDK_VERSION)" ]; then exit 0; fi; \
	  mkdir -p node_modules/@cloudproud; tmp=$$(mktemp -d node_modules/.sdk.XXXXXX); trap 'rm -rf "$$tmp"' EXIT; \
	  archive="$(NODE_SDK)"; \
	  if [ -z "$$archive" ]; then \
	    gh release download "v$(SDK_VERSION)" --repo cloudproud/ember.nodejs --pattern "$(SDK_ARCHIVE)" --dir "$$tmp"; \
	    archive="$$tmp/$(SDK_ARCHIVE)"; \
	  fi; \
	  tar -xzf "$$archive" -C "$$tmp"; \
	  node -e 'const p=require("./"+process.argv[1]+"/package/package.json"); if(p.name!=="@cloudproud/ember-nodejs" || p.version!=="$(SDK_VERSION)") throw Error("Expected @cloudproud/ember-nodejs@$(SDK_VERSION)")' "$$tmp"; \
	  if [ -z "$(NODE_SDK)" ]; then touch "$$tmp/package/.installed-$(SDK_VERSION)"; fi; \
	  rm -rf "$(SDK_DIR)"; mv "$$tmp/package" "$(SDK_DIR)"

lint: sdk
	node_modules/.bin/tsc --noEmit

test: build
	node --test test/*.test.mjs
	node --test test/next.mjs

package: build
	@if [ "$$GITHUB_REF_TYPE" = tag ]; then test "$$GITHUB_REF_NAME" = "v$$(node -p 'require("./package.json").version')"; fi
	npm pack --ignore-scripts
