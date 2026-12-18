/* ==========================================================================
   Mason Talk 서비스 워커
   - 홈 화면 웹앱(PWA) 설치 조건을 채우고, 웹 푸시(iOS 16.4+ 홈 화면 앱)를 받는다.
   - 캐시는 하지 않는다(항상 서버의 최신 파일 사용).
   - 서버(Private)가 보내는 페이로드: { title, body, url, tag, source, item_id, meeting_id }
   ========================================================================== */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function readPayload(event) {
  if (!event.data) return {};
  try {
    return event.data.json() || {};
  } catch {
    try {
      return { body: event.data.text() };
    } catch {
      return {};
    }
  }
}

self.addEventListener('push', (event) => {
  const data = readPayload(event);
  const title = data.title || 'Mason Talk';
  const options = {
    body: data.body || '새 답변이 도착했어요.',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    // 같은 종류의 알림은 한 칸에 모은다(답변마다 쌓여 잠금 화면이 지저분해지지 않게).
    tag: data.tag || 'ai-office',
    renotify: false,
    data: {
      url: data.url || './',
      source: data.source || null,
      item_id: data.item_id || null,
      meeting_id: data.meeting_id || null,
    },
  };
  event.waitUntil(
    self.registration.showNotification(title, options).catch((error) => {
      // 알림 표시가 실패해도 서비스 워커는 죽지 않게 한다.
      console.warn('[sw] showNotification 실패', error);
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const info = event.notification.data || {};
  const target = info.url || './';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if ('focus' in client) {
          // 이미 열린 앱이 있으면 그 창을 올리고, 화면이 새 답변을 바로 불러오게 알린다.
          try {
            client.postMessage({ type: 'push-click', itemId: info.item_id, meetingId: info.meeting_id });
          } catch {
            /* 메시지를 못 보내도 포커스는 한다 */
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      return undefined;
    })()
  );
});

// 구독이 서버에서 만료·교체되면 열린 앱에게 다시 등록하라고 알린다(앱이 VAPID 키로 재구독).
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        try {
          client.postMessage({ type: 'push-resubscribe' });
        } catch {
          /* 무시 */
        }
      }
    })()
  );
});
