// biome-ignore lint/correctness/noUndeclaredDependencies: the extension host provides `vscode` at runtime; @types/vscode types it
import * as vscode from "vscode";
import { cancelGeneration, generateCommit } from "./generate-commit";
import { initSecrets, setOpenAIApiKey } from "./openai";
import { selectModel } from "./select-model";

export function activate(context: vscode.ExtensionContext) {
	console.info('Congratulations, your extension "commit-gpt" is now active!');

	const disposableGenerateCommit = vscode.commands.registerCommand("commit-gpt.generateCommit", generateCommit);
	const disposableSelectModel = vscode.commands.registerCommand("commit-gpt.selectModel", selectModel);

	const disposableRegenerateCommit = vscode.commands.registerCommand(
		"commit-gpt.regenerateCommit",
		async (sourceControl?: { rootUri?: vscode.Uri }) => {
			const hint = await vscode.window.showInputBox({
				title: "Commit GPT: Regenerate with Hint",
				prompt: "Tell Commit GPT what to change (press Enter with no text to just regenerate)",
				placeHolder: "e.g. make it shorter, mention ABC-123, focus on the API change",
				ignoreFocusOut: true,
			});
			if (hint === undefined) {
				return;
			}
			return generateCommit(sourceControl, { hint });
		}
	);

	const disposableCancel = vscode.commands.registerCommand("commit-gpt.cancelGeneration", cancelGeneration);

	initSecrets(context.secrets);
	context.subscriptions.push(vscode.commands.registerCommand("commit-gpt.setOpenAIApiKey", setOpenAIApiKey));

	context.subscriptions.push(disposableCancel);
	context.subscriptions.push(disposableGenerateCommit);
	context.subscriptions.push(disposableRegenerateCommit);
	context.subscriptions.push(disposableSelectModel);
}

export function deactivate() {
	console.log("----------------> deactivate <----------------");
}
