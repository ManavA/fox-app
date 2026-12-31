import type { ReactNode } from "react";

import { AppRouteModal, AppRouteModalClose } from "./AppRouteModal";

/** A page of its own that opens over the chat, as Settings and Usage do. */
export function AppPageWindow({
  windowId,
  title,
  actions,
  children,
}: {
  readonly windowId: string;
  readonly title: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <AppRouteModal windowId={windowId} label={title}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header
          data-window-titlebar
          className="flex h-12 shrink-0 items-center gap-2 border-b ps-5 pe-2 max-sm:ps-3"
        >
          <h1 className="min-w-0 truncate text-sm font-medium">{title}</h1>
          <div className="ms-auto flex shrink-0 items-center gap-1">
            {actions}
            <AppRouteModalClose />
          </div>
        </header>
        {children}
      </div>
    </AppRouteModal>
  );
}
