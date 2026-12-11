import { createContext, useContext, useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';

export const NavigationState = createContext(null);

export function useNavigationState(name, initial) {
  const memory = useContext(NavigationState);
  const key = useLocation().pathname + ':' + name;
  const [value, setValue] = useState(() => memory.has(key) ? memory.get(key) : initial);

  useLayoutEffect(() => {
    memory.set(key, value);
  }, [memory, key, value]);

  return [value, setValue];
}
