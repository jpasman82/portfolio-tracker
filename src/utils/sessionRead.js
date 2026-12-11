import { auth } from '../firebase/config';

// Only share successful reads within the current Firebase sign-in.
export function createSessionRead(load, lifetimeMs) {
  let entry;

  function invalidate() {
    entry = undefined;
  }

  function read({ force = false } = {}) {
    const user = auth.currentUser;
    if (!user) return Promise.reject(new Error('La sesión finalizó.'));
    if (entry?.user === user) {
      if (entry.pending) return entry.pending;
      const age = Date.now() - entry.loadedAt;
      if (!force && age >= 0 && age < lifetimeMs) return Promise.resolve(entry.value);
    }

    const request = { user };
    entry = request;
    request.pending = load().then(value => {
      if (auth.currentUser !== user) throw new Error('Cambió la sesión.');
      // A write may have invalidated this read before the server responded.
      if (entry !== request) return read();
      request.value = value;
      request.loadedAt = Date.now();
      request.pending = null;
      return value;
    }).catch(error => {
      if (entry === request) invalidate();
      throw error;
    });
    return request.pending;
  }

  return { read, invalidate };
}
