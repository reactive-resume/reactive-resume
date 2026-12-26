import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";
import { useState } from "react";
import { SelectionCheckbox } from "./checkbox";

describe("Checkbox in a bulk selection", () => {
	it("toggles the mark with Space and keeps keyboard focus", async () => {
		function Row() {
			const [checked, setChecked] = useState(false);
			return <SelectionCheckbox aria-label="Select row" checked={checked} onCheckedChange={setChecked} />;
		}
		const user = userEvent.setup();
		const { container } = render(<Row />);
		const row = screen.getByRole("checkbox", { name: "Select row" });
		row.focus();
		await user.keyboard("{Enter}");
		expect(row).not.toBeChecked();
		for (const checked of [true, false]) {
			await user.keyboard("[Space]");
			expect(row).toHaveFocus();
			expect(row).toHaveProperty("checked", checked);
			expect(container.querySelectorAll('[data-slot="checkbox-indicator"]')).toHaveLength(checked ? 1 : 0);
		}
	});

	it("shows a mixed header until the controlled selection changes", async () => {
		const change = vi.fn();
		const props = { "aria-label": "Select all", onCheckedChange: change } as const;
		const { rerender, container } = render(<SelectionCheckbox {...props} checked={false} indeterminate />);
		const header = screen.getByRole("checkbox", { name: "Select all" });
		const indicator = () => container.querySelector('[data-slot="checkbox-indicator"] svg');
		expect(header).toBePartiallyChecked();
		const mixed = indicator()?.innerHTML;
		expect(mixed).toBeTruthy();
		await userEvent.click(header);
		expect(change.mock.calls[0]?.[0]).toBe(true);
		expect(header).toBePartiallyChecked();
		rerender(<SelectionCheckbox {...props} checked />);
		expect(header).toBeChecked();
		expect(indicator()).toBeTruthy();
		expect(indicator()?.innerHTML).not.toBe(mixed);
		rerender(<SelectionCheckbox {...props} checked={false} />);
		expect(header).not.toBeChecked();
		expect(indicator()).toBeNull();
		expect(header).not.toBePartiallyChecked();
		rerender(<SelectionCheckbox {...props} disabled checked={false} />);
		await userEvent.click(header);
		expect(change).toHaveBeenCalledTimes(1);
	});
});
