import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { DownloadIcon, ExternalLinkIcon } from "lucide-react";

import { resolveExternalWebLinkHost } from "../chat/externalLinkContextMenu";
import { Button } from "../ui/button";
import { isTunnelUrl } from "../../connection/computerTunnel";
import { toastManager } from "../ui/toast";
import { Spinner } from "../ui/spinner";
import { downloadMedia, resolveProtocolRelativeMediaUrl } from "./mediaContent";

export function OpenMediaLink(props: {
  readonly originalUrl?: string | undefined;
  readonly src?: string | null | undefined;
  readonly fileName?: string | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [isLoading, setIsLoading] = useState(false);
  const originalUrl =
    resolveExternalWebLinkHost(props.originalUrl) !== null ? props.originalUrl : undefined;
  const source = originalUrl ?? props.src;
  if (!source) return null;
  const url = resolveProtocolRelativeMediaUrl(source);
  let isBlob = false;
  try {
    const protocol = new URL(url).protocol;
    if (protocol !== "http:" && protocol !== "https:" && protocol !== "blob:") return null;
    isBlob = protocol === "blob:";
  } catch {
    return null;
  }
  if (originalUrl === undefined && isTunnelUrl(url)) {
    const name = props.fileName || "video";
    const download = async () => {
      setIsLoading(true);
      try {
        await downloadMedia(url, name);
      } catch (error) {
        toastManager.add({
          type: "error",
          title: gt`Could not download ${{ name }}`,
          description: thrownErrorMessage(error, messages) ?? gt`The attachment is unavailable.`,
        });
      }
      setIsLoading(false);
    };
    return (
      <Button
        size="sm"
        variant="secondary"
        className={props.className}
        disabled={isLoading}
        aria-busy={isLoading}
        onClick={() => void download()}
      >
        {isLoading ? <Spinner aria-hidden /> : <DownloadIcon />}
        {gt`Download video`}
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      variant="secondary"
      className={props.className}
      render={
        <a
          href={url}
          target={isBlob ? undefined : "_blank"}
          download={isBlob ? props.fileName || true : undefined}
          rel="noopener noreferrer"
        />
      }
    >
      {isBlob ? <DownloadIcon /> : <ExternalLinkIcon />}
      {originalUrl ? gt`Open original` : isBlob ? gt`Download video` : gt`Open in browser`}
    </Button>
  );
}
