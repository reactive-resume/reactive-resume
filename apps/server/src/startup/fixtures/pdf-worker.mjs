// Run through the actual worker boundary without relying on network fonts.
export default function render({ data, filename }) {
	if (!filename) throw new Error("Missing font", { cause: "pdf-font-mirror" });
	return new File([data.basics.name], filename, { type: "application/pdf" });
}
