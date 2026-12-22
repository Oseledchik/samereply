# SameReply Remote v1

Статус: согласовано для этапа 1 (`remote/`). `relay/`, `server.mjs` и `public/` не изменяются.

Надстройка поверх [docs/relay-protocol.md](relay-protocol.md) для проксирования HTTP/SSE-интерфейса SameReply (`public/`) с телефона на локальный `server.mjs` ПК через `wss://`. Общая библиотека (`remote/`) — чистые ES-модули на стандартных Web API (`globalThis.crypto.subtle`, `Uint8Array`, `TextEncoder`/`TextDecoder`, `WebSocket`), без `node:*` и `Buffer`.

## 1. Совместимость с текущим `relay/`

Текущий ретранслятор (`relay/core.mjs`, `relay/server.mjs`, `relay/websocket.mjs`) проверяет только текстовый кадр `connect` и пересылает любые бинарные кадры размером `25..65 536` байт без разбора содержимого. Правки `relay/` не требуются.

Используемые типы бинарных кадров:
- `0x01` — первичное приветствие QR-спаривания (`94` байта, как в `relay-protocol.md`).
- `0x02` — зашифрованные прикладные кадры (`0x02 || sequence[8] || ciphertext || tag[16]`, до `65 536` байт; полезная нагрузка открытого текста — до `65 511` байт).
- `0x03` — эфемерное ECDH-рукопожатие при каждом подключении (`132` байта, см. §3).

## 2. Срок QR 120 с и одноразовость приглашения

1. ПК создаёт маршрут (`desktopToken`, `mobileToken`, `D`, `M`, `pair`), пару ECDH P-256, 32-байтовый `secret` и локальный срок `expiresAt = now + 120 000` (TTL **120 с**).
2. QR содержит `{v:1, relay, pair, mobileToken, desktopHash, desktopKey, secret, expiresAt}`. Поле `expiresAt` справочное для интерфейса телефона; окончательно срок проверяет только ПК по своим часам.
3. Состояние приглашения на ПК: `waiting → hello_accepted → confirmed` (или `expired`):
   - По истечении 120 с (до перехода в `confirmed`) любой `0x01` и незавершённое подтверждение отклоняются, секрет и ключи приглашения удаляются.
   - Первый корректный `0x01` (`AES-GCM` под `secret` и `aad`) переводит приглашение в `hello_accepted`. ПК запоминает SHA-256 от точного кадра `0x01`, выводит ключи подтверждения (`tx1/rx1` по `relay-protocol.md`) и долгосрочный `pairingKey = HKDF-SHA-256(ECDH_shared, salt=pair, info="SameReply remote pairing v1")`, шифрует **один раз** UTF-8 `{"op":"paired"}` в кадр `0x02` (`sequence = 1`) и сохраняет готовый зашифрованный буфер.
   - Любой *другой* `0x01` после `hello_accepted` отклоняется. Точный повтор того же `0x01` до истечения TTL и до `confirmed` возвращает **тот же сохранённый зашифрованный буфер** `{"op":"paired"}` (без повторного шифрования под тем же IV).
   - Телефон расшифровывает `{"op":"paired"}`, выводит `pairingKey`, удаляет `secret`, `hello` и ключи подтверждения, и сразу начинает эфемерное рукопожатие `0x03` (§3).
   - Первый валидный `0x03` от телефона (доказывающий знание `pairingKey` и получение `{"op":"paired"}`) переводит приглашение в `confirmed`: ПК удаляет `secret`, хеш `hello`, кэш `paired`, ключи `tx1/rx1` и приватный ключ приглашения. После этого любые `0x01` отклоняются.
   - Сохраняется только запись пары: `{ pair, side, ownToken, peerHash, pairingKey }` (на этапе 1 — в памяти или через переданный адаптер хранилища).

## 3. Новый ECDH на каждое подключение и отказ от дискового `sequence`

Счётчик `sequence` AES-256-GCM не хранится на диске. На **каждое** новое подключение (и после спаривания, и при переподключении, и после перезапуска) выполняется новое эфемерное ECDH-рукопожатие:

1. После `{"v":1,"op":"connected"}` (и при первичном спаривании — после получения `{"op":"paired"}` телефоном) обе стороны генерируют свежую эфемерную пару ECDH P-256 (`ePriv`, `ePub`) и 32 случайных байта `nonce`, затем отправляют кадр `0x03` (**132 байта**):

   ```text
   0x03 (1) || version=0x01 (1) || side (1: 0x01=desktop, 0x02=mobile)
   || nonce[32] || ePub[65, uncompressed P-256] || mac[32]
   ```

   где:
   - `authKey(side) = HKDF-SHA-256(pairingKey, salt=pair, info="SameReply remote hs-auth v1\0" || side_str)` (`"desktop"` или `"mobile"`),
   - `mac = HMAC-SHA-256(authKey(side), frame[0..99] || pair[32])`.

2. Проверив `version`, `side`, длину `132`, `mac` за постоянное время и свежесть `nonce` (LRU в памяти на 64 записи), стороны вычисляют:
   - `transcript = SHA-256("SameReply remote hs v1\0" || pair[32] || mobileNonce[32] || mobileEPub[65] || desktopNonce[32] || desktopEPub[65])` (фиксированный порядок `mobile`, затем `desktop`);
   - `shared = ECDH(ownEPriv, peerEPub)` (32 байта);
   - ключи `txKey` / `rxKey` (AES-256-GCM) через HKDF-SHA-256 от `shared` с `salt = transcript` и `info = "SameReply relay data v1\0" || sender_side`.
   - `txSeq` и `rxLast` живут только в оперативной памяти: отправка с `1`, приём строго `seq > rxLast` (обновление только после успешной проверки GCM-тега). При достижении `txSeq >= 2^32` клиент переподключается для смены ключей.

3. **Подтверждение свежести (`SESSION_READY`)**: первым кадром `0x02` (`sequence = 1`) каждая сторона отправляет `SESSION_READY` с `transcript` (base64url), `epochId` и `lastRxMsgSeq`. Прикладные сообщения не обрабатываются и не отправляются, пока встречный `SESSION_READY` не расшифрован и его `transcript` не совпал.

4. **Одностороннее переподключение**: если сторона осталась на старом WebSocket и получает новый валидный `0x03` с другим `nonce`, она создаёт `pending`-рукопожатие, не разрывая активную сессию, и переключает ключи только после валидного `SESSION_READY` (`seq=1`) от партнёра. Старый повторённый `0x03` не способен ни прочитать трафик, ни сбросить живую сессию. Повторные `0x03` ограничиваются по частоте (до 2/с).

5. Таймаут рукопожатия — `10 с`, затем переподключение со случайной задержкой по `relay-protocol.md` (`0..min(30 000, 250 × 2^n)` мс; остановка при `AUTH`, `VERSION`, `REPLACED`).

## 4. Формат прикладных сообщений и фрагментация внутри `0x02`

Максимальный кадр WebSocket — `65 536` байт. Минус `9` байт заголовка `0x02` (`1 + 8`) и `16` байт тега GCM = **`65 511` байт** открытого текста.

Каждый открытый текст внутри `0x02` начинается с фиксированного **20-байтового заголовка** (big-endian):

```text
version:    uint8   (0x01)
kind:       uint8   (тип сообщения)
flags:      uint8   (bit 0 = FIRST, bit 1 = LAST, bit 2 = JSON, bit 3 = EOF; остальные 0)
reserved:   uint8   (0x00)
streamId:   uint32  (0 — служебные кадры соединения; 1..2^32-1 — HTTP-запрос/ответ/SSE)
msgSeq:     uint32  (номер прикладного сообщения направления, с 1; для ACK и дедупликации)
partIndex:  uint32  (индекс фрагмента внутри сообщения/тела, 0-based)
payloadLen: uint32  (0..65491)
payload:    uint8[payloadLen]
```

Максимальная полезная нагрузка на один кадр: **`65 491` байт** (~63.96 КиБ; 5 МиБ ≈ 81 кадр, 10 МиБ ≈ 161 кадр). Бинарные тела передаются напрямую без base64.

Типы `kind`:

| Код | Название | Направление | Содержимое `payload` |
| --- | --- | --- | --- |
| `0x01` | `SESSION_READY` | оба | JSON `{ transcript, epochId, lastRxMsgSeq }` (первый кадр сессии `seq=1`, `streamId=0`) |
| `0x02` | `ACK` | оба | JSON `{ rxMsgSeq, gap? }` (кумулятивное подтверждение непрерывно принятых `msgSeq`) |
| `0x03` | `HTTP_REQ` | mobile → desktop | JSON `{ reqId, method, path, headers, hasBody, bodyLength? }` (`headers` ≤ 16 КиБ) |
| `0x04` | `HTTP_RES` | desktop → mobile | JSON `{ status, headers, hasBody, bodyLength?, sse? }` |
| `0x05` | `BODY_CHUNK` | оба | сырые байты тела; `flags & EOF` (bit 3) завершает поток тела |
| `0x06` | `SSE_EVENT` | desktop → mobile | JSON `{ eventId, event?, data }` либо `{ keepalive: true }` |
| `0x07` | `STREAM_END` | оба | JSON `{ ok?, code?, message? }` (завершение потока / ошибка прокси / 403) |
| `0x08` | `STREAM_ABORT` | mobile → desktop | JSON `{ reason? }` (отмена запроса или закрытие SSE телефоном) |
| `0x0A` | `ERROR` | оба | JSON `{ code, message }` (ошибка соединения вне потока) |

Отправка идёт через единую FIFO-очередь (служебные `SESSION_READY` и `ACK` отправляются напрямую в начале сессии/по необходимости) с клиентским token bucket под лимит ретранслятора (`20` / `20 кадров/с`). При `RATE_LIMIT` отправка приостанавливается и неподтверждённые сообщения перешифровываются и пересылаются **с новым `0x02 sequence`**.

Лимиты тел: по умолчанию `96 KiB`; `10 MiB` для `POST /api/chats/:id/files`, `POST /api/chats/:id/dictation` и `POST /api/voice/test`; `42 MiB` для `POST /api/contacts/:id/draft` (под лимит `server.mjs`: base64 от `30 MiB` + `32 KiB`). Ответы файлов передаются потоково фрагментами `BODY_CHUNK` (поддержка `Range`/`206` для аудио). Буфер сборки одного фрагментированного JSON-сообщения — не более `1 MiB`.

## 5. Потеря связи, ACK и отсутствие дублей

1. Каждое надёжное сообщение (кроме `SESSION_READY` и `ACK`) получает монотонный `msgSeq` направления и хранится в буфере до получения `ACK` (`rxMsgSeq >= msgSeq`).
2. Для больших тел отправитель держит окно не более `16` неподтверждённых `BODY_CHUNK` (~1 МиБ). `ACK` отправляется коалесом (до 8 кадров / 100 мс / сразу при завершении сообщения или обнаружении пропуска с `gap: true`).
3. При временном обрыве в той же `epochId` стороны после `SESSION_READY` досылают неподтверждённые сообщения с `msgSeq > peerLastRxMsgSeq` под новыми ключами и новым `0x02 sequence`. Получатель принимает строго `msgSeq === rxLastMsgSeq + 1` и отбрасывает дубли.
4. **Дедупликация HTTP**: ПК хранит в памяти LRU-кэш `reqId` в рамках эпохи (256 записей / 5 мин, тела ответов до 256 KiB), поэтому повтор `POST` с тем же `reqId` не выполняется повторно на `server.mjs`.
5. **Смена `epochId` (перезапуск процесса)**: буферы и LRU-кэш `reqId` сбрасываются; телефон автоматически повторяет только идемпотентные `GET`, а `POST` не переотправляет вслепую.
6. **SSE `/api/events`**: при переподключении в той же эпохе неподтверждённые `SSE_EVENT` досылаются; при переполнении буфера или смене эпохи ПК шлёт `{ data: 'changed' }`, чтобы интерфейс перечитал состояние.

## 6. Токен сессии и фильтрация заголовков

- `X-Dialog-Session` (`sessionToken`) никогда не покидает ПК.
- Прокси на ПК сам подставляет `Host: 127.0.0.1:<port>`, `Origin: http://127.0.0.1:<port>` (для `POST`) и `X-Dialog-Session`.
- Из входящих заголовков вырезаются все заголовки вне allowlist (`content-type`, `x-file-name`, `range`, `accept`).
- В ответе пропускаются только `content-type`, `content-disposition`, `content-range`, `accept-ranges`, `cross-origin-resource-policy`, `cache-control`, `x-content-type-options`.
- Перед проверкой allowlist путь строго проверяется: только `/api/...`, запрещены `..`, `\`, `%2e`, `%2f`, `%5c`, `%00`, `//`, `#`, управляющие символы и лишние query-параметры.

## 7. Утверждённый allowlist маршрутов (этап 1, default-deny → 403)

- `GET`: `/api/status` (ответ 1:1 с локальным `server.mjs`), `/api/board` (`q, view, status`), `/api/chats/:id` (`before, after, from, tail, files`), `/api/chats/:id/files/:file` (с `Range`), `/api/events` (SSE), `/api/languages`, `/api/interface`, `/api/guide`, `/api/layout`, `/api/address-book` (`q`), `/api/contacts/:id/merge-candidates`.
- `POST` (переписка, файлы, голос): `/api/chats/:id/files` (`application/octet-stream`, ≤ 10 MiB), `/api/chats/:id/dictation` (`application/octet-stream`, ≤ 10 MiB), `/api/chats/:id/read`, `/api/chats/:id/files/:file/remove`, `/api/contacts/:id/draft` (JSON ≤ 42 MiB), `/api/drafts/:id/{edit,edit-translation,delete,translate,send}`, `/api/messages/:id/{retry-translation,retry-voice}`.
- `POST` (настройки интерфейса и голоса без секретов): `/api/languages`, `/api/interface`, `/api/sound`, `/api/layout`, `/api/guide`, `/api/guide/progress`, `/api/guide/tour`, `/api/voice/preferences`, `/api/voice/test` (`application/octet-stream`, ≤ 10 MiB).
- **Запрещено**: `/auth/callback`, `/api/translation/*`, `/api/whatsapp/*`, `/api/email/*`, `/api/voice/install`, `/api/store/*`, `/api/license/*`, создание/изменение/удаление контактов и `exit`, воронки (`lanes`), мутации адресной книги, статика и любые неизвестные пути/методы.

## 8. Отложено до боевой версии

- Ротация маршрута `pair1 → pair2` после спаривания (чтобы утечка QR после спаривания не позволяла вытеснить телефон с рабочего маршрута `REPLACED`).
- 6-значный код сверки `SAS` на ПК и телефоне перед активацией пары (защита от перехвата QR до сканирования).
- Проверка TTL QR и одноразовости `mobileToken1` на стороне самого ретранслятора (`relay/`).
- Приоритизация очередей кадров поверх единой FIFO-очереди (если загрузка файлов начнёт ощутимо задерживать мелкие запросы/SSE).

Состав статики для выкладки под `/app/` и инструкция тестового запуска на устройствах: [remote/README.md](../remote/README.md).

## 9. Этап 2: настоящий интерфейс `public/` на телефоне (дизайн на согласование)

Статус: черновик дизайна до кода. `relay/`, `server.mjs` и `public/` не изменяются; новых зависимостей нет.

### 9.1. Получение UI с ПК через Service Worker (без копии `public/` на сервере)
- **Архитектура «владелец + iframe»**: страница `/app/` остаётся живым владельцем WebSocket, `pairing` (IndexedDB), `createRemoteClient`, переподключения и обработки `visibilitychange`/`online`. После готовности канала (`/api/status` ответил) `/app/` открывает настоящий интерфейс SameReply в полноэкранном `<iframe src="/">` того же origin `https://samereply-relay.impria.app`.
  - Почему не верхнеуровневый переход на `/`: переход выгрузит `/app/` и оборвёт WebSocket.
  - Почему не WebSocket внутри SW: iOS Safari и Android Chrome выгружают простаивающий SW через ~30–180 с, обрывая живой сокет даже при открытом экране.
  - Почему не `SharedWorker`: ненадёжная поддержка на iOS Safari / standalone.
- **Scope и заголовки SW**: `/app/sw.js` регистрируется со `scope: '/'`, сервер отдаёт `/app/sw.js` с заголовками `Service-Worker-Allowed: /`, `Content-Type: application/javascript; charset=utf-8`, `Cache-Control: no-cache`.
- **Разделение путей origin (без конфликтов с `public/`)**:
  - Всегда идут напрямую на сервер (SW делает pass-through): `/relay` (WebSocket), `/app`, `/app/*` (включая `/app/sw.js`, `/app/manifest.webmanifest`, `/app/samereply.svg`).
  - Всё остальное (`/` → `/index.html`, `/style.css`, `/app.js`, `/fonts/*`, `/icons/*`, `/samereply.svg`, `/api/*`, `/api/events`) перехватывается `sw.js` и проксируется через `MessageChannel` в страницу-владелец `/app/` → шифрованный канал → `proxy.mjs` → локальный `server.mjs`.
  - Правки `public/` не требуются: `public/index.html` содержит абсолютные пути (`/style.css`, `/app.js`, `/samereply.svg`, `/icons/email.svg`, `/icons/whatsapp.svg`) и относительные (`icons/chatgpt.svg`, `./*.js`), `public/style.css` — `url("/fonts/nunito-wordmark-900.woff2")`; все они корректно разрешаются от `/` внутри iframe.
- **CSP для ответа `/` из SW**: `server.mjs` отдаёт `frame-ancestors 'none'`. `proxy.mjs` не пересылает заголовок `Content-Security-Policy` от `server.mjs` (его нет в allowlist заголовков ответа). `sw.js` выставляет собственный CSP на ответы HTML: `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'`.
- **Поток `EventSource('/api/events')`**: `sw.js` перехватывает `GET /api/events`, запрашивает открытие потока у `/app/` через `MessageChannel` и возвращает `Response(ReadableStream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } })`, записывая `data: ...\n\n` / `event: incoming\ndata: new\n\n` / `: keepalive\n\n`. При обрыве/возврате из фона SW закрывает или переоткрывает поток, а `/app/` при восстановлении канала шлёт синтетическое `data: changed\n\n`.
- **Кэширование статики**: по умолчанию на первом прогоне этапа 2 без постоянного кэша (при ~17 кадрах/с весь `public/` ~650 КиБ занимает ~20–25 кадров, ≈1.5 с холодной загрузки); при желании позже можно добавить кэш в памяти сессии с привязкой к `version` из `/api/status`, чтобы UI всегда совпадал с движком ПК.
- **Сценарии с `<a target="_blank">` для вложений (`/api/chats/:id/files/:file`)**: в обычной вкладке новая вкладка попадает под `scope: '/'` SW и открывается через живой `/app/`; на iOS standalone ссылка `_blank` может уйти в Safari без доступа к SW/IndexedDB ярлыка (риск этапа 2; при необходимости позже — `blob:`-просмотр внутри iframe).

### 9.2. Инвентаризация `public/` вне Electron (что деградирует и как)

| Механизм / файл | Поведение на телефоне вне Electron | Деградация (без падения) |
| --- | --- | --- |
| `window.dialogDesktop` (`desktop-preload.cjs`: `openWorkspace`, `saveBackup`, `restoreBackup`, `openDemo`, `openPractice`, `onPracticeClosed`, `reviewShortcut`, `desktopUpdate`, `onWindowHidden`, `onLicenseLink`, `claimLicenseLink`) | `undefined` | Везде в `public/app.js`, `send-delay.js`, `website-tools.js` уже стоят проверки `if (desktop)` / `desktop?.` / `if (window.dialogDesktop)`: `/layout` заменяется на `localStorage`, `saveSameReplyDrafts`/`prepareSameReplyUpdate`/`setSameReplyRestoring` не регистрируются, автопоказ приветствия `/guide` пропускается, кнопки обновлений скрыты (`!desktopUpdate`). Падений нет. |
| Нативные диалоги / `confirm`/`alert`/`prompt` | Не используются (`<dialog>` HTML) | Поддерживаются в iOS Safari 15.4+ и Android Chrome. |
| `input[type="file"]` (`#files-input`, `#book-file`) и drag-and-drop | `#files-input` работает через `POST /api/contacts/:id/draft` (разрешён); drag-and-drop недоступен; `/api/address-book/preview-file` вернёт `403` | Ошибка `403` показывается штатным `showError`; без падений. |
| Лицензия, оплата, обновления (`send-delay.js`, `website-tools.js`) | В демо-режиме скрыты (`storeAvailable=false`, `websiteLicense=false`). В реальном режиме `/api/store/*` и `/api/license/*` закрыты `403` | `send-delay.js` перехватывает ошибку и показывает `unavailable` без падения; для не-демо режима бесплатной задержки понадобится либо активный Plus на ПК, либо отдельное решение. |
| Запись микрофона (`public/microphone.js`: `MediaRecorder` с `mimeType: 'audio/webm;codecs=opus'`) | На iOS Safari WebM/Opus может не поддерживаться `MediaRecorder` (выбросит `DOMException`); `enumerateDevices()` скрывает имена до разрешения | Ошибка перехватывается и показывается как «Не удалось записать звук.»; при отсутствии API кнопка микрофона отключается. Для реальной записи с iOS позже потребуется согласованная правка `public/microphone.js` (fallback на `audio/mp4` + перекодировка на ПК). |
| Воспроизведение `audio/ogg` (Opus) в `<audio>` | На Android Chrome работает; на iOS Safari `audio/ogg` исторически не поддерживается | Плеер ловит `error` и показывает «Не удалось воспроизвести аудио.» (без падения); позже понадобится транскодирование/fallback для iOS. |
| Звук уведомлений (`AudioContext` chime) | На мобильных заблокирован до первого касания пользователя | В `public/app.js` обёрнут в `try/catch`. |
| Буфер обмена (`navigator.clipboard`) | В `public/` не используется | Штатные копирование/вставка ОС работают в `<textarea>`. |
| Popover API (`#emoji-picker`, `#mic-options`, `#context-coach`) | Работает в iOS Safari 17+ / Android Chrome 114+ | На более старых версиях вызовы защищены `?.hidePopover?.()`. |
| Запрещённые маршруты настроек (WhatsApp/Email/ИИ/контакты/`exit`/`lanes`) | Возвращают `403` с ПК | Отображаются штатным `showError` без падения интерфейса. |

### 9.3. Минимальное расширение allowlist для статики UI (`GET`)
- Разрешить только `GET` для файлов из `public/` со строгой проверкой:
  - `/` (маппится строго на `/index.html`);
  - пути вне `/api/`, `/auth/`, `/relay`, `/app/` (и не `/app`), без query-строки (`?`), без `#`, `\`, `..`, `//`, `%2e`, `%2f`, `%5c`, `%00`, управляющих символов; длина ≤ `256`;
  - каждый сегмент соответствует `^[A-Za-z0-9._-]+$`;
  - допустимые расширения (нижний регистр): `.html`, `.js`, `.css`, `.svg`, `.png`, `.woff2`, `.json`, `.ico`.
- Дополнительная защита на ПК (`proxy.mjs`): перед проксированием в `server.mjs` (или при проверке) путь резолвится относительно `publicDir` и проверяется через `realpath` / префикс `publicDir + path.sep` — любая попытка выйти за пределы `public/` (включая симлинки) отклоняется `403` без обращения к `server.mjs`.
- Всё остальное (`POST` на статику, любые другие расширения, `/auth/*`, `/api/translation/*`, `/api/whatsapp/*`, `/api/email/*`, `/api/voice/install`, `/api/store/*`, `/api/license/*`, контакты/`exit`/`lanes`/адресная книга) остаётся default-deny (`403`).

### 9.4. Надёжность в фоне (iOS Safari / Android Chrome)
- В странице-владельце `/app/` обрабатываются `visibilitychange` (когда вкладка снова видима), `pageshow` и `online`:
  - Если WebSocket закрыт или в `reconnecting` — сбросить задержку backoff (`attempt = 0`) и немедленно переподключиться.
  - После успешного `SESSION_READY` после возврата из фона (или смены `epochId`) `/app/` отправляет в открытый SSE-поток `/api/events` синтетическое `data: changed\n\n`, чтобы `public/app.js` перечитал `board`, `chat` и `status`.
- Пока канала нет, `/app/` показывает тонкую неблокирующую плашку «нет связи с ПК · переподключаюсь» поверх iframe; если SW не получает ответ от `/app/` за таймаут (например, 15 с), возвращает `503`/`504` вместо вечного ожидания.
- При уходе в фон `public/app.js` уже вызывает `flushDrafts()`; при обрыве посреди `POST` защищают `msgSeq` + LRU `reqId` на ПК.

### 9.5. Хранение пары и сканер QR внутри ярлыка «На экран Домой»
- Пара хранится в IndexedDB страницы-владельца `/app/`. На iOS у ярлыка «На экран Домой» отдельное хранилище от Safari, поэтому спаривание должно выполняться прямо из ярлыка.
- Предлагаемый подход для сканера камерой (`getUserMedia({ video: { facingMode: 'environment' } })` + `<canvas>`):
  1. Сначала пробовать встроенный `BarcodeDetector` (`formats: ['qr_code']`) — 0 КиБ, работает в Android Chrome.
  2. Запасной вариант для iOS Safari: библиотека **`jsqr`** (npm, ориентир версии `1.4.0`, лицензия `Apache-2.0`, 0 зависимостей, ~260 КиБ исходник / ~55 КиБ minified / ~14 КиБ gzip; точную версию и размер проверить в npm после твоего согласования на установку). *Библиотека пока не устанавливается.*
  3. До согласования и при отказе в доступе к камере остаётся существующее запасное поле вставки ссылки/JSON.
- Декодированная ссылка передаётся в уже существующий `parseInviteInput()` (компактный v2 и старый JSON).

### 9.6. Требуемые решения для старта кода этапа 2
1. Утверждаешь ли схему «владелец `/app/` + `<iframe src="/">` + `sw.js` со `scope: '/'` (`Service-Worker-Allowed: /`)»?
2. Утверждаешь ли расширение allowlist только на чтение статики из `public/` с указанными 8 расширениями и проверкой `realpath`?
3. Разрешаешь ли добавить `jsqr` для сканера QR в iOS ярлыке (или на этапе 2 оставляем `BarcodeDetector` + вставку ссылки без новых зависимостей)?
4. Откладываем ли правки `public/microphone.js` (WebM/Opus на iOS) и транскодирование `audio/ogg` на отдельный этап, чтобы сейчас не трогать `public/`?
