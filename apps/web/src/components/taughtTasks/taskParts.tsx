import { type ReactNode, useId } from "react";

import { Label } from "../ui/label";

export function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
    </div>
  );
}

export const Problem = ({ children }: { readonly children: string | null }) =>
  children === null ? null : (
    <p role="alert" className="text-sm wrap-anywhere text-destructive-foreground">
      {children}
    </p>
  );
