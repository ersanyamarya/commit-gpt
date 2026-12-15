---
title: "TypeScript held at 6.0.3, and tests stub the real vscode module"
author: Sanyam
date: 2026-12-14
branch: follow-ups
id: l-213dd7cb
scope: repo
status: active
src: agent
touches:
  - package.json
  - tsconfig.json
  - src/test/suite/index.ts
---

TypeScript 7.0.2 was tried and dropped: its npm package ships only the native tsc (node_modules/typescript/lib has tsc.js and getExePath.js, no compiler API), so ts-loader in webpack.config.mjs crashes in findConfigFile ("Cannot read properties of undefined (reading fileExists)"). tsc itself passed. Typescript stays ~6.0.3 (the gentlemans-stack catalog version) until ts-loader works with TS 7 or the bundler stops using ts-loader.

TypeScript 6 changed two defaults this repo relied on. `types` now defaults to [], so tsconfig.json lists "node". And esModuleInterop is always on, so `import * as vscode from "vscode"` compiles to an __importStar copy with getters: `sinon.stub(vscode, "window")` in a test then stubs the copy and the extension still reads the real module. src/test/generate-commit.test.ts therefore uses `import vscode = require("vscode")`; callable modules (node:assert/strict, mocha) use default imports.

Biome safe fix noGlobalDirnameFilename rewrites __dirname to import.meta.dirname, which is invalid in the CommonJS that tsc emits for the tests; src/test/run-test.ts and src/test/suite/index.ts keep __dirname with a biome-ignore, and the webpack config became ESM (webpack.config.mjs) instead.
