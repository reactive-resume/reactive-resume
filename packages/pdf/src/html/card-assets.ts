import type { ResumeCardInput } from "./card";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { Locale } from "@reactive-resume/utils/locale";
import { coversDocument } from "../forme/font-usage";
import { loadFonts } from "../forme/fonts";
import { loadImages } from "../forme/images";
import { loadServerImage } from "../forme/images.node.ts";
import { resolvePdfFonts, textContentScripts } from "../hooks/use-register-fonts";

type CardData = {
	picture: Pick<ResumeData["picture"], "url" | "hidden">;
	metadata: {
		typography: ResumeData["metadata"]["typography"];
		page: Pick<ResumeData["metadata"]["page"], "locale">;
	};
};

/** A card draws three upright labels. The rest of the resume, including its italic and CJK text, is absent. */
async function cardFonts(data: CardData, text: string) {
	const { fonts: requests, eagerCount } = resolvePdfFonts(
		data.metadata.typography,
		data.metadata.page.locale as Locale,
		textContentScripts(text),
		false,
	);
	const { WEB_FONT_BASE_URL, FONT_MIRROR_URL } = process.env;
	const first = await loadFonts(requests.slice(0, eagerCount), WEB_FONT_BASE_URL, FONT_MIRROR_URL);
	if (eagerCount === requests.length || first.missing.length || coversDocument(first.fonts, text)) return first;
	return loadFonts(requests, WEB_FONT_BASE_URL, FONT_MIRROR_URL);
}

export async function loadResumeCardAssets(
	data: CardData,
	uploadOrigin: string,
	{ name, headline, address }: Pick<ResumeCardInput, "name" | "headline" | "address">,
) {
	const source = data.picture.url && !data.picture.hidden ? data.picture.url : undefined;
	const [{ fonts, missing }, { images }] = await Promise.all([
		cardFonts(data, [name, headline, address].join("\n")),
		loadImages(source ? [source] : [], (url) => loadServerImage(url, uploadOrigin)),
	]);
	// Resvg would silently substitute another family. Fall back to the banner and retry next time.
	if (missing.length > 0) throw new Error(`Fonts could not be loaded: ${missing.join(", ")}`);
	return {
		fonts: fonts.map((font) => font.src as Uint8Array),
		headingFamily: data.metadata.typography.heading.fontFamily,
		bodyFamily: data.metadata.typography.body.fontFamily,
		picture: source ? images.get(source)?.src : undefined,
	};
}
