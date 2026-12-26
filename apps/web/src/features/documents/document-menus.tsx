import type { DocumentSummary } from "./filter";
import type { MouseEvent, ReactNode } from "react";
import { createContext, useContext, useRef, useState } from "react";
import { ContextMenu } from "@reactive-resume/ui/components/context-menu";
import { createDropdownMenuHandle, DropdownMenu } from "@reactive-resume/ui/components/dropdown-menu";
import { DocumentMenuContent } from "./document-actions";
import { documentKey } from "./filter";
import { useNewDocumentsStore } from "./new-documents";

type DocumentMenusProps = {
	documents: readonly DocumentSummary[];
	disabled: boolean;
	grid: boolean;
	selected: ReadonlySet<string>;
	onOpen: (document: DocumentSummary) => void;
	onSelect: (document: DocumentSummary) => void;
	onTags: (document: DocumentSummary) => void;
	onLink: (document: DocumentSummary) => void;
	children: ReactNode;
};

const MenuContext = createContext<{
	handle: ReturnType<typeof createDropdownMenuHandle<string>>;
	onClickCapture: (event: MouseEvent<HTMLElement>) => void;
} | null>(null);

export function useDocumentMenu() {
	const menu = useContext(MenuContext);
	if (!menu) throw new Error("Document menu triggers need a DocumentMenus parent");
	return menu;
}

/** Share the two menu roots across the library. Resolve the target against fresh rows, including its lock state. */
export function DocumentMenus({
	documents,
	disabled,
	grid,
	selected,
	onOpen,
	onSelect,
	onTags,
	onLink,
	children,
}: DocumentMenusProps) {
	const [handle] = useState(() => createDropdownMenuHandle<string>());
	const [contextKey, setContextKey] = useState<string>();
	const longPress = useRef<{ key: string; until: number } | null>(null);

	const onClickCapture = (event: MouseEvent<HTMLElement>) => {
		// Suppress only the tap ending a long press on this document.
		const press = longPress.current;
		if (!press || press.key !== event.currentTarget.dataset.documentKey) return;
		longPress.current = null;
		if (performance.now() > press.until) return;
		event.preventDefault();
		event.stopPropagation();
	};
	const find = (key?: string) => (!disabled && key ? documents.find((item) => documentKey(item) === key) : undefined);
	const content = (key: string | undefined, variant: "context" | "dropdown") => {
		const document = find(key);
		if (!document || !key) return null;
		return (
			<DocumentMenuContent
				variant={variant}
				document={document}
				onOpen={() => onOpen(document)}
				onRename={() => useNewDocumentsStore.getState().requestRename(document.id)}
				onTags={() => onTags(document)}
				onLink={() => onLink(document)}
				onSelect={grid && !selected.has(key) ? () => onSelect(document) : undefined}
			/>
		);
	};

	return (
		<>
			<ContextMenu
				disabled={disabled}
				onOpenChange={(open, details) => {
					if (!open) return;
					const event = details.event;
					const target = event.target;
					const key =
						target instanceof Element
							? target.closest<HTMLElement>("[data-document-key]")?.dataset.documentKey
							: undefined;
					const document = find(key);
					if (!document || !key) return details.cancel();
					// Base UI times the press and cancels on movement. Touch selects, right-click opens the menu.
					if (event.type.startsWith("touch") || ("pointerType" in event && event.pointerType === "touch")) {
						details.cancel();
						longPress.current = { key, until: performance.now() + 800 };
						navigator.vibrate?.(10);
						onSelect(document);
						return;
					}
					setContextKey(key);
				}}
				onOpenChangeComplete={(open) => {
					if (!open) setContextKey(undefined);
				}}
			>
				<MenuContext value={{ handle, onClickCapture }}>{children}</MenuContext>
				{content(contextKey, "context")}
			</ContextMenu>
			<DropdownMenu handle={handle}>{({ payload }) => content(payload, "dropdown")}</DropdownMenu>
		</>
	);
}
