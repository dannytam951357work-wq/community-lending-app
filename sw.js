/**
 * 桌遊及繪本外借管理系統 — Service Worker（v0.4.0）
 *
 * 功能：
 * - 即使網頁已關閉，仍可接收來自 Google Apps Script（RFC 8292 VAPID）的 Web Push 到期提醒。
 * - 收到推播喚醒訊號後，使用本裝置專屬唯讀 pullToken 向後端拉取通知標題與內容（不含密碼或個人資料）。
 * - 點擊通知直接開啟外借管理系統的「即將到期」清單（若登入已失效，前端會先要求輸入通行密碼）。
 */

const SW_CONFIG_CACHE = 'lending-sw-config-v1';
const SW_CONFIG_KEY = '/__lending_sw_push_config__';
const DEFAULT_TITLE = '桌遊及繪本外借到期提醒';
const DEFAULT_BODY = '有外借物品即將到期，請點擊查看外借清單。';
const DEFAULT_URL = './?view=loans&filter=due_soon';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

async function readPushConfig() {
  try {
    const cache = await caches.open(SW_CONFIG_CACHE);
    const resp = await cache.match(SW_CONFIG_KEY);
    if (!resp) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

async function fetchNotificationPayload(cfg) {
  if (!cfg || !cfg.apiUrl || !cfg.deviceId || !cfg.pullToken) {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch(cfg.apiUrl, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action: 'getPendingNotification',
        payload: {
          deviceId: cfg.deviceId,
          pullToken: cfg.pullToken,
        },
      }),
      signal: controller.signal,
    });
    const text = await resp.text();
    const data = JSON.parse(text);
    if (data && data.ok) {
      return {
        title: data.title || DEFAULT_TITLE,
        body: data.body || DEFAULT_BODY,
        url: data.url || DEFAULT_URL,
        tag: data.tag || 'lending-due-reminder',
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let payload = null;

      // 若推播本身帶有 JSON payload 則優先採用，否則向後端拉取最新待發送通知
      if (event.data) {
        try {
          const parsed = event.data.json();
          if (parsed && (parsed.title || parsed.body)) {
            payload = {
              title: parsed.title || DEFAULT_TITLE,
              body: parsed.body || DEFAULT_BODY,
              url: parsed.url || DEFAULT_URL,
              tag: parsed.tag || 'lending-due-reminder',
            };
          }
        } catch {
          // ignore non-JSON payload
        }
      }

      if (!payload) {
        const cfg = await readPushConfig();
        payload = await fetchNotificationPayload(cfg);
      }

      const finalPayload = payload || {
        title: DEFAULT_TITLE,
        body: DEFAULT_BODY,
        url: DEFAULT_URL,
        tag: 'lending-due-reminder',
      };

      await self.registration.showNotification(finalPayload.title, {
        body: finalPayload.body,
        tag: finalPayload.tag,
        renotify: true,
        data: { url: finalPayload.url },
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetRelUrl = (event.notification.data && event.notification.data.url) || DEFAULT_URL;
  const targetAbsUrl = new URL(targetRelUrl, self.registration.scope).href;

  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of allClients) {
        if (client.url.startsWith(self.registration.scope) && 'focus' in client) {
          if ('navigate' in client) {
            try {
              await client.navigate(targetAbsUrl);
            } catch {
              // ignore navigation error
            }
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetAbsUrl);
      }
      return null;
    })()
  );
});
