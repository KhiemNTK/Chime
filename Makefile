.DEFAULT_GOAL := help

NPM ?= npm

ifeq ($(OS),Windows_NT)
SHELL := cmd.exe
.SHELLFLAGS := /d /c
endif

.PHONY: help install dev start backend frontend build check test test-ui benchmark

help:
	@echo Chime development commands - run from the repository root
	@echo   make install    Install locked root, backend and frontend dependencies
	@echo   make dev        Run both development servers with Ctrl+C cleanup
	@echo   make start      Alias for make dev
	@echo   make backend    Run the backend development watcher
	@echo   make frontend   Run the Vite development server
	@echo   make build      Build backend and frontend
	@echo   make check      Type-check both packages and lint frontend
	@echo   make test       Run backend tests with optional replica-set integration
	@echo   make test-ui    Run timeline browser tests and performance samples
	@echo   make benchmark  Run only the timeline benchmark

install:
	$(NPM) ci
	$(NPM) --prefix backend ci
	$(NPM) --prefix frontend ci

dev:
	$(NPM) run dev

start: dev

backend:
	$(NPM) run dev:backend

frontend:
	$(NPM) run dev:frontend

build:
	$(NPM) --prefix backend run build
	$(NPM) --prefix frontend run build

check:
	$(NPM) --prefix backend run type-check
	$(NPM) --prefix frontend run type-check
	$(NPM) --prefix frontend run lint

test:
	$(NPM) --prefix backend test

test-ui:
	$(NPM) --prefix frontend run test:timeline

benchmark:
	$(NPM) --prefix frontend run benchmark:timeline
