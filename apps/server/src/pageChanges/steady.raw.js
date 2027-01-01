(() => {
  let seed = 0x2f6e2b1;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  let askedScheme = false;
  const matchMedia = globalThis.matchMedia.bind(globalThis);
  globalThis.matchMedia = (query) => {
    if (String(query).includes("prefers-color-scheme")) askedScheme = true;
    return matchMedia(query);
  };
  const hasSchemeRule = (rules) =>
    [...rules].some(
      (rule) =>
        rule.media?.mediaText.includes("prefers-color-scheme") ||
        rule.cssText.includes("light-dark(") ||
        /color-scheme:[^;]*light dark|color-scheme:[^;]*dark light/u.test(rule.cssText) ||
        (rule.styleSheet && hasSchemeRule(rule.styleSheet.cssRules)),
    );
  const usesScheme = () => {
    if (askedScheme) return true;
    if (document.querySelector('meta[name="color-scheme"]')) return true;
    try {
      return [...document.styleSheets, ...document.adoptedStyleSheets].some(
        (sheet) =>
          sheet.media.mediaText.includes("prefers-color-scheme") || hasSchemeRule(sheet.cssRules),
      );
    } catch {
      return true;
    }
  };
  const settle = async () => {
    for (const image of document.querySelectorAll('img[loading="lazy"]')) image.loading = "eager";
    await document.fonts.ready;
    await Promise.all(
      [...document.images].map((image) =>
        image.complete ? null : image.decode().catch(() => null),
      ),
    );
    for (const media of document.querySelectorAll("video, audio")) media.pause();
  };
  Object.defineProperty(globalThis, "__pageSettled", { value: settle });
  Object.defineProperty(globalThis, "__pageUsesScheme", { value: usesScheme });
})();
