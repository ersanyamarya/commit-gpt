// biome-ignore lint/correctness/noUndeclaredDependencies: the extension host provides `vscode` at runtime; @types/vscode types it
import * as vscode from "vscode";

export function warnNoCopilotModels() {
	const getCopilot = "Get GitHub Copilot";
	return vscode.window
		.showWarningMessage(
			"Commit GPT: no Copilot chat models available. Make sure GitHub Copilot is installed and you are signed in.",
			getCopilot
		)
		.then((choice) =>
			choice === getCopilot ? vscode.commands.executeCommand("workbench.extensions.search", "GitHub.copilot-chat") : undefined
		);
}

// Many OpenAI-compatible endpoints can't list models, so the name is typed in.
async function selectOpenAIModel() {
	const current = vscode.workspace.getConfiguration().get<string>("commit-gpt.openai.model") || "";
	const model = await vscode.window.showInputBox({
		title: "Commit GPT: OpenAI Model",
		prompt: "Model name sent to the OpenAI-compatible endpoint",
		placeHolder: "e.g. gpt-4o-mini",
		value: current,
		ignoreFocusOut: true,
	});
	if (model === undefined) {
		return;
	}
	await vscode.workspace.getConfiguration().update("commit-gpt.openai.model", model.trim(), vscode.ConfigurationTarget.Global);
	vscode.window.setStatusBarMessage(`Commit GPT: using ${model.trim() || "no model"} (OpenAI)`, 4000);
}

export async function selectModel() {
	if (vscode.workspace.getConfiguration().get<string>("commit-gpt.provider") === "openai") {
		return selectOpenAIModel();
	}
	const models = await vscode.lm.selectChatModels({ vendor: "copilot" });
	if (models.length === 0) {
		return warnNoCopilotModels();
	}

	const current = vscode.workspace.getConfiguration().get<string>("commit-gpt.model") || "";
	const items = [
		{ label: "Automatic", description: "Use the first available Copilot model", family: "" },
		...models.map((model) => ({ label: model.name, description: model.family, family: model.family })),
	].map((item) => ({ ...item, detail: item.family === current ? "$(check) Currently selected" : undefined }));

	const picked = await vscode.window.showQuickPick(items, {
		title: "Commit GPT: Select Chat Model",
		placeHolder: "Choose the Copilot model used to write commit messages",
		matchOnDescription: true,
	});
	if (!picked) {
		return;
	}

	await vscode.workspace.getConfiguration().update("commit-gpt.model", picked.family, vscode.ConfigurationTarget.Global);
	vscode.window.setStatusBarMessage(
		picked.family ? `Commit GPT: using ${picked.label}` : "Commit GPT: using the first available model",
		4000
	);
}
