import assert from "node:assert/strict";
import { setup, suite, teardown, test } from "mocha";
import * as sinon from "sinon";
import { estimateTokens, parseSseLine, requiresApiKey, streamOpenAIChat } from "../openai";

const token: Parameters<typeof streamOpenAIChat>[2] = {
	isCancellationRequested: false,
	onCancellationRequested: () => ({ dispose: () => undefined }),
};
const UNAUTHORIZED = /\(401 Unauthorized\): Incorrect API key/u;
const settings = { baseUrl: "https://example.test/v1", model: "m", apiKey: "sk-test" };

function sseResponse(chunks: string[], init: ResponseInit = { status: 200 }) {
	const encoder = new TextEncoder();
	const body = new ReadableStream({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(encoder.encode(chunk));
			}
			controller.close();
		},
	});
	return new Response(body, init);
}

async function collect(iterable: AsyncIterable<string>) {
	let out = "";
	for await (const part of iterable) {
		out += part;
	}
	return out;
}

suite("openai", () => {
	let fetchStub: sinon.SinonStub;

	setup(() => {
		fetchStub = sinon.stub(globalThis, "fetch");
	});

	teardown(() => {
		fetchStub.restore();
	});

	test("parseSseLine extracts deltas and the end marker", () => {
		assert.strictEqual(parseSseLine('data: {"choices":[{"delta":{"content":"hi"}}]}'), "hi");
		assert.strictEqual(parseSseLine('data: {"choices":[{"delta":{}}]}'), "");
		assert.strictEqual(parseSseLine(": keep-alive"), "");
		assert.strictEqual(parseSseLine("data: [DONE]"), null);
	});

	test("requiresApiKey only for the official endpoint", () => {
		assert.strictEqual(requiresApiKey("https://api.openai.com/v1"), true);
		assert.strictEqual(requiresApiKey("http://localhost:11434/v1"), false);
	});

	test("estimateTokens is ~4 chars per token", () => {
		assert.strictEqual(estimateTokens("12345678"), 2);
	});

	test("streams text across chunk boundaries and sends auth + model", async () => {
		const event = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
		const whole = `${event("feat: ") + event("add")}data: [DONE]\n\n`;
		// Split mid-line to exercise buffering.
		fetchStub.resolves(sseResponse([whole.slice(0, 20), whole.slice(20)]));

		const text = await collect(streamOpenAIChat(settings, "prompt", token));

		assert.strictEqual(text, "feat: add");
		const [url, init] = fetchStub.firstCall.args;
		assert.strictEqual(url, "https://example.test/v1/chat/completions");
		assert.strictEqual(init.headers.Authorization, "Bearer sk-test");
		const body = JSON.parse(init.body);
		assert.strictEqual(body.model, "m");
		assert.strictEqual(body.stream, true);
		assert.deepStrictEqual(body.messages, [{ role: "user", content: "prompt" }]);
	});

	test("surfaces the API error message on a failed request", async () => {
		fetchStub.resolves(
			new Response(JSON.stringify({ error: { message: "Incorrect API key" } }), { status: 401, statusText: "Unauthorized" })
		);

		await assert.rejects(collect(streamOpenAIChat(settings, "p", token)), UNAUTHORIZED);
	});
});
