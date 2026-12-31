globalThis.__pageElementAt = (target) => {
  const right = target.x + target.width;
  const bottom = target.y + target.height;
  let best = null;
  let bestScore = 0;
  const elements = document.body ? document.body.querySelectorAll("*") : [];
  for (let index = 0; index < elements.length && index < 20_000; index++) {
    const element = elements[index];
    if (element.closest("svg") !== null && element.tagName.toLowerCase() !== "svg") continue;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const x = rect.left + scrollX;
    const y = rect.top + scrollY;
    const across = Math.min(right, x + rect.width) - Math.max(target.x, x);
    const down = Math.min(bottom, y + rect.height) - Math.max(target.y, y);
    if (across <= 0 || down <= 0) continue;
    const shared = across * down;
    const score = shared / (target.width * target.height + rect.width * rect.height - shared);
    if (score >= bestScore) {
      best = element;
      bestScore = score;
    }
  }
  if (best === null) return null;
  const parts = [];
  for (let node = best; node && node !== document.body && parts.length < 6;) {
    if (node.id) {
      parts.unshift(`#${CSS.escape(node.id)}`);
      break;
    }
    const tag = node.tagName.toLowerCase();
    const twins = node.parentElement
      ? [...node.parentElement.children].filter((child) => child.tagName === node.tagName)
      : [node];
    parts.unshift(twins.length > 1 ? `${tag}:nth-of-type(${twins.indexOf(node) + 1})` : tag);
    node = node.parentElement;
  }
  return {
    selector: parts.join(" > ").slice(0, 500),
    tagName: best.tagName.toLowerCase(),
    html: best.outerHTML.slice(0, 1000),
    text: (best.innerText ?? "").trim().replace(/\s+/g, " ").slice(0, 200),
  };
};
