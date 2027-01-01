import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible";

import { observeFold } from "~/fold";
import { cn } from "~/lib/utils";

function Collapsible({ ...props }: CollapsiblePrimitive.Root.Props) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}

function CollapsibleTrigger({ className, ...props }: CollapsiblePrimitive.Trigger.Props) {
  return (
    <CollapsiblePrimitive.Trigger
      className={cn("cursor-pointer", className)}
      data-slot="collapsible-trigger"
      {...props}
    />
  );
}

function CollapsiblePanel({
  className,
  animate = true,
  ...props
}: CollapsiblePrimitive.Panel.Props & { animate?: boolean }) {
  return (
    <CollapsiblePrimitive.Panel
      ref={animate ? observeFold : undefined}
      className={cn(
        "overflow-hidden",
        animate &&
          "transition-[clip-path] motion-move [clip-path:inset(0)] data-starting-style:[clip-path:inset(0_0_100%_0)] data-closed:data-ending-style:mb-[calc(var(--collapsible-panel-height)*-1)] data-closed:data-ending-style:[clip-path:inset(0_0_100%_0)]",
        className,
      )}
      data-slot="collapsible-panel"
      {...props}
    />
  );
}

export {
  Collapsible,
  CollapsibleTrigger,
  CollapsiblePanel,
  CollapsiblePanel as CollapsibleContent,
};
