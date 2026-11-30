# =============================================================================
# httpdog house: develop, check and deploy (two Cloudflare Workers and one D1 database)
#
#   make                                       list every target
#   make setup DEPLOY_ENV=deploy.local.env     the whole first deployment to Cloudflare
#   make deploy DEPLOY_ENV=deploy.local.env    every deployment after that
#
#   UI Worker       the pages and their API, built by Nuxt         wrangler.jsonc
#   ingest Worker   receives httpdog's alerts and verifies them    ingest/wrangler.jsonc
#
# Those two files are committed and hold example values. What is yours (the database id and the
# two hostnames of the deployment) is in the deployment's file, deploy.local.env or
# deploy.<name>.env, which is not committed; the targets that reach Cloudflare put it into
# generated configs (scripts/deploy-config.ts). Without the two hostnames none of them goes on: a
# deployment is never served from workers.dev.
#
# These are shortcuts for bun and wrangler commands. Everything is built on this machine and
# uploaded with wrangler; Cloudflare builds nothing and does not read the Git repository.
#
# wrangler commands here always name their config file (-c). After a build, wrangler run without
# one follows .wrangler/deploy/config.json to the config Nitro generated; that is what the UI's
# deploy wants and nothing else does.
# =============================================================================

SHELL    := /bin/bash
BUN      := bun
WRANGLER := bunx wrangler

# The database's binding in both wrangler.jsonc files. wrangler finds the database by it, so the
# commands below do not depend on what a deployment names its database
DB            := DB
UI_CONFIG     := wrangler.jsonc
INGEST_CONFIG := ingest/wrangler.jsonc
# Your values, and the two configs generated from them: the real names and the real database.
# Everything that reaches Cloudflare reads those, never the two files above.
# One file is one deployment, and every target that reaches one is told which; none picks it for you:
#   make <target> DEPLOY_ENV=deploy.local.env       the first deployment
#   make <target> DEPLOY_ENV=deploy.<name>.env      another one: its Workers and database end in -<name>
export DEPLOY_ENV
# The target asked for, so that a missing DEPLOY_ENV is answered with the whole line to type
export MAKE_GOAL := $(firstword $(MAKECMDGOALS))
UI_DEPLOY     := wrangler.deploy.json
INGEST_DEPLOY := ingest/wrangler.deploy.json
DEPLOY_CONFIG := $(BUN) scripts/deploy-config.ts

# Ports: nuxt dev, the ingest Worker, and the built UI under wrangler (make preview)
PORT         ?= 3000
INGEST_PORT  ?= 8788
PREVIEW_PORT ?= 8787

# Both Workers keep their local state (the local D1 database) in one place, so they share it
STATE := .wrangler/state

.DEFAULT_GOAL := help

.PHONY: help
help: ## List every target
	@awk 'BEGIN {FS = ":.*##"} /^[a-zA-Z0-9_-]+:.*##/ {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2} /^##@/ {printf "\n\033[1m%s\033[0m\n", substr($$0, 5)}' $(MAKEFILE_LIST)

##@ Deploy to Cloudflare: each target needs DEPLOY_ENV=<the deployment's file>

# setup is safe to run again: each step looks at what is there and does only what is missing
# (scripts/setup.ts). A file that is not there yet is written from deploy.local.env.example
.PHONY: setup deploy entry notify-test
setup: install ## The first time: log in, create the database, upload both Workers, set their key, make an admin
	@$(BUN) scripts/setup.ts

# deploy-config first: a missing or wrong DEPLOY_ENV stops it before the checks take their time
deploy: deploy-config check db-migrate notify-queue deploy-ingest deploy-ui ## Every time after: check, update the tables, upload both Workers

# The two hostnames alone answer "not found". These are the addresses that do not
entry: ## Show the two addresses: to sign in at, and for httpdog to send to
	@$(DEPLOY_CONFIG) entry

# One alert, signed with a key's secret, to the deployed receiver: through the whole way an alert
# goes, the email included when notifications are on. It is stored like any other
notify-test: ## Send one test alert to the deployed receiver: make notify-test DEPLOY_ENV=... SECRET=... INSTANCE=web-01
	@[ -n "$(SECRET)" ] && [ -n "$(INSTANCE)" ] || { echo "usage: make notify-test DEPLOY_ENV=<file> SECRET=<a key's secret> INSTANCE=<a name the key lists>"; exit 1; }
	@url=$$($(DEPLOY_CONFIG) receiver-url) || exit 1; \
	  HTTPDOG_WEBHOOK_SECRET='$(SECRET)' $(BUN) scripts/send-test-alert.ts "$$url" '$(INSTANCE)' notify-test
	@echo "  With email notifications on, an email should arrive within seconds. If none does, \`make tail-ui DEPLOY_ENV=$(DEPLOY_ENV)\` says why."

##@ Local development

.PHONY: install dev-init dev dev-ui dev-ingest admin-local test-alert preview
install: ## Install packages exactly as bun.lock lists them
	$(BUN) install --frozen-lockfile

dev-init: ## Once per checkout: local secrets (.dev.vars) and the local database
	@if [ -f .dev.vars ]; then echo ".dev.vars exists, keeping it"; else \
	  printf 'SECRETS_KEY=%s\nINGEST_URL=http://localhost:$(INGEST_PORT)/alerts\n' "$$(openssl rand -base64 32)" > .dev.vars; \
	  echo "wrote .dev.vars"; fi
	@# the ingest Worker must decrypt what the UI encrypted: the same key, always
	@grep '^SECRETS_KEY=' .dev.vars > ingest/.dev.vars
	$(WRANGLER) d1 migrations apply $(DB) --local -c $(UI_CONFIG)
	@echo
	@echo "  next: make admin-local NAME=<you>, then make dev"

dev: ## Both Workers: the UI on http://localhost:3000, the receiver on http://localhost:8788
	@trap 'kill 0' INT TERM EXIT; \
	$(BUN) run dev --port $(PORT) & \
	$(WRANGLER) dev -c $(INGEST_CONFIG) --port $(INGEST_PORT) --persist-to $(STATE) & \
	wait

dev-ui: ## Only the UI (change the port with PORT=)
	$(BUN) run dev --port $(PORT)

dev-ingest: ## Only the receiver (change the port with INGEST_PORT=)
	$(WRANGLER) dev -c $(INGEST_CONFIG) --port $(INGEST_PORT) --persist-to $(STATE)

admin-local: ## Create or reset an admin in the local database: make admin-local NAME=you
	@[ -n "$(NAME)" ] || { echo "usage: make admin-local NAME=<username>"; exit 1; }
	$(BUN) scripts/create-admin.ts $(NAME) --local

test-alert: ## Send one signed test alert to the local receiver: make test-alert SECRET=... INSTANCE=web-01
	@[ -n "$(SECRET)" ] && [ -n "$(INSTANCE)" ] || { echo "usage: make test-alert SECRET=<a key's secret> INSTANCE=<name>"; exit 1; }
	@HTTPDOG_WEBHOOK_SECRET='$(SECRET)' $(BUN) scripts/send-test-alert.ts http://localhost:$(INGEST_PORT)/alerts $(INSTANCE)

preview: build ## Build the UI, then run it the way Cloudflare will (http://localhost:8787)
	$(WRANGLER) dev --port $(PREVIEW_PORT) --persist-to $(STATE)

##@ Checks

FUZZ_RUNS ?= 20000

.PHONY: typecheck test check fuzz audit build dry-run
typecheck: ## Type-check the app, its API and the ingest Worker
	$(BUN) run typecheck

test: ## Unit tests: signatures, encryption, passwords, patterns, the ingest Worker against the real schema, setup
	$(BUN) test

check: typecheck test ## Everything above; run it before a deploy

# `make test` already runs test/fuzz.test.ts with 200 inputs per property. This looks much longer.
# A failure prints a seed: FUZZ_SEED=<seed> make fuzz runs exactly that again
fuzz: ## Fuzz for longer: FUZZ_RUNS inputs per property (default 20000)
	FUZZ_RUNS=$(FUZZ_RUNS) $(BUN) test test/fuzz.test.ts --timeout 3600000

audit: ## Look for known vulnerabilities in the packages (build tools included; they are not deployed)
	$(BUN) audit

build: ## Build the UI Worker into .output
	$(BUN) run build

dry-run: build ## Bundle both Workers and check both configs without uploading anything
	$(WRANGLER) deploy --dry-run -c $(INGEST_CONFIG)
	$(WRANGLER) deploy --dry-run

##@ Cloudflare, one step at a time (setup does these for you), with DEPLOY_ENV but for login and whoami

.PHONY: login whoami db-create check-config deploy-config db-migrate notify-queue secrets admin
login: ## Log in to Cloudflare (opens the browser)
	$(WRANGLER) login

whoami: ## Show which Cloudflare account is logged in
	$(WRANGLER) whoami

# --update-config=false: wrangler would otherwise offer to write the id into wrangler.jsonc, which is committed
db-create: ## Create the D1 database; put the id it prints in the deployment's file
	@name=$$($(DEPLOY_CONFIG) database-name) || exit 1; \
	  [ -f $(DEPLOY_ENV) ] || { cp deploy.local.env.example $(DEPLOY_ENV); echo "wrote $(DEPLOY_ENV)"; }; \
	  $(WRANGLER) d1 create "$$name" --update-config=false
	@echo
	@echo "  Put that database_id in $(DEPLOY_ENV) as DATABASE_ID. That file is not committed;"
	@echo "  leave the example id in $(UI_CONFIG) and $(INGEST_CONFIG) as it is."

check-config: ## Stop unless the deployment's file is usable and the committed configs are still examples
	@$(DEPLOY_CONFIG) check

deploy-config: ## Write both Workers' real configs (wrangler.deploy.json) from the deployment's file
	@$(DEPLOY_CONFIG) configs

db-migrate: deploy-config ## Create or update the tables in the real database (migrations/)
	$(WRANGLER) d1 migrations apply $(DB) --remote -c $(INGEST_DEPLOY)

# With email notifications on, the receiver's config names their queue, and uploading the receiver
# fails until it exists. Does nothing with notifications off, or when the queue is there
notify-queue: deploy-config ## Create the queue of email notifications, if they are on and it is missing
	@$(BUN) scripts/setup.ts queue

# The key is generated here, handed to both Workers and kept nowhere else. Nobody needs to know it.
# Setting a new one makes the signing secrets already stored unreadable, hence the check.
secrets: deploy-config ## After the first deploy: give both Workers the same new SECRETS_KEY
	@if [ -z "$(FORCE)" ] && $(WRANGLER) secret list -c $(INGEST_DEPLOY) 2>/dev/null | grep -q SECRETS_KEY; then \
	  echo "SECRETS_KEY is already set. A new one makes every stored signing secret unreadable:"; \
	  echo "the keys would have to be created again. To do that anyway: make secrets FORCE=1 DEPLOY_ENV=$(DEPLOY_ENV)"; exit 1; fi
	@KEY=$$(openssl rand -base64 32); \
	printf '%s' "$$KEY" | $(WRANGLER) secret put SECRETS_KEY -c $(INGEST_DEPLOY) && \
	printf '%s' "$$KEY" | $(WRANGLER) secret put SECRETS_KEY -c $(UI_DEPLOY)

admin: deploy-config ## Create or reset an admin in the real database: make admin DEPLOY_ENV=... NAME=you
	@[ -n "$(NAME)" ] || { echo "usage: make admin DEPLOY_ENV=<file> NAME=<username>"; exit 1; }
	$(BUN) scripts/create-admin.ts $(NAME) --remote

.PHONY: deploy-ingest deploy-ui tail-ingest tail-ui
deploy-ingest: deploy-config ## Upload only the receiver
	$(WRANGLER) deploy -c $(INGEST_DEPLOY)

# The build writes .output/server/wrangler.json from $(UI_CONFIG); your values go into that copy
deploy-ui: deploy-config build ## Build and upload only the UI
	@$(DEPLOY_CONFIG) ui
	$(WRANGLER) deploy

tail-ingest: deploy-config ## Follow the receiver's live log
	$(WRANGLER) tail -c $(INGEST_DEPLOY)

tail-ui: deploy-config ## Follow the UI Worker's live log (the audit lines are here)
	$(WRANGLER) tail -c $(UI_DEPLOY)

##@ Clean up

.PHONY: clean reset-local-db
clean: ## Delete build output and caches (node_modules and the local database stay)
	rm -rf .output .nuxt .data dist node_modules/.cache/nuxt .wrangler/deploy .wrangler/tmp ingest/.wrangler $(UI_DEPLOY) $(INGEST_DEPLOY)

reset-local-db: ## Delete the local database and everything in it, then create it again empty
	rm -rf $(STATE)
	$(WRANGLER) d1 migrations apply $(DB) --local -c $(UI_CONFIG)
