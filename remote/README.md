# SameReply Remote — мобильный клиент и проверка на устройствах

## Статика для выкладки на сервер под `/app/`

Выкладывать **только** перечисленные ниже 15 файлов (без `proxy.mjs`, `pc-test.mjs`, `allowlist.mjs`, `*.test.mjs`, `.remote-test/` и `README.md`):

| Исходный файл | Путь на сервере | `Content-Type` | Особые заголовки |
| --- | --- | --- | --- |
| `remote/phone.html` | `/app/index.html` | `text/html; charset=utf-8` | см. ниже |
| `remote/phone.mjs` | `/app/phone.mjs` | `application/javascript; charset=utf-8` | |
| `remote/sw.js` | `/app/sw.js` | `application/javascript; charset=utf-8` | **`Service-Worker-Allowed: /`** |
| `remote/sw-core.mjs` | `/app/sw-core.mjs` | `application/javascript; charset=utf-8` | |
| `remote/qr-scanner.mjs` | `/app/qr-scanner.mjs` | `application/javascript; charset=utf-8` | |
| `remote/vendor/jsQR.js` | `/app/vendor/jsQR.js` | `application/javascript; charset=utf-8` | |
| `remote/vendor/jsQR.LICENSE.txt` | `/app/vendor/jsQR.LICENSE.txt` | `text/plain; charset=utf-8` | Apache-2.0 уведомление для `jsQR` |
| `remote/vendor/opus/recorder.min.js` | `/app/vendor/opus/recorder.min.js` | `application/javascript; charset=utf-8` | MIT `opus-recorder` (для iOS/Safari Ogg/Opus) |
| `remote/vendor/opus/encoderWorker.min.js` | `/app/vendor/opus/encoderWorker.min.js` | `application/javascript; charset=utf-8` | Встроенный WASM `libopus` |
| `remote/vendor/opus/LICENSE.md` | `/app/vendor/opus/LICENSE.md` | `text/plain; charset=utf-8` | MIT/BSD уведомления `opus-recorder` / `libopus` / `speexDSP` |
| `remote/pairing-session.mjs` | `/app/pairing-session.mjs` | `application/javascript; charset=utf-8` | |
| `remote/invite.mjs` | `/app/invite.mjs` | `application/javascript; charset=utf-8` | |
| `remote/client.mjs` | `/app/client.mjs` | `application/javascript; charset=utf-8` | |
| `remote/transport.mjs` | `/app/transport.mjs` | `application/javascript; charset=utf-8` | |
| `remote/protocol.mjs` | `/app/protocol.mjs` | `application/javascript; charset=utf-8` | |
| `remote/encoding.mjs` | `/app/encoding.mjs` | `application/javascript; charset=utf-8` | |
| `remote/manifest.webmanifest` | `/app/manifest.webmanifest` | `application/manifest+json; charset=utf-8` | |
| `remote/samereply.svg` | `/app/samereply.svg` | `image/svg+xml` | |

Рекомендуемые заголовки для `/app/`:
- `Cache-Control: no-cache` (чтобы обновления страницы, модулей и `sw.js` сразу подтягивались).
- `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`.
- Обязательно для `/app/sw.js`: `Service-Worker-Allowed: /` (без него браузер не даст зарегистрировать SW со `scope: '/'` для настоящего `public/` в `<iframe src="/">`; в этом случае телефон останется в резервном режиме с кнопкой «Проверить связь»).
- `Content-Security-Policy` для `/app/index.html`:
  `default-src 'self'; script-src 'self'; connect-src 'self' wss://samereply-relay.impria.app; frame-src 'self'; worker-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'`.
- Запрос `GET /app/` (и `GET /app`) должен отдавать `/app/index.html` **без редиректов**, теряющих `#fragment`.

Примечание по iOS и «На экран Домой»:
- На iOS у ярлыка «На экран Домой» отдельное хранилище IndexedDB от вкладки Safari. Откройте ярлык и нажмите **«Сканировать QR»** (работает через `BarcodeDetector` на Android и встроенный `jsQR` на iOS Safari) либо вставьте ссылку приглашения вручную.
- Готового PNG-логотипа SameReply в `public/` нет, используется `samereply.svg`.

## Как работает связка (этап C)

1. Телефон сканирует QR (из окна настроек Electron «Телефон → Подключить телефон»), подключается через `createPairingSession`, показывает 6-значный сверочный код и **не** сохраняет пару до нажатия «Подтвердить» на ПК.
2. После `pair_approved` пара сохраняется в IndexedDB. Страница `/app/` остаётся владельцем WebSocket/канала, регистрирует `/app/sw.js` со `scope: '/'`, проверяет `GET /api/status` через SW и открывает настоящий интерфейс SameReply с ПК в `<iframe src="/">`.
3. `sw.js` пропускает `/relay`, `/app` и `/app/*` напрямую на сервер, а всё остальное (`/`, статика `public/`, `/api/*`, `EventSource('/api/events')`) проксирует через `MessageChannel` в `/app/` → шифрованный канал → ПК.
4. При «Забыть устройство» на ПК телефон получает `pair_revoked`, закрывает `iframe`/SSE и очищает IndexedDB.
5. При возврате из фона (`visibilitychange` / `pageshow` / `online`) соединение сразу пробует переподключиться и шлёт синтетическое `data: changed` в SSE, чтобы интерфейс перечитал состояние.

## Формат приглашения

- По умолчанию используется компактное бинарное приглашение v2 (`0x02`, `relayId`, сырые `mobileToken`, `desktopHash`, `desktopKey` X/Y без `0x04`, `secret`, `expiresAt` uint64; `pair` вычисляется на телефоне по `SHA-256`) во фрагменте `#...` ссылки.
- `invite.mjs` сохраняет обратную совместимость со старым JSON (сырым и base64url).

## Тестовый запуск без Electron (`pc-test.mjs`)

```sh
node remote/pc-test.mjs
```

- Запускает демо-данные в памяти (`startDialog({ demoLocale: 'ru' })`) и локальную одноразовую страницу спаривания на `127.0.0.1` (`--new` для нового QR, `--png` для PNG, `--terminal` для QR в терминале).
- По умолчанию `RELAY_URL=wss://samereply-relay.impria.app/relay`.
- Примечание: `pc-test.mjs` использует транспорт напрямую без окна подтверждения; для проверки сверочного кода и «Забыть устройство» используйте окно настроек Electron.
