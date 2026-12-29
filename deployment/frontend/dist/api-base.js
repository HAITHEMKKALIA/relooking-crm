(() => {
  'use strict';
  const base = String(window.__RELOOKING_API_BASE__ || '').replace(/\/+$/, '');
  if (!base) return;
  const nativeFetch = window.fetch.bind(window);

  function addToken(headers) {
    if (headers.has('Authorization')) return;
    try {
      const token = localStorage.getItem('relooking_session_token');
      if (token) headers.set('Authorization', 'Bearer ' + token);
    } catch (_) {}
  }

  window.fetch = (input, init = {}) => {
    const originalUrl = input instanceof Request ? input.url : input;
    let path = null;
    if (typeof originalUrl === 'string' && originalUrl.startsWith('/api/')) {
      path = originalUrl;
    } else if (input instanceof Request) {
      const url = new URL(originalUrl);
      if (url.origin === location.origin && url.pathname.startsWith('/api/')) {
        path = url.pathname + url.search;
      }
    }
    if (!path) return nativeFetch(input, init);

    if (input instanceof Request) {
      const headers = new Headers(input.headers);
      if (init.headers) new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      addToken(headers);
      const request = new Request(base + path, input, { ...init, headers, credentials: 'omit' });
      return nativeFetch(request);
    }

    const headers = new Headers(init.headers || {});
    addToken(headers);
    return nativeFetch(base + path, { ...init, headers, credentials: 'omit' });
  };
})();
