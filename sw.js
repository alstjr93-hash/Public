/* ==========================================================================
   AI 비서실 서비스 워커
   - 지금 하는 일: 홈 화면 웹앱(PWA) 설치 조건을 채우고, 웹 푸시(iOS 16.4+)를
     받을 자리를 열어 둔다. 캐시는 하지 않는다(항상 서버의 최신 파일 사용).
   - 다음 단계: 서버(Private)에 VAPID 키와 구독 저장·발송 API를 붙이면
     아래 'push' 핸들러가 그 알림을 그대로 띄운다.
   ========================================================================== */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'AI 비서실';
  const options = {
    body: data.body || '새 답변이 도착했어요.',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: data.tag || 'ai-office',
    data: { url: data.url || './' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      return undefined;
    })()
  );
});
