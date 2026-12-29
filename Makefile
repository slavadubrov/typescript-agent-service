.DEFAULT_GOAL := help
.PHONY: help setup format lint types scan test check demo db-up api worker db-down

help: ## List the targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-z-]+:.*## / {printf "  %-8s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

setup: ## Install the packages that pnpm-lock.yaml names
	pnpm install --frozen-lockfile

# ---- Checks -------------------------------------------------------------------

format: ## Fix formatting, import order and simple lint findings
	pnpm format

lint: ## Check formatting, import order and lint rules with Biome
	pnpm lint

types: ## Check the types with tsc
	pnpm typecheck

scan: ## Look for known security problems in the locked packages
	pnpm audit

test: ## Run the tests; four of them need Postgres and DATABASE_URL
	pnpm test

check: lint types scan test ## All four checks; run it before a commit

# ---- Run it --------------------------------------------------------------------

demo: ## One chat and one sweep, offline, with a scripted model
	pnpm demo

db-up: ## Start Postgres in Docker and create the table
	pnpm db:up
	pnpm db:push

api: ## Start the API on port 8080; it reads .env
	pnpm dev:api

worker: ## Start the worker; it reads .env
	pnpm dev:worker

db-down: ## Stop Postgres and delete its data
	pnpm db:down
