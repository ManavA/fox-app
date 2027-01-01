import { type ReactNode, useLayoutEffect, useRef } from "react";

import { observeGrowth } from "../fold";

/** Lets the content take its height at once and glides what lies below it. */
export function AnimatedHeight({
  children,
  holdHeight = false,
}: {
  readonly children: ReactNode;
  readonly holdHeight?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- freezes the measured height of the element while it is held
  useLayoutEffect(() => {
    const element = box.current;
    if (!holdHeight || element === null) return;
    element.style.height = `${element.offsetHeight}px`;
    return () => {
      element.style.height = "";
    };
  }, [holdHeight]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the size of the element
  useLayoutEffect(() => observeGrowth(box.current), []);

  return (
    <div data-slot="animated-height" ref={box} className={holdHeight ? "overflow-clip" : undefined}>
      {children}
    </div>
  );
}
