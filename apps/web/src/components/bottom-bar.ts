// On a phone the corner card stands over what is at the bottom of the screen, the message box or Save. This is the `ref` of
// that element: its height is kept in --bottom-bar while it is there.
export function bottomBar(element: HTMLElement | null) {
  if (!element) return;
  const root = document.documentElement.style;
  const watch = new ResizeObserver(() => root.setProperty('--bottom-bar', `${element.offsetHeight}px`));
  watch.observe(element);
  return () => {
    watch.disconnect();
    root.removeProperty('--bottom-bar');
  };
}
