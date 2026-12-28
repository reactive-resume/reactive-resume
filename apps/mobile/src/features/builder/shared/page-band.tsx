// The page band on B1 and B6: the scaled live page in the sunken band. It is the Hero target of D1's thumbnail
// (`page-<id>`) and the Hero source of the full-screen preview (`preview-<id>`, agent D's B18). The previous render
// stays until the new one is ready (B1 States).
import type { ImageSourcePropType } from "react-native";
import { useRouter } from "expo-router";
import { Image } from "react-native";
import { useRenderedPage } from "../share/document";
import { useResumeStore } from "@/data";
import { STORYBOARD } from "@/dev/storyboard/harness";
import { Crossfade, HeroSource, HeroTarget, Page, PageBand, prepareHero } from "@/ui";

const fixtures = {
	overview: require("../../../../assets/fixtures/page-resume-B1.png"),
	design: require("../../../../assets/fixtures/page-resume-B6.png"),
};
const sizes = { overview: { width: 170, height: 240 }, design: { width: 150, height: 212 } } as const;

/** The page render of the open resume: a file URI, refreshed when the draft changes. */
export function usePageImage(id: string): { source: ImageSourcePropType | undefined; pageCount: number } {
	const document = useResumeStore((s) => (s.document?.id === id ? s.document : null));
	const query = useRenderedPage(
		!STORYBOARD && document
			? {
					kind: "resume",
					id,
					revision: document.updatedAt.toISOString(),
					data: document.data,
					output: "thumbnail",
				}
			: undefined,
	);
	const page = query.data?.pages[0];
	return { source: page ? { uri: page.uri } : undefined, pageCount: query.data?.pageCount ?? 1 };
}

export const previewHeroId = (id: string) => `preview-${id}`;

export function BuilderPageBand({
	id,
	variant,
	source,
}: {
	id: string;
	variant: "overview" | "design";
	source: ImageSourcePropType | undefined;
}) {
	const router = useRouter();
	const size = sizes[variant];
	const image: ImageSourcePropType | undefined = STORYBOARD ? fixtures[variant] : source;
	const page = <Page width={size.width} height={size.height} source={image} />;
	const open = async () => {
		if (image) {
			const ratio = 297 / 210;
			await prepareHero(previewHeroId(id), ({ width, height }) => (
				<Image source={image} style={{ width, height: Math.min(height, width * ratio) }} resizeMode="cover" />
			));
		}
		router.push(`/builder/${id}/preview`);
	};
	return (
		<HeroTarget id={`page-${id}`}>
			<PageBand onPress={() => void open()}>
				<HeroSource id={previewHeroId(id)}>
					{/* A new render fades in over the previous one (d2). */}
					<Crossfade contentKey={source && typeof source === "object" && "uri" in source ? String(source.uri) : "none"}>
						{page}
					</Crossfade>
				</HeroSource>
			</PageBand>
		</HeroTarget>
	);
}
