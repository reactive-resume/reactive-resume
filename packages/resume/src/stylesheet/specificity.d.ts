declare module "@bramus/specificity/core" {
	export function calculateForAST(selector: object): {
		toArray(): [number, number, number];
	};
}
