import { useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { NavigationState } from '../utils/navigationState';
import { trackScroll } from '../utils/trackScroll';
import AppBottomNav from './AppBottomNav';

export default function NavigationSession({ enabled, children }) {
  const { pathname } = useLocation();
  const [memory] = useState(() => new Map());
  const [positions] = useState(() => new Map());
  const active = enabled && pathname !== '/login';

  useLayoutEffect(() => {
    if (!active) return;
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    return () => { window.history.scrollRestoration = previous; };
  }, [active]);

  useLayoutEffect(() => {
    if (active) return trackScroll(positions, pathname);
  }, [active, pathname, positions]);

  return (
    <NavigationState.Provider value={memory}>
      {children}
      {active && <AppBottomNav />}
    </NavigationState.Provider>
  );
}
