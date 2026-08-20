# Deployment helpers. Run from anywhere: make -C webapp/deploy <target>
#
# The compose files live next to this Makefile; .env is read from here too.

COMPOSE := docker compose -f docker-compose.yml --env-file .env
TRAEFIK := docker compose -f docker-compose.traefik.yml --env-file .env -p traefik

.PHONY: help check traefik up build deploy down logs ps hash-password

help:
	@echo "check          verify .env exists and the compose files parse"
	@echo "traefik        bring up a standalone Traefik (hosts without one)"
	@echo "build          build the image from source on this host"
	@echo "up             start the dashboard (building if needed)"
	@echo "deploy         pull the published image and restart (the CI path)"
	@echo "down           stop the dashboard"
	@echo "logs           follow the dashboard's logs"
	@echo "hash-password  generate an AUTH_PASSWORD_HASH value"

check:
	@test -f .env || (echo "❌ webapp/deploy/.env missing — cp .env.example .env and fill it in" && exit 1)
	@$(COMPOSE) config >/dev/null && echo "✅ .env present, compose files valid"

traefik: check
	$(TRAEFIK) up -d

build: check
	$(COMPOSE) build

up: check
	$(COMPOSE) up -d

# Nothing is compiled on the host: CI already built and published the image, so
# a deploy is a layer pull. IMAGE_TAG selects the release.
deploy: check
	$(COMPOSE) pull webapp
	$(COMPOSE) up -d --no-build
	@echo "✅ deployed $(if $(IMAGE_TAG),$(IMAGE_TAG),latest)"

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f webapp

ps:
	$(COMPOSE) ps

hash-password:
	@cd ../.. && bun run webapp/src/hash-password.ts
