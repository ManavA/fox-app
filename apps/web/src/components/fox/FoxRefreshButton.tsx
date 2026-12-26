import { useGT } from "gt-react";

import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";

export function FoxRefreshButton({
  isPending,
  onRefresh,
  size = "xs",
}: {
  readonly isPending: boolean;
  readonly onRefresh: () => void;
  readonly size?: "xs" | "sm";
}) {
  const gt = useGT();
  return (
    <Button type="button" size={size} variant="outline" disabled={isPending} onClick={onRefresh}>
      <RefreshIcon refreshing={isPending} />
      {gt`Refresh`}
    </Button>
  );
}
