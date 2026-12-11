const lists = new Set(['/', '/unificada', '/activos', '/precios', '/maximos', '/rotaciones', '/evolucion']);

export function trackScroll(positions, path) {
  if (!lists.has(path)) {
    window.scrollTo(0, 0);
    return;
  }

  const target = positions.get(path) ?? 0;
  let observer;
  let pending = true;

  function remember() {
    if (!pending) positions.set(path, Math.max(0, window.scrollY));
  }

  function finish() {
    pending = false;
    observer?.disconnect();
    window.removeEventListener('wheel', finish);
    window.removeEventListener('touchmove', finish);
    window.removeEventListener('keydown', onKey);
  }

  function onKey(event) {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) finish();
  }

  // A loading screen may be shorter than the saved position.
  function restore() {
    if (!pending) return;
    window.scrollTo(0, target);
    if (window.scrollY >= target - 1 || !window.ResizeObserver) finish();
  }

  restore();
  if (pending) {
    observer = new window.ResizeObserver(restore);
    observer.observe(document.body);
    window.addEventListener('wheel', finish, { passive: true });
    window.addEventListener('touchmove', finish, { passive: true });
    window.addEventListener('keydown', onKey);
  }
  window.addEventListener('scroll', remember, { passive: true });
  return () => {
    finish();
    window.removeEventListener('scroll', remember);
  };
}
