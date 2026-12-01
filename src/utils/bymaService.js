// src/utils/bymaService.js
// Usa /api/byma?_path=... para que el token de BYMA quede siempre del lado servidor.

/**
 * GET autenticado a cualquier endpoint de BYMA.
 * @param {string} path  Ej: "/snapshot/v1/equity?group=ACCIONES&..."
 */
export async function bymaGet(path, options) {
  // Convertir /snapshot/v1/equity?group=X en ?_path=snapshot/v1/equity&group=X
  const [pathOnly, qs] = path.replace(/^\//, '').split('?');
  const params = new URLSearchParams(qs);
  params.set('_path', pathOnly);
  const res = await fetch(`/api/byma?${params.toString()}`, options);
  if (!res.ok) {
    throw Object.assign(new Error(`[BYMA] ${res.status} en ${path}`), {
      status: res.status,
      retryAfter: res.headers.get('Retry-After'),
    });
  }
  return res.json();
}
