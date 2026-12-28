import { useState } from "react";

interface ObservedDocument {
  readonly observer: IntersectionObserver;
  readonly listeners: Map<Element, (visible: boolean) => void>;
}

const documents = new WeakMap<Document, ObservedDocument>();

export function useSyntaxVisibility() {
  const [visible, setVisible] = useState(false);
  function observe(node: HTMLElement | null) {
    if (!node) return;
    const document = node.ownerDocument;
    const Observer = document.defaultView?.IntersectionObserver;
    if (!Observer) {
      setVisible(true);
      return;
    }
    let observed = documents.get(document);
    if (!observed) {
      const listeners: ObservedDocument["listeners"] = new Map();
      observed = {
        listeners,
        observer: new Observer((entries) => {
          for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
        }),
      };
      documents.set(document, observed);
    }
    const { observer, listeners } = observed;
    listeners.set(node, setVisible);
    observer.observe(node);
    return () => {
      observer.unobserve(node);
      listeners.delete(node);
    };
  }
  return { visible, observe };
}
