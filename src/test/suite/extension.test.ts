import assert from "node:assert/strict";
import { suite, test } from "mocha";

// You can import and use all API from the 'vscode' module
// as well as import your extension to test it
// biome-ignore lint/correctness/noUndeclaredDependencies: the extension host provides `vscode` at runtime; @types/vscode types it
import * as vscode from "vscode";

// import * as myExtension from '../../extension';

suite("Extension Test Suite", () => {
	vscode.window.showInformationMessage("Start all tests.");

	test("Sample test", () => {
		assert.strictEqual(-1, [1, 2, 3].indexOf(5));
		assert.strictEqual(-1, [1, 2, 3].indexOf(0));
	});
});
