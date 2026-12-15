import * as path from "node:path";
import { glob } from "glob";
import Mocha from "mocha";

export async function run(): Promise<void> {
	const mocha = new Mocha({
		ui: "tdd",
		color: true,
	});

	// biome-ignore lint/correctness/noGlobalDirnameFilename: tsc compiles the tests to CommonJS, where import.meta is not allowed
	const testsRoot = path.resolve(__dirname, "..");
	for (const file of await glob("**/**.test.js", { cwd: testsRoot })) {
		mocha.addFile(path.resolve(testsRoot, file));
	}

	await new Promise<void>((resolve, reject) => {
		mocha.run((failures) => {
			if (failures > 0) {
				reject(new Error(`${failures} tests failed.`));
			} else {
				resolve();
			}
		});
	});
}
