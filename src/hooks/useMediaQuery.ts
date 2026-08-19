import { useEffect, useState } from 'react';

/**
 * useMediaQuery — subscribe to a CSS media query.
 *
 * The initial value is read **synchronously** from `matchMedia` so the first
 * render already reflects the real viewport. This matters for layout decisions
 * that mount/unmount expensive subtrees (e.g. a resizable split that contains a
 * MapLibre canvas): a false-then-true flip on mount would tear down and rebuild
 * the map mid-initialization, leaving it blank. Safe here because this is a
 * client-only (Vite) SPA — `window` always exists — but we guard for `window`
 * to stay resilient to any non-DOM rendering.
 */
function getMatch(query: string): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia(query).matches;
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => getMatch(query));

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}
