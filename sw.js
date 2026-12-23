/* 스마트 전기안전관리 V3 서비스 워커 — 오프라인 정적 캐시 */
const CACHE_VERSION = 'smart-electric-pwa-v3-v2';
const BASE_URL = new URL('./', self.location.href).href;
const APP_SHELL = [
  BASE_URL,
  BASE_URL + 'index.html',
  BASE_URL + 'styles.css',
  BASE_URL + 'app.js',
  BASE_URL + 'manifest.json',
  BASE_URL + 'icons/icon-192.png',
  BASE_URL + 'icons/icon-512.png',
  BASE_URL + 'icons/icon-maskable-512.png',
  BASE_URL + 'icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_VERSION).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // OCR API는 항상 네트워크로 (캐시하지 않음)
  if (url.pathname.startsWith('/api/') || url.pathname.includes('/api/')) return;

  // 페이지 이동(navigation)은 네트워크 우선, 실패 시 캐시된 앱 셸
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then(cache => cache.put(BASE_URL + 'index.html', copy)).catch(() => {});
          }
          return response;
        })
        .catch(() =>
          caches.match(BASE_URL + 'index.html')
            .then(hit => hit || caches.match(BASE_URL))
            .then(hit => hit || new Response(
              '<!doctype html><meta charset="utf-8"><title>오프라인</title><p>오프라인 상태입니다. 인터넷에 연결된 뒤 다시 열어 주세요.</p>',
              { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
            ))
        )
    );
    return;
  }

  // 정적 자산: 캐시 우선, 없으면 네트워크 후 캐시 저장
  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request)
        .then(response => {
          if (response && response.ok && (response.type === 'basic' || response.type === 'default')) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then(cache => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => new Response('오프라인 상태입니다.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        }));
    })
  );
});
