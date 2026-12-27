import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useMessages } from "gt-react";
import { PRIVACY_POLICY_URL } from "../../../legalLinks";
import { managedTelemetryOffMessage, useManagedPolicy } from "../../../state/managedPolicy";
import { useTelemetryLockedOffMessage } from "../../settings/TelemetrySettings";

export function TelemetryNotice({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const messages = useMessages();
  const lockedOff = useTelemetryLockedOffMessage();
  const telemetryOff =
    managedTelemetryOffMessage(useManagedPolicy(environmentId), messages) ?? lockedOff;
  return (
    <p className="mx-auto max-w-xl not-first:mt-6 text-center text-2xs leading-relaxed text-muted-foreground/70">
      {telemetryOff === undefined ? (
        <T>
          Fox sends no usage data unless you turn it on in Settings. That data goes to T3 Tools, the
          makers of T3 Code. For details, see their{" "}
          <a
            className="underline decoration-current/40 underline-offset-2 hover:text-muted-foreground"
            href={PRIVACY_POLICY_URL}
            target="_blank"
            rel="noreferrer noopener"
          >
            privacy policy
          </a>
          .
        </T>
      ) : (
        <>
          {telemetryOff}{" "}
          <T>
            See the{" "}
            <a
              className="underline decoration-current/40 underline-offset-2 hover:text-muted-foreground"
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noreferrer noopener"
            >
              privacy policy
            </a>
            .
          </T>
        </>
      )}
    </p>
  );
}
