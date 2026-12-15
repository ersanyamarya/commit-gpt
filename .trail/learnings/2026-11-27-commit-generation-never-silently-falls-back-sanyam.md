---
title: "Commit generation never silently falls back between providers: Copilot is the default and OpenAI is an explicit opt-in"
author: Sanyam
date: 2026-11-27
branch: main
cost: { minutes: 6, tokens: 51543 }
id: l-fcae3763
scope: repo
status: active
src: agent
touches:
  - src/openai.ts
  - src/generate-commit.ts
  - src/select-model.ts
  - src/extension.ts
  - package.json
  - src/test/openai.test.ts
  - src/test/generate-commit.test.ts
  - tsconfig.json
---

## Decided
GitHub Copilot is the default provider. Users opt in to an OpenAI-compatible endpoint by setting the provider to openai. When openai is selected but the key or model is missing, or a request fails, show an error. Do not switch to Copilot.

## Tried and ruled out
"Use OpenAI if configured, otherwise fall back to Copilot." It silently sends the staged diff to a provider the user did not expect and hides a broken configuration.

## Watch out
Any new provider must follow the same rule: no automatic fallback. The API key lives in VS Code SecretStorage, never in settings.

In the code:
- Setting `commit-gpt.provider` ("copilot" default | "openai"), read in `generateCommit` in src/generate-commit.ts, which picks `copilotBackend` or `openAIBackend`.
- `openAIBackend` returns undefined after showing an error when the key or model is missing.
- Key command: `commit-gpt.setOpenAIApiKey` in src/openai.ts.
- Test: "should not fall back to Copilot when the OpenAI provider is missing its key" in src/test/generate-commit.test.ts.
