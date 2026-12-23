import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Icon } from "@reactive-resume/ui/components/icon";
import { cn } from "@reactive-resume/utils/style";

const checkboxClassName =
	"peer touch-target relative flex size-[18px] shrink-0 items-center justify-center rounded-xs border-[1.5px] border-control-border bg-raised transition-[background-color,border-color] duration-quick aria-invalid:border-danger data-indeterminate:border-accent data-indeterminate:bg-accent data-indeterminate:text-on-accent data-checked:border-accent data-checked:bg-accent data-checked:text-on-accent data-disabled:cursor-not-allowed data-disabled:opacity-45";

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
	return (
		<CheckboxPrimitive.Root data-slot="checkbox" className={cn(checkboxClassName, className)} {...props}>
			<CheckboxPrimitive.Indicator
				data-slot="checkbox-indicator"
				className="flex items-center justify-center text-current transition-[opacity,scale] duration-quick ease-enter data-ending-style:scale-[0.8] data-ending-style:opacity-0 data-ending-style:duration-[calc(var(--d1)*0.7)] data-starting-style:scale-[0.8] data-starting-style:opacity-0"
			>
				<Icon name={props.indeterminate ? "minus" : "check"} size={13} />
			</CheckboxPrimitive.Indicator>
		</CheckboxPrimitive.Root>
	);
}

type SelectionCheckboxProps = {
	id?: string | undefined;
	"aria-label"?: string | undefined;
	className?: string | undefined;
	checked: boolean;
	indeterminate?: boolean | undefined;
	disabled?: boolean | undefined;
	onCheckedChange: (checked: boolean) => void;
};

/**
 * A controlled selection can cover thousands of rows. Use the native checked state and keyboard
 * behavior, without a form controller or a separate exit-animation check for each mark.
 */
function SelectionCheckbox({
	className,
	checked,
	indeterminate = false,
	disabled,
	onCheckedChange,
	...props
}: SelectionCheckboxProps) {
	return (
		<label
			data-slot="checkbox"
			data-checked={checked || undefined}
			data-indeterminate={indeterminate || undefined}
			data-disabled={disabled || undefined}
			className={cn(checkboxClassName, className)}
		>
			<input
				{...props}
				type="checkbox"
				// WebKit can otherwise skip native checkboxes in the row's Tab order.
				tabIndex={0}
				className="absolute size-[18px] cursor-[inherit] appearance-none rounded-xs pointer-coarse:z-1"
				checked={checked}
				disabled={disabled}
				ref={(input) => {
					if (input) input.indeterminate = indeterminate;
				}}
				onChange={(event) => {
					// Native activation resets mixed state even if the parent declines the change.
					if (indeterminate) event.currentTarget.indeterminate = true;
					onCheckedChange(event.currentTarget.checked);
				}}
			/>
			{(checked || indeterminate) && (
				<Icon
					data-slot="checkbox-indicator"
					className="pointer-events-none"
					name={indeterminate ? "minus" : "check"}
					size={13}
				/>
			)}
		</label>
	);
}

export { Checkbox, SelectionCheckbox };
