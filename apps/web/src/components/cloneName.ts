/** `owner/repo` of a repository's address, never the user name or token in it. */
export function cloneName(remote: string): string {
  const address = remote.trim().replace(/[?#].*$/su, "");
  const hosted = /^[a-z][\w+.-]*:\/\/[^/]*/iu;
  const isLocal = /^(?:[/\\~.]|[a-z]:|file:)/iu.test(address);
  const path = hosted.test(address)
    ? address.replace(hosted, "")
    : address.replace(/^[^/\\]*:/u, "");
  return path
    .split(/[/\\]+/u)
    .map((part) => part.replace(/^.*@/u, ""))
    .filter(Boolean)
    .slice(isLocal ? -1 : -2)
    .join("/")
    .replace(/\.git$/iu, "");
}

export const cloneFlowName = (flow: {
  readonly repository: { readonly nameWithOwner: string } | null;
  readonly remoteUrl: string;
}) => flow.repository?.nameWithOwner ?? cloneName(flow.remoteUrl);
