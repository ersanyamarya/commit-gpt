/**
 * The brand mark (docs/brand/mark.svg) is flat: black for the shape and #FF0000 for the accent band. Every image, component
 * and file made from it swaps those two placeholder fills, so there is one drawing and no copies.
 */
const BLACK_FILL = /fill="(?:black|#000(?:000)?)"/giu;
const RED_FILL = /fill="(?:red|#f00|#ff0000)"/giu;
const SVG_OPEN = /<svg[^>]*>/u;
const SVG_SIZE_ATTRS = /\s(?:width|height)="[^"]*"/gu;
const SVG_BODY = /<svg[^>]*>(?<body>[\s\S]*)<\/svg>/u;
const SVG_TITLE = /<title>[\s\S]*?<\/title>/u;
const VIEW_BOX = /viewBox="(?<box>[^"]+)"/u;

/** Replaces the two placeholder fills with whole attributes, such as `fill="#fff"` or `class="ink"`. */
export const swapFills = (svg: string, ink: string, accent: string): string =>
	svg.replace(BLACK_FILL, ink).replace(RED_FILL, accent);

/** The mark with real colours and its fixed size dropped, so CSS can size it. */
export const recolor = (svg: string, colors: { readonly accent: string; readonly ink: string }): string =>
	swapFills(svg, `fill="${colors.ink}"`, `fill="${colors.accent}"`).replace(SVG_OPEN, (open) => open.replace(SVG_SIZE_ATTRS, ""));

/** docs/brand/logo.svg: the mark in the brand's light colours with plain fills and a default size, for systems that read no CSS. */
export const logoSvg = (svg: string, colors: { readonly accent: string; readonly ink: string }): string =>
	recolor(svg, colors).replace(SVG_OPEN, (open) => open.replace("<svg", '<svg height="512" width="512"'));

/** What sits inside the mark's `<svg>`, without its title. */
export const markBody = (svg: string): string => (SVG_BODY.exec(svg)?.[1] ?? "").replace(SVG_TITLE, "").trim();

export const markViewBox = (svg: string): string => VIEW_BOX.exec(svg)?.[1] ?? "0 0 96 96";
