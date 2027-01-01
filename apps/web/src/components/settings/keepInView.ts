/** Keeps a control where it stands on the screen while a change makes the page around it grow. */
export function keepInView(control: Element | null, change: () => void) {
  const scroller = control && scrollParent(control);
  if (!control || !scroller) return change();
  const top = control.getBoundingClientRect().top;
  change();
  // The new size paints within a few frames, once its style has been applied.
  let frames = 10;
  const settle = () => {
    if (!control.isConnected) return;
    scroller.scrollTop += control.getBoundingClientRect().top - top;
    frames -= 1;
    if (frames > 0) requestAnimationFrame(settle);
  };
  requestAnimationFrame(settle);
}

function scrollParent(element: Element): Element | null {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    if (
      parent.scrollHeight > parent.clientHeight &&
      /auto|scroll/.test(getComputedStyle(parent).overflowY)
    ) {
      return parent;
    }
  }
  return null;
}
