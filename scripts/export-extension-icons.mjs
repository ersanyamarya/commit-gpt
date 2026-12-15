// The VS Code extension's own icons, drawn from docs/brand/mark.svg and the colours in ui-libs/design-tokens (run by `npm run brand`):
//   assets/images/logo.png        the Marketplace icon: the mark on a rounded slate tile
//   assets/images/icon-dark.svg   the 16 px source-control toolbar icon for dark themes
//   assets/images/icon-light.svg  the same for light themes
// The brand tool (tools/image-gen-tools) has no VS Code target, so this is the project's one export script.
import { readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const ROOT = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), "utf8");
const tokens = JSON.parse(read("ui-libs/design-tokens/src/tokens.json")).color;
const mark = read("docs/brand/mark.svg");
const viewBox = /viewBox="(?<box>[^"]+)"/u.exec(mark).groups.box;
const inner = /<svg[^>]*>(?<body>[\s\S]*)<\/svg>/u
	.exec(mark)
	.groups.body.replace(/<title>[\s\S]*?<\/title>/u, "")
	.trim();
const paint = (colors) =>
	inner.replaceAll('fill="#000000"', `fill="${colors.ink}"`).replaceAll('fill="#FF0000"', `fill="${colors.accent}"`);

// The Marketplace icon: 100 units square, 22 unit corners, the mark in the middle 72 units.
const TILE = 100;
const TILE_RADIUS = 22;
const MARK_SIZE = 72;
const MARK_OFFSET = (TILE - MARK_SIZE) / 2;
const tile = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" viewBox="0 0 ${TILE} ${TILE}"><rect width="${TILE}" height="${TILE}" rx="${TILE_RADIUS}" fill="${tokens.dark.background}"/><svg x="${MARK_OFFSET}" y="${MARK_OFFSET}" width="${MARK_SIZE}" height="${MARK_SIZE}" viewBox="${viewBox}">${paint(tokens.dark)}</svg></svg>`;
const LOGO_PX = 2048;
await sharp(Buffer.from(tile), { density: (LOGO_PX / TILE) * 72 })
	.resize(LOGO_PX, LOGO_PX)
	.png()
	.toFile(new URL("assets/images/logo.png", ROOT).pathname);

// The toolbar icons: the mark with a little air around it, at the 16 px VS Code draws.
const PAD = 0.6;
const [x, y, w, h] = viewBox.split(" ").map(Number);
const toolbarBox = `${x - PAD} ${y - PAD} ${w + 2 * PAD} ${h + 2 * PAD}`;
for (const theme of ["dark", "light"]) {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="${toolbarBox}" fill="none">\n  ${paint(tokens[theme]).replaceAll("\n\t", "\n  ")}\n</svg>\n`;
	writeFileSync(new URL(`assets/images/icon-${theme}.svg`, ROOT), svg);
}
process.stdout.write("wrote assets/images/logo.png, icon-dark.svg and icon-light.svg\n");
