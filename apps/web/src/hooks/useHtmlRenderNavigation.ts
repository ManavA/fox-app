import {
  HTML_RENDER_THEME_SETTLE_MS,
  htmlRenderPaletteKey,
} from "@t3tools/client-runtime/html-render-theme";
import { htmlRenderThemeFragment, type HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import { useEffect, useEffectEvent, useLayoutEffect, useState, type RefObject } from "react";
import { observeIntersection } from "~/lib/observeIntersection";

export function useHtmlRenderNavigation(
  frameRef: RefObject<HTMLIFrameElement | null>,
  url: string,
  theme: HtmlRenderTheme,
  flags: string,
  renewUrl?: () => Promise<string | null>,
) {
  const colors = htmlRenderPaletteKey(theme);
  const [navigation, setNavigation] = useState(() => ({
    colors,
    src: url + htmlRenderThemeFragment(theme) + flags,
    restoreFocus: false,
  }));
  const sourceFor = useEffectEvent(
    (nextUrl: string) => nextUrl + htmlRenderThemeFragment(theme) + flags,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for a stable palette and a visible frame before reloading the document
  useEffect(() => {
    const frame = frameRef.current;
    if (frame === null || navigation.colors === colors) return;
    let stopObserving: (() => void) | undefined;
    let cancelled = false;
    let visible = false;
    let preparing = false;
    const update = async () => {
      if (!visible || preparing) return;
      preparing = true;
      const nextUrl = renewUrl ? await renewUrl().catch(() => null) : url;
      preparing = false;
      if (!cancelled && visible && nextUrl !== null) {
        setNavigation({
          colors,
          src: sourceFor(nextUrl),
          restoreFocus: frame.ownerDocument.activeElement === frame,
        });
      }
    };
    const timer = setTimeout(() => {
      if (typeof IntersectionObserver === "undefined") {
        visible = true;
        void update();
        return;
      }
      stopObserving = observeIntersection(frame, (entry) => {
        visible = entry.isIntersecting;
        void update();
      });
    }, HTML_RENDER_THEME_SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      stopObserving?.();
    };
  }, [colors, frameRef, navigation.colors, renewUrl, url]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores keyboard focus lost when a focused iframe is replaced
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (
      navigation.restoreFocus &&
      frame !== null &&
      frame.ownerDocument.activeElement === frame.ownerDocument.body
    ) {
      frame.focus({ preventScroll: true });
    }
  }, [frameRef, navigation]);

  // Updating just the fragment would leave the old document and its startup scripts in place.
  return navigation;
}
