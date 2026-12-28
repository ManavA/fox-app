import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

/** Takes the place of a tab's title while the person renames it. Escape hands back the old name. */
export function TabNameInput({
  label,
  name,
  className,
  onFinish,
}: {
  label: string;
  name: string;
  className?: string;
  onFinish: (name: string) => void;
}) {
  return (
    <input
      aria-label={label}
      dir={textDirection(name) ?? "auto"}
      className={cn(
        "min-w-0 rounded-sm bg-background px-1 outline-none ring-1 ring-inset ring-ring",
        className,
      )}
      defaultValue={name}
      ref={(element) => {
        element?.focus();
        element?.select();
      }}
      onInput={(event) => {
        event.currentTarget.dir = textDirection(event.currentTarget.value) ?? "auto";
      }}
      onBlur={(event) => onFinish(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          event.currentTarget.value = name;
          event.currentTarget.blur();
        }
      }}
    />
  );
}
