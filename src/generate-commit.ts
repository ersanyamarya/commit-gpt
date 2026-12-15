import * as cp from "node:child_process";
import * as path from "node:path";
// biome-ignore lint/correctness/noUndeclaredDependencies: the extension host provides `vscode` at runtime; @types/vscode types it
import * as vscode from "vscode";
import { estimateTokens, getOpenAIApiKey, readOpenAISettings, requiresApiKey, streamOpenAIChat } from "./openai";
import { warnNoCopilotModels } from "./select-model";

// Minimal slice of the built-in vscode.git extension API that this extension uses.
type GitRepository = {
	inputBox: { value: string };
	rootUri: vscode.Uri;
};

type GitAPI = {
	getRepository: (uri: vscode.Uri) => GitRepository | null;
	repositories: GitRepository[];
};

// Lockfiles, binaries, and generated/schema files are left out of the diff sent to the model.
const EXCLUDED_EXTENSION = /\.(?:jpe?g|png|gif|svg|lock|tfstate|backup)$/iu;
const EXCLUDED_BASENAME = /^(?:package-lock\.json|schema\.graphql|schema\.json|types|gql\..*|\.flutter.*|.*\.lock\.hcl)$/iu;
// A reply wrapped in one Markdown code fence, and, while streaming, the opening fence alone.
const CODE_FENCE = /^```[\w-]*\n(?<body>[\s\S]*?)\n```$/u;
const OPENING_FENCE = /^\s*```[\w-]*\n?/u;

// Leave headroom below the model's input limit for the response and message framing.
const INPUT_TOKEN_BUDGET_RATIO = 0.9;

export function isExcludedFile(file: string) {
	return EXCLUDED_EXTENSION.test(file) || EXCLUDED_BASENAME.test(path.posix.basename(file));
}

export function stripCodeFences(text: string) {
	const trimmed = text.trim();
	return (CODE_FENCE.exec(trimmed)?.groups?.body ?? trimmed).trim();
}

export type PromptOptions = {
	customPrompt?: string;
	hint?: string;
	style?: string;
};

// While streaming, a wrapping fence has no closing line yet, so drop just the opener.
function stripOpeningFence(text: string) {
	return text.replace(OPENING_FENCE, "");
}

// Only one generation runs at a time: starting a new one cancels the previous.
let currentRun: vscode.CancellationTokenSource | undefined;

// Drives which SCM title button shows: Generate when idle, Cancel while a run is in flight.
function setGenerating(generating: boolean) {
	Promise.resolve(vscode.commands.executeCommand("setContext", "commit-gpt.generating", generating)).catch(() => undefined);
}

export function cancelGeneration() {
	currentRun?.cancel();
}

export async function generateCommit(sourceControl?: { rootUri?: vscode.Uri }, options: { hint?: string } = {}) {
	currentRun?.cancel();
	const run = new vscode.CancellationTokenSource();
	currentRun = run;
	const { token } = run;
	setGenerating(true);

	let report: (message: string) => void = () => undefined;

	const work = (async () => {
		try {
			const repository = await resolveRepository(sourceControl);
			if (!repository) {
				vscode.window.showWarningMessage("Commit GPT: no git repository found in the workspace.");
				return;
			}
			const cwd = repository.rootUri.fsPath;

			// Invoked from the Command Palette, the result would land in a view the user can't see.
			if (!sourceControl) {
				await Promise.resolve(vscode.commands.executeCommand("workbench.view.scm")).catch(() => undefined);
			}

			report("Reading staged changes…");
			const diff = await readStagedDiff(cwd);
			if (diff === undefined) {
				return;
			}

			const config = vscode.workspace.getConfiguration();
			const promptOptions: PromptOptions = {
				style: config.get<string>("commit-gpt.style"),
				customPrompt: config.get<string>("commit-gpt.customPrompt"),
				hint: options.hint?.trim(),
			};

			const backend =
				config.get<string>("commit-gpt.provider") === "openai"
					? await openAIBackend(config, token)
					: await copilotBackend(config, token);
			if (!backend) {
				return;
			}
			report(`Asking ${backend.name}…`);

			const { prompt, truncated } = await fitPrompt(backend, diff, promptOptions);
			if (truncated) {
				vscode.window.showWarningMessage("Commit GPT: the staged diff was too large for the model and was truncated.");
			}

			report("Writing commit message…");
			await writeMessage(repository, backend.stream(prompt), run);
		} catch (error) {
			vscode.window.showErrorMessage(`Commit GPT: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			if (currentRun === run) {
				currentRun = undefined;
				setGenerating(false);
			}
			run.dispose();
		}
	})();

	// Two indicators: a bar in the Source Control view next to the message box, and a notification at the
	// bottom right with a Cancel button. Both end when the run does.
	await Promise.all([
		vscode.window.withProgress({ location: vscode.ProgressLocation.SourceControl }, () => work),
		vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: "Commit GPT", cancellable: true },
			async (progress, notificationToken) => {
				report = (message) => progress.report({ message });
				notificationToken.onCancellationRequested(() => run.cancel());
				await work;
			}
		),
	]);
}

// Streams the reply into the input box as the model responds. On failure the previous message comes back, so no
// half-written message is left behind.
async function writeMessage(repository: GitRepository, fragments: AsyncIterable<string>, run: vscode.CancellationTokenSource) {
	const previousMessage = repository.inputBox.value;
	try {
		let responseText = "";
		for await (const fragment of fragments) {
			responseText += fragment;
			repository.inputBox.value = stripCodeFences(stripOpeningFence(responseText));
		}
		repository.inputBox.value = stripCodeFences(responseText);
	} catch (err) {
		// Cancelled by a newer run: that run owns the input box now.
		if (run.token.isCancellationRequested) {
			if (currentRun === run) {
				repository.inputBox.value = previousMessage;
			}
			return;
		}
		repository.inputBox.value = previousMessage;
		if (err instanceof vscode.LanguageModelError) {
			vscode.window.showErrorMessage(`Commit GPT: ${err.message}`);
			return;
		}
		throw err;
	}
}

// The staged diff, or undefined when nothing is staged.
async function readStagedDiff(cwd: string) {
	const stagedFiles = (await execGit(["diff", "--cached", "--name-only", "-z"], cwd)).split("\0").filter(Boolean);
	if (stagedFiles.length === 0) {
		await reportNothingStaged(cwd);
		return;
	}
	// Skip lockfiles/generated files, unless that's all there is (e.g. a dependency bump).
	const relevantFiles = stagedFiles.filter((file) => !isExcludedFile(file));
	return execGit(["diff", "--cached", "--", ...(relevantFiles.length > 0 ? relevantFiles : stagedFiles)], cwd);
}

// Nothing staged: say why and stop. Staging is left to the user.
async function reportNothingStaged(cwd: string) {
	const hasChanges = (await execGit(["status", "--porcelain", "-z"], cwd).catch(() => "")).length > 0;
	vscode.window.showInformationMessage(
		hasChanges
			? "Commit GPT: nothing is staged. Your changes are unstaged, so stage them first."
			: "Commit GPT: there are no changes to commit."
	);
}

// Prefer the repo whose SCM title button was clicked, then the repo of the active editor,
// then the repo of the first workspace folder, then whichever repo git reports first.
async function resolveRepository(sourceControl?: { rootUri?: vscode.Uri }) {
	const gitExtension = vscode.extensions.getExtension("vscode.git");
	if (!gitExtension) {
		return;
	}
	const git: GitAPI = (gitExtension.isActive ? gitExtension.exports : await gitExtension.activate()).getAPI(1);

	const candidates = [
		sourceControl?.rootUri,
		vscode.window.activeTextEditor?.document.uri,
		vscode.workspace.workspaceFolders?.[0]?.uri,
	];
	for (const uri of candidates) {
		const repository = uri && git.getRepository(uri);
		if (repository) {
			return repository;
		}
	}
	return git.repositories[0];
}

// One text-generation backend (Copilot or an OpenAI-compatible endpoint).
type Backend = {
	countTokens: (text: string) => Promise<number>;
	maxInputTokens: number;
	name: string;
	stream: (prompt: string) => AsyncIterable<string>;
};

async function copilotBackend(config: vscode.WorkspaceConfiguration, token: vscode.CancellationToken) {
	const configuredFamily = config.get<string>("commit-gpt.model");
	let models = configuredFamily ? await vscode.lm.selectChatModels({ vendor: "copilot", family: configuredFamily }) : [];
	if (models.length === 0) {
		models = await vscode.lm.selectChatModels({ vendor: "copilot" });
	}
	if (models.length === 0) {
		warnNoCopilotModels();
		return;
	}
	const [model] = models;
	const backend: Backend = {
		name: model.name,
		maxInputTokens: model.maxInputTokens,
		countTokens: (text) => Promise.resolve(model.countTokens(text, token)),
		async *stream(prompt) {
			const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)], {}, token);
			yield* response.text;
		},
	};
	return backend;
}

// No fallback to Copilot: if OpenAI is selected but incomplete, say what is missing.
async function openAIBackend(config: vscode.WorkspaceConfiguration, token: vscode.CancellationToken) {
	const { baseUrl, model, maxInputTokens } = readOpenAISettings(config);
	const apiKey = await getOpenAIApiKey();

	const missing = [!model && "a model (commit-gpt.openai.model)", !apiKey && requiresApiKey(baseUrl) && "an API key"].filter(
		Boolean
	);
	if (missing.length > 0) {
		const setKey = "Set API Key";
		const openSettings = "Open Settings";
		const choice = await vscode.window.showErrorMessage(
			`Commit GPT: the OpenAI provider needs ${missing.join(" and ")}.`,
			setKey,
			openSettings
		);
		if (choice === setKey) {
			await vscode.commands.executeCommand("commit-gpt.setOpenAIApiKey");
		} else if (choice === openSettings) {
			await vscode.commands.executeCommand("workbench.action.openSettings", "commit-gpt.openai");
		}
		return;
	}

	const settings = { baseUrl, model, apiKey };
	const backend: Backend = {
		name: model,
		maxInputTokens,
		countTokens: async (text) => estimateTokens(text),
		stream: (prompt) => streamOpenAIChat(settings, prompt, token),
	};
	return backend;
}

async function fitPrompt(backend: Backend, diff: string, options: PromptOptions) {
	const budget = Math.floor(backend.maxInputTokens * INPUT_TOKEN_BUDGET_RATIO);
	let changes = diff;
	let prompt = buildPrompt(changes, options);
	let tokens = await backend.countTokens(prompt);
	let truncated = false;

	// Token counts aren't linear in characters, so shrink proportionally and re-count a few times.
	for (let attempt = 0; tokens > budget && attempt < 5; attempt += 1) {
		truncated = true;
		changes = changes.slice(0, Math.floor((changes.length * budget * 0.95) / tokens));
		prompt = buildPrompt(`${changes}\n[diff truncated]`, options);
		// biome-ignore lint/performance/noAwaitInLoops: each attempt sizes its cut from the previous count, so the counts are sequential
		tokens = await backend.countTokens(prompt);
	}
	return { prompt, truncated };
}

export function buildPrompt(changes: string, { style, customPrompt, hint }: PromptOptions = {}) {
	const base = customPrompt?.trim() ? fillTemplate(customPrompt, changes) : stylePrompt(style, changes);
	return hint ? `${base}\nAdditional instructions from the user (follow these): ${hint}\n` : base;
}

function fillTemplate(template: string, changes: string) {
	// Function replacer so `$` sequences in the diff are not treated as replacement patterns.
	return template.includes("{{diff}}")
		? template.replace("{{diff}}", () => changes)
		: `${template}\n\nHere are the changes:\n\`\`\`\n${changes}\n\`\`\`\n`;
}

function stylePrompt(style: string | undefined, changes: string) {
	switch (style) {
		case "gitmoji":
			return gitmojiPrompt(changes);
		case "plain":
			return plainPrompt(changes);
		default:
			return conventionalPrompt(changes);
	}
}

function gitmojiPrompt(changes: string) {
	return `As a software developer, your task is to generate a concise, informative commit message in gitmoji style:

<emoji> <subject>

[optional body]

Here are the changes:
\`\`\`
${changes}
\`\`\`

Guidelines:
1. Start with one gitmoji that fits the change (e.g. ✨ new feature, 🐛 bug fix, 📝 docs, ♻️ refactor, ✅ tests, 🔧 config, 🔥 removal).
2. Subject: short, imperative mood, capitalized, no trailing period, whole first line under 50 characters.
3. Body: only if necessary. Wrap at 72 characters. Explain what and why, not how.

Respond with only the commit message text - no preamble, no explanation, and no Markdown code fences.
`;
}

function plainPrompt(changes: string) {
	return `As a software developer, your task is to generate a concise, informative commit message.

Here are the changes:
\`\`\`
${changes}
\`\`\`

Guidelines:
1. First line: short, imperative-mood summary, capitalized, no trailing period, under 50 characters.
2. Body: only if necessary, separated by a blank line and wrapped at 72 characters. Explain what and why, not how.

Respond with only the commit message text - no preamble, no explanation, and no Markdown code fences.
`;
}

function conventionalPrompt(changes: string) {
	return `As a software developer, your task is to generate a concise, informative commit message using this format:

<type>(<scope>): <subject>

[optional body]

[optional footer]

Use the following input:

Here are the changes:
\`\`\`
${changes}
\`\`\`

Guidelines:
1. Type: Use one of these types (feat, fix, docs, style, refactor, test, chore).
2. Scope: Specify the part of the codebase affected (e.g., component name, file name).
3. Subject: Write a short, imperative-mood description of the change (e.g., "Add" not "Added").
4. Body: Provide more detailed explanatory text, if necessary. Wrap at 72 characters. Explain what and why, not how (the code shows that).
5. Footer: Only include this if genuinely applicable - reference real issue numbers or breaking changes. Omit it entirely otherwise; never fabricate an issue number.
6. Keep the entire first line (\`type(scope): subject\`) under 50 characters.
7. Don't end the subject line with a period.
8. Capitalize the subject line.
9. If breaking changes exist, start the footer with BREAKING CHANGE: followed by explanation.

Example:
feat(user-auth): Implement OAuth2 login

- Add OAuth2 client configuration
- Create login flow using Google provider
- Update user model to store OAuth tokens

Respond with only the commit message text - no preamble, no explanation, and no Markdown code fences.
`;
}

const execGit = (args: string[], cwd: string) =>
	new Promise<string>((resolve, reject) => {
		cp.execFile("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, out) => {
			if (err) {
				return reject(err);
			}
			return resolve(out);
		});
	});
