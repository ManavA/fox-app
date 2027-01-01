import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { useAtomValue } from "@effect/atom-react";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";

/** The agent a goal names as `<instance> <model>`, drawn as the message field shows it. */
export function GoalAgent({
  environmentId,
  name,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
}) {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const [instanceId = "", ...rest] = name.split(" ");
  const slug = rest.join(" ");
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  const model = provider?.models.find((entry) => entry.slug === slug);
  return (
    <span className="inline-flex items-center gap-1">
      {provider === undefined ? null : (
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={resolveProviderInstanceDisplayName(provider)}
          vendor={provider.vendor}
          acpRegistryIconUrl={provider.iconUrl}
          iconClassName="size-3 shrink-0"
        />
      )}
      {model === undefined ? slug || name : getTriggerDisplayModelName(model, provider?.driver)}
    </span>
  );
}
