const style = `
.logo{display:flex;align-items:center}.logo svg{margin-right:.55rem}.logo:hover{text-decoration:none}
main{max-width:760px;margin:0 auto;padding:42px 0;overflow-wrap:anywhere}
small{color:#85ced1;font-size:13px;letter-spacing:.04em}
h1{margin:12px 0 20px;font-size:clamp(28px,4.15vw,46px);line-height:1.13}
h2{font-size:clamp(22px,2.5vw,28px);letter-spacing:-.035em;line-height:1.2;margin:1.5em 0 .55em}
p,li{font-size:17px;line-height:1.6;color:#c1d1df}
p{margin:.85em 0}
.lead{font-size:19px;color:#e5edf5}
b{color:#eff6fb;font-weight:650}
main a{text-underline-offset:3px}
hr{margin:2.2rem 0;border:0;border-top:1px solid var(--line)}
.lock-demo{border:1px solid #3c5867;border-radius:16px;margin:18px 0;background:#0c1825;overflow:hidden}
.lock-row{display:grid;grid-template-columns:172px 1fr;align-items:baseline;gap:14px;padding:18px 22px}
.lock-row+.lock-row{border-top:1px solid #31544f;background:#112927}
.lock-row p{margin:0;font-size:16px;line-height:1.53}
.badge{display:inline-flex;justify-self:start;align-items:center;gap:6px;padding:5px 9px;border-radius:7px;border:1px solid #384f62;background:#101e2c;font-size:14px;color:#c1d1df;font-weight:600}
.badge.closed{color:var(--mint);background:#18312e;border-color:#47796f}
.badge svg{flex:none}
.note{border-left:2px solid #85ced1;padding-left:16px;font-size:16px}
ul{padding-left:22px}li{margin-bottom:7px}li::marker{color:var(--mint)}
@media(max-width:42rem){
  main{padding:28px 0}h1{font-size:clamp(21px,6.7vw,34px)}small{font-size:12px;letter-spacing:normal}
  p,li{font-size:16px}.lead{font-size:17px}
  .lock-row{grid-template-columns:1fr;gap:10px;padding:16px}
}
`;

const logo = `<svg aria-hidden="true" width="36" height="36" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect x="4" y="4" width="120" height="120" rx="29" fill="#13263a"/>
  <rect x="4.75" y="4.75" width="118.5" height="118.5" rx="28" fill="none" stroke="#31506a" stroke-width="1.5"/>
  <path fill="#a6e6cd" d="M38 27h35a15 15 0 0 1 15 15v15a15 15 0 0 1-15 15H44L23 85V42a15 15 0 0 1 15-15Z"/>
  <path fill="#85ced1" stroke="#13263a" stroke-width="5" stroke-linejoin="round" d="M90 101H55a15 15 0 0 1-15-15V71a15 15 0 0 1 15-15h29l21-13v43a15 15 0 0 1-15 15Z"/>
  <path d="M41 43h21M66 80h21" stroke="#13263a" stroke-linecap="round" stroke-width="6"/>
</svg>`;

const copy = {
  en: {
    date: "SameReply for Mac and Windows · December 27, 2026",
    title: "Privacy Policy",
    lead: "Your chat history stays on your computer. SameReply does not send it to the developer. If you enable AI translation, the app sends text directly to the service you choose.",
    lockTitle: "How to turn off AI for one chat",
    lockIntro: "Click the lock at the top of the chat. SameReply remembers your choice for that conversation only.",
    unlocked: "Unlocked",
    unlockedText: "The lock is open by default. When translation is on, the AI service may receive incoming messages before you open the chat. It may also receive your draft while you type.",
    locked: "No AI",
    lockedText: "SameReply does not send new messages, drafts, captions or voice message transcripts from this chat to the AI service. You can still send files and reply without translation.",
    linked: "Your choice stays in effect when you restart the app. If WhatsApp and email share a contact card, the lock applies to both channels. Each group has its own lock. When you merge two cards, No AI stays on if it was on for either card.",
    scope: "<b>The lock only controls whether SameReply sends text to AI.</b> It does not encrypt the chat, hide it from people with access to your computer or recall text already sent. WhatsApp or your email service still delivers your messages.",
    resume: "Click the lock again to turn translation back on. Unlocking alone does not send past messages or a saved draft for translation. If you then edit the draft or request a translation, the service may receive the text.",
    translationTitle: "What the translation service receives",
    connection: "You choose the service. When you test the connection, SameReply sends it a sample phrase. The Mac App Store version asks for separate permission to share text before enabling translation.",
    dataIntro: "Depending on what you translate, the service may receive:",
    incoming: "incoming messages, including those from WhatsApp groups you connect;",
    email: "the body of an email, including signatures and any earlier emails quoted in it;",
    draft: "your draft reply, the selected languages, nearby sentences and their translations for context;",
    history: "up to three recent messages and the message being replied to, from the same chat and channel (up to 1,500 characters in total). Messages exchanged while the lock was closed are excluded from this context;",
    captions: "attachment captions and text transcribed from speech, if speech recognition is available.",
    send: "<b>The green arrow confirms sending to the recipient, not sharing text with AI.</b> With automatic translation, the service may receive your draft even if you later delete it or cancel sending. SameReply does not send files or audio recordings to the AI translator. Local speech recognition runs on your computer if installed.",
    disable: "To stop translation in all chats, go to <b>Settings → Manage connections → Turn off translation</b>. You can keep WhatsApp and email connected. Under Manage connections, you can also disconnect your translation account or delete your saved API key.",
    terms: "How the service processes text, how long it keeps it and whether it may use requests to improve its models depend on the provider, plan and account settings. See the policies of <a href=\"https://openai.com/policies/privacy-policy/\">OpenAI</a>, <a href=\"https://www.anthropic.com/legal/privacy\">Anthropic</a> and <a href=\"https://policies.google.com/privacy?hl=en\">Google</a>. Only share other people’s data if you have the right to do so.",
    gemini: "If the <a href=\"https://ai.google.dev/gemini-api/terms#unpaid-services\">Gemini API terms for unpaid services</a> apply to your connection, Google prohibits sharing personal or confidential information. Do not use that plan to translate private conversations.",
    demo: "The demo chat with preset examples in the Mac App Store version runs locally. The examples go neither to a recipient nor to the translation service. If you type your own text during the tutorial and try the connected translator, the service receives that text for translation.",
    channelsTitle: "WhatsApp, email and contacts",
    delivery: "SameReply connects to WhatsApp as a linked device and to email through your mail server. To deliver messages, these services process the necessary data, including addresses, messages, attachments and delivery details. While the app runs in the background, it can receive and translate new messages automatically.",
    phone: "If you connect a phone, it exchanges data with your computer through our relay server. Messages are encrypted between the phone and the computer, so the server cannot read them. The server processes IP addresses and stores technical identifiers of the connected devices. It does not store your messages.",
    discovery: "To find your email settings, SameReply may send the domain of your email address to your provider’s configuration service or the Thunderbird directory. This request does not include your password. Your login details go to the mail server you connect to.",
    contacts: "You choose which contacts to import and which WhatsApp groups to connect. Importing contacts does not import past conversations. SameReply receives new group messages from the time you connect the group. Disconnecting a group does not delete its saved history.",
    storageTitle: "What stays on your computer and how to delete it",
    storage: "SameReply saves contacts, conversations, translations, drafts, attachments and settings on your computer so you can pick up where you left off. It stores passwords, API keys and connection details separately using the security features of macOS or Windows. This protection does not encrypt the entire chat database.",
    deletion: "Your history stays until you delete it. To delete an individual conversation, open it, click the trash icon and confirm. Archiving does not delete data. Deleting data from your computer does not erase copies held by recipients or connected services.",
    backups: "A backup includes conversations, contacts and files, but not saved connection passwords or API keys. <b>Anyone with access to the backup file can read the conversations.</b> Before restoring a backup, SameReply creates a separate copy of your current data. Delete unwanted backups and pre-restore copies separately.",
    purchasesTitle: "Purchases and activation",
    card: "For card payments via Dodo Payments, enter your details on Dodo’s page. The app saves a pending checkout locally. To activate Plus and check whether your subscription is paid, the license service requests the checkout and subscription status from Dodo. The response may include contact and billing details. SameReply stores the subscription ID, the date it is paid until and hashes of the key and installation identifier, not your email or card details. Chat content is not sent to Dodo.",
    tribute: "For payments via Telegram, Tribute processes the payment. To issue a key, SameReply receives the purchase ID and date, product, amount, currency and your Telegram ID. Our Cloudflare service stores the purchase ID and date, refund status, the date Plus is paid until and hashes of the Telegram ID, key and random installation ID. The app stores its activation separately from chat backups. About once a day it sends the key and installation ID to check the subscription. Chat messages are not sent for licensing. The key works on one computer at a time. Entering it on another computer moves the subscription there.",
    purchases: "In the Mac App Store version, SameReply Plus is a monthly subscription that removes the 15-second wait before sending and adds phone access and in-app support. Apple handles payments, restorations and code redemption; SameReply does not receive your payment card details. For phone access and in-app support, the app sends our server the purchase proof signed by Apple. The server checks it and does not store it. To count daily sends, the app stores the IDs of successfully sent messages and the local date on your computer.",
    supportTitle: "Website and support requests",
    form: "When you submit the <a href=\"{support}\">support form</a>, the developer receives your email address, message and page language by email to respond to you. Chat history is not attached automatically. Please do not send passwords, login codes, API keys, QR codes or private conversations. With the website version, the app checks for releases at launch or on request without sending chat data or a license key in the update request. In-app support checks the license key and installation ID with the activation service; the Mac App Store version sends the purchase proof signed by Apple instead. The email includes your chosen topic and the SameReply and system versions, not your license key.",
    cloudflare: "The website and form use <a href=\"https://www.cloudflare.com/privacypolicy/\">Cloudflare</a>. Your IP address helps limit repeated form submissions. Support requests stay in the support mailbox for as long as needed to resolve the issue and meet legal obligations.",
    statsTitle: "Website statistics",
    stats: "<p>We count visits to samereply.com to understand where people come from and whether they download the app. We record:</p><ul><li>the date of the visit and clicks on the download buttons;</li><li>your country and device type (computer or phone);</li><li>the page language;</li><li>roughly where you came from: search, a catalog, social media or a direct visit;</li><li>a random visit number that lives only in the open tab.</li></ul><p>We don’t put your name, email or IP address into the statistics, and we don’t set advertising cookies. Your browser keeps only the date and a mark of whether you visited today and clicked download. Records are kept for 90 days with Cloudflare.</p><p>If your browser has Do Not Track or Global Privacy Control turned on, we don’t count your visit.</p><p>This applies to the website only. Your conversations in the app are not part of these statistics.</p>",
    rightsTitle: "Questions about your data",
    rights: "To find out what data the developer holds about you or to request a correction or deletion, <a href=\"{support}\">contact SameReply support</a>. Include the email address you used to contact support before. The developer cannot access local conversations on your computer. For data held by a connected service, contact that service directly.",
    developer: "<b>Sergei Oseledchik</b><br>Developer of SameReply"
  },
  ru: {
    date: "SameReply для Mac и Windows · 27 декабря 2026 года",
    title: "Политика конфиденциальности",
    lead: "История переписки хранится на вашем компьютере. SameReply не отправляет её разработчику. Если вы включаете ИИ-перевод, приложение передаёт текст напрямую выбранному вами сервису.",
    lockTitle: "Как отключить ИИ в отдельном чате",
    lockIntro: "Нажмите на замок вверху чата. SameReply запомнит ваш выбор только для этой переписки.",
    unlocked: "Замок открыт",
    unlockedText: "По умолчанию замок открыт. Если перевод включён, ИИ может получить сообщение до того, как вы откроете чат. Ваш черновик может уйти на перевод уже во время набора.",
    locked: "Без ИИ",
    lockedText: "Новые сообщения, черновики, подписи и расшифровки голосовых из этого чата не передаются ИИ. Вы можете отправлять файлы и отвечать без перевода.",
    linked: "Настройка сохраняется после перезапуска. Если WhatsApp и почта объединены в одной карточке, замок действует на оба канала. У каждой группы свой замок. При объединении двух карточек режим «Без ИИ» сохраняется, если он был включён хотя бы в одной из них.",
    scope: "<b>Замок управляет только передачей текста ИИ.</b> Он не шифрует чат, не скрывает его от тех, у кого есть доступ к вашему компьютеру, и не отзывает уже переданный текст. WhatsApp или почтовый сервис по-прежнему доставляют сообщения.",
    resume: "Чтобы вернуть перевод, нажмите на замок ещё раз. Само открытие замка не отправит старые сообщения и сохранённый черновик на перевод. Если после этого вы отредактируете черновик или запросите перевод, его текст может попасть к переводчику.",
    translationTitle: "Что получает переводчик",
    connection: "Вы сами выбираете сервис. При проверке подключения SameReply отправляет ему тестовую фразу. В версии для Mac App Store перед включением перевода приложение запрашивает отдельное разрешение на передачу текста.",
    dataIntro: "В зависимости от того, что вы переводите, сервис может получить:",
    incoming: "текст входящих сообщений, в том числе из подключённых групп WhatsApp;",
    email: "текст письма вместе с подписью и предыдущими письмами, если они процитированы в нём;",
    draft: "черновик ответа, выбранные языки, соседние фразы и их перевод для понимания контекста;",
    history: "до трёх последних сообщений и сообщение, на которое отвечают, из того же чата и канала (всего до 1500 символов). Сообщения, отправленные или полученные при закрытом замке, в этот контекст не входят;",
    captions: "подписи к вложениям и текст, полученный при распознавании речи, если эта функция доступна.",
    send: "<b>Зелёная стрелка подтверждает отправку собеседнику, а не передачу текста ИИ.</b> При автоматическом переводе сервис может получить черновик, даже если вы затем сотрёте его или отмените отправку. Сами файлы и аудиозаписи SameReply не отправляет ИИ-переводчику. Если установлено локальное распознавание речи, оно работает на Mac.",
    disable: "Для отключения перевода во всех чатах откройте <b>«Настройки» → «Управление подключениями» → «Выключить перевод»</b>. Отключать WhatsApp или почту не нужно. В управлении подключениями также можно отключить учётную запись переводчика или удалить сохранённый ключ API.",
    terms: "Условия обработки текста, сроки хранения и возможность использования запросов для улучшения моделей зависят от сервиса, тарифа и настроек вашей учётной записи. См. правила <a href=\"https://openai.com/policies/privacy-policy/\">OpenAI</a>, <a href=\"https://www.anthropic.com/legal/privacy\">Anthropic</a> и <a href=\"https://policies.google.com/privacy?hl=ru\">Google</a>. Не передавайте данные других людей, если у вас нет на это права.",
    gemini: "Если для вашего подключения действуют <a href=\"https://ai.google.dev/gemini-api/terms#unpaid-services\">правила бесплатного Gemini API</a>, Google запрещает передавать личную и конфиденциальную информацию. Не используйте такой тариф для перевода личной переписки.",
    demo: "Демочат с готовыми примерами в версии для Mac App Store работает локально. Эти примеры не уходят ни собеседнику, ни переводчику. Если в обучении вы вводите свой текст и пробуете подключённый переводчик, сервис получает его для перевода.",
    channelsTitle: "WhatsApp, почта и контакты",
    delivery: "SameReply подключается к WhatsApp как связанное устройство, а к почте через ваш почтовый сервер. Чтобы доставлять сообщения, эти сервисы обрабатывают необходимые данные, включая адреса, сообщения, вложения и сведения о доставке. Пока приложение работает в фоне, новые сообщения могут поступать и переводиться автоматически.",
    phone: "Если вы подключите телефон, он обменивается данными с компьютером через наш промежуточный сервер. Сообщения зашифрованы между телефоном и компьютером, сервер не может их прочитать. Он обрабатывает IP-адреса и хранит технические идентификаторы подключённых устройств. Сообщения на нём не сохраняются.",
    discovery: "При поиске настроек почты SameReply может передать домен вашего адреса сервису настройки почтового провайдера или каталогу Thunderbird. Пароль в этот запрос не входит. Данные для входа получает почтовый сервер, к которому вы подключаетесь.",
    contacts: "Вы выбираете, какие контакты импортировать и какие группы WhatsApp подключить. Импорт контактов не переносит старые переписки. Из выбранной группы SameReply получает новые сообщения с момента подключения. Отключение группы не удаляет уже сохранённую историю.",
    storageTitle: "Что хранится на компьютере и как это удалить",
    storage: "Чтобы вы могли продолжить разговор, SameReply сохраняет на компьютере контакты, переписки, переводы, черновики, вложения и настройки. Пароли, ключи API и данные подключения хранятся отдельно с использованием системной защиты macOS или Windows. Эта защита не шифрует всю базу переписки.",
    deletion: "История хранится, пока вы её не удалите. Для удаления личной переписки откройте её, нажмите на корзину и подтвердите действие. Перенос в архив не удаляет данные. Удаление с компьютера не стирает копии у собеседника или подключённых сервисов.",
    backups: "В резервную копию входят переписки, контакты и файлы, но не сохранённые пароли подключений и ключи API. <b>Любой, у кого есть доступ к файлу копии, может прочитать переписку.</b> Перед восстановлением SameReply создаёт отдельную копию текущих данных. Ненужные резервные копии и копии до восстановления удаляйте отдельно.",
    purchasesTitle: "Покупки и активация",
    card: "При оплате картой через Dodo Payments вы вводите данные на странице Dodo. Приложение сохраняет сведения о незавершённой оплате на компьютере. Чтобы включить Plus и проверить, оплачена ли подписка, сервер лицензий запрашивает у Dodo состояние заказа и подписки. Ответ может содержать контактные и платёжные данные. SameReply хранит номер подписки, дату, до которой она оплачена, и хеши ключа и номера установки, но не адрес почты или реквизиты карты. Переписки в Dodo не передаются.",
    tribute: "Платежи через Telegram обрабатывает Tribute. Для выдачи ключа SameReply получает номер и дату покупки, товар, сумму, валюту и ваш идентификатор Telegram. Сервис на Cloudflare хранит номер и дату покупки, отметку о возврате, дату, до которой оплачен Plus, и хеши идентификатора Telegram, ключа и случайного номера установки. Программа хранит активацию отдельно от резервных копий чатов. Примерно раз в сутки она передаёт ключ и номер установки, чтобы проверить подписку. Содержимое переписки для этого не передаётся. Ключ работает на одном компьютере. Если ввести его на другом, подписка перейдёт туда.",
    purchases: "В версии из Mac App Store SameReply Plus — подписка на месяц: она убирает паузу в 15 секунд перед отправкой, открывает работу с телефона и техподдержку в приложении. Apple принимает оплату, восстанавливает покупку и активирует коды; SameReply не получает данные вашей банковской карты. Для доступа с телефона и техподдержки приложение отправляет нашему серверу подписанное Apple подтверждение покупки. Сервер проверяет его и не сохраняет. Для подсчёта отправок за день приложение сохраняет на компьютере идентификаторы успешно отправленных сообщений и местную дату.",
    supportTitle: "Сайт и обращения в поддержку",
    form: "Когда вы отправляете <a href=\"{support}\">форму поддержки</a>, разработчик получает по электронной почте ваш адрес, текст обращения и язык страницы, чтобы ответить на вопрос. История чатов автоматически не прикладывается. Не присылайте пароли, коды входа, ключи API, QR-коды или частную переписку. Версия с сайта проверяет обновления при запуске и по вашей команде. В запрос списка версий не входят переписки и лицензионный ключ. При отправке обращения из приложения сервис активации проверяет ключ и идентификатор установки; версия из Mac App Store вместо них передаёт подписанное Apple подтверждение покупки. В письмо добавляются тема и версии SameReply и macOS, но не ключ.",
    cloudflare: "Сайт и форма работают через <a href=\"https://www.cloudflare.com/privacypolicy/\">Cloudflare</a>. Для защиты формы от слишком частых отправок используется IP-адрес. Обращения сохраняются в почтовом ящике поддержки на время, необходимое для решения вопроса и выполнения требований закона.",
    statsTitle: "Статистика сайта",
    stats: "<p>Мы считаем посещения samereply.com, чтобы понимать, откуда приходят люди и скачивают ли программу. Записываем:</p><ul><li>дату визита и нажатия на кнопки скачивания;</li><li>страну и тип устройства (компьютер или телефон);</li><li>язык страницы;</li><li>откуда вы пришли, в общих чертах: поиск, каталог, соцсети, прямой заход;</li><li>случайный номер визита, который живёт только в открытой вкладке.</li></ul><p>Имя, почту и IP-адрес в статистику не записываем, рекламных cookie не ставим. В браузере остаётся лишь дата и отметка, заходили ли вы сегодня и нажимали ли «Скачать». Записи храним 90 дней в сервисе Cloudflare.</p><p>Если в браузере включён запрет отслеживания (Do Not Track или Global Privacy Control), мы ваш визит не считаем.</p><p>Это касается только сайта. Переписка в программе в эту статистику не попадает.</p>",
    rightsTitle: "Вопросы о ваших данных",
    rights: "Чтобы узнать, какие данные о вас есть у разработчика, запросить их исправление или удаление, <a href=\"{support}\">напишите в поддержку SameReply</a>. Укажите адрес, с которого обращались ранее. Доступа к локальной переписке на вашем компьютере у разработчика нет. По поводу данных, которые хранит подключённый сервис, обратитесь в этот сервис.",
    developer: "<b>Sergei Oseledchik</b><br>Разработчик SameReply"
  },
  es: {
    date: "SameReply para Mac y Windows · 27 de diciembre de 2026",
    title: "Política de privacidad",
    lead: "El historial de conversaciones se guarda en tu computadora. SameReply no lo envía al desarrollador. Si activas la traducción con IA, la aplicación envía el texto directamente al servicio que elijas.",
    lockTitle: "Cómo desactivar la IA en un chat",
    lockIntro: "Haz clic en el candado de la parte superior del chat. SameReply recordará tu elección solo para esa conversación.",
    unlocked: "Candado abierto",
    unlockedText: "El candado está abierto de forma predeterminada. Si la traducción está activada, el servicio de IA puede recibir mensajes antes de que abras el chat. También puede recibir tu borrador mientras escribes.",
    locked: "Sin IA",
    lockedText: "SameReply no envía a la IA los mensajes nuevos, borradores, textos que acompañan a los archivos ni transcripciones de mensajes de voz de este chat. Puedes seguir enviando archivos y responder sin traducción.",
    linked: "La configuración se conserva al reiniciar la aplicación. Si WhatsApp y el correo están en una misma ficha de contacto, el candado se aplica a ambos canales. Cada grupo tiene su propio candado. Al combinar dos fichas, el modo «Sin IA» se mantiene si estaba activo en al menos una de ellas.",
    scope: "<b>El candado solo controla el envío de texto a la IA.</b> No cifra el chat, no lo oculta a quienes tengan acceso a tu computadora ni retira textos ya enviados. WhatsApp o tu servicio de correo siguen entregando los mensajes.",
    resume: "Para volver a activar la traducción, haz clic de nuevo en el candado. Abrirlo no envía a traducir los mensajes anteriores ni el borrador guardado. Si después editas el borrador o solicitas una traducción, el servicio puede recibir el texto.",
    translationTitle: "Qué recibe el servicio de traducción",
    connection: "Tú eliges el servicio. Al comprobar la conexión, SameReply le envía una frase de prueba. La versión de Mac App Store solicita un permiso específico para compartir texto antes de activar la traducción.",
    dataIntro: "Según lo que traduzcas, el servicio puede recibir:",
    incoming: "el texto de los mensajes entrantes, incluidos los de los grupos de WhatsApp que conectes;",
    email: "el cuerpo del correo, incluida la firma y los mensajes anteriores que se citen en él;",
    draft: "el borrador de tu respuesta, los idiomas seleccionados, las frases cercanas y sus traducciones para entender el contexto;",
    history: "hasta tres mensajes recientes y el mensaje al que se responde, del mismo chat y canal (hasta 1500 caracteres en total). Los mensajes enviados o recibidos con el candado cerrado se excluyen de este contexto;",
    captions: "los textos que acompañan a los archivos adjuntos y las transcripciones de voz, si esta función está disponible.",
    send: "<b>La flecha verde confirma el envío al destinatario, no el envío del texto a la IA.</b> Con la traducción automática, el servicio puede recibir el borrador aunque luego lo borres o canceles el envío. SameReply no envía los archivos ni las grabaciones de audio al traductor de IA. Si instalas el reconocimiento de voz local, se ejecuta en tu computadora.",
    disable: "Para desactivar la traducción en todos los chats, ve a <b>Ajustes → Gestionar conexiones → Desactivar traducción</b>. No hace falta desconectar WhatsApp ni el correo. En «Gestionar conexiones» también puedes desconectar tu cuenta del servicio de traducción o eliminar la clave de API guardada.",
    terms: "El tratamiento del texto, el tiempo de conservación y el posible uso de las solicitudes para mejorar los modelos dependen del servicio, el plan y la configuración de tu cuenta. Consulta las políticas de <a href=\"https://openai.com/policies/privacy-policy/\">OpenAI</a>, <a href=\"https://www.anthropic.com/legal/privacy\">Anthropic</a> y <a href=\"https://policies.google.com/privacy?hl=es\">Google</a>. No compartas datos de otras personas si no tienes derecho a hacerlo.",
    gemini: "Si a tu conexión se le aplican las <a href=\"https://ai.google.dev/gemini-api/terms#unpaid-services\">condiciones de los servicios gratuitos de la API de Gemini</a>, Google prohíbe enviar información personal o confidencial. No uses ese plan para traducir conversaciones privadas.",
    demo: "El chat de demostración con ejemplos predefinidos de la versión de Mac App Store funciona de forma local. Los ejemplos no se envían a otra persona ni al traductor. Si en el tutorial escribes tu propio texto y pruebas el traductor conectado, el servicio recibe ese texto para traducirlo.",
    channelsTitle: "WhatsApp, correo y contactos",
    delivery: "SameReply se conecta a WhatsApp como dispositivo vinculado y al correo a través de tu servidor de correo. Para entregar los mensajes, estos servicios procesan los datos necesarios, incluidas las direcciones, los mensajes, los archivos adjuntos y los datos de entrega. Mientras la aplicación está en segundo plano, puede recibir y traducir mensajes nuevos automáticamente.",
    phone: "Si conectás un celular, intercambia datos con tu computadora a través de nuestro servidor intermedio. Los mensajes van cifrados entre el celular y la computadora, y el servidor no puede leerlos. Procesa direcciones IP y guarda identificadores técnicos de los dispositivos conectados. No guarda tus mensajes.",
    discovery: "Para encontrar la configuración del correo, SameReply puede enviar el dominio de tu dirección al servicio de configuración de tu proveedor o al directorio de Thunderbird. Esta consulta no incluye tu contraseña. El servidor de correo al que te conectas recibe tus credenciales.",
    contacts: "Tú eliges qué contactos importar y qué grupos de WhatsApp conectar. Importar contactos no importa conversaciones anteriores. SameReply recibe los mensajes nuevos de cada grupo a partir del momento en que lo conectas. Desconectar un grupo no elimina el historial guardado.",
    storageTitle: "Qué se guarda en tu computadora y cómo borrarlo",
    storage: "Para que puedas retomar la conversación, SameReply guarda en tu computadora los contactos, las conversaciones, las traducciones, los borradores, los archivos adjuntos y los ajustes. Las contraseñas, las claves de API y los datos de conexión se guardan por separado con la protección del sistema macOS o Windows. Esta protección no cifra toda la base de datos de conversaciones.",
    deletion: "El historial se conserva hasta que lo elimines. Para borrar una conversación individual, ábrela, haz clic en la papelera y confirma la acción. Archivar no borra datos. Borrar datos de la computadora no elimina las copias que conserven otras personas o los servicios conectados.",
    backups: "La copia de seguridad incluye conversaciones, contactos y archivos, pero no contraseñas de conexión guardadas ni claves de API. <b>Cualquier persona que tenga acceso al archivo de la copia puede leer las conversaciones.</b> Antes de restaurar una copia, SameReply crea otra con los datos actuales. Elimina por separado las copias de seguridad y las copias previas a la restauración que ya no necesites.",
    purchasesTitle: "Compras y activación",
    card: "Si pagás con tarjeta por Dodo Payments, ingresás tus datos en la página de Dodo. La app guarda el pago pendiente en tu computadora. Para activar Plus y comprobar si la suscripción está paga, el servicio de licencias consulta a Dodo el estado del pedido y de la suscripción. La respuesta puede incluir datos de contacto y facturación. SameReply guarda el número de suscripción, la fecha hasta la que está paga y los hashes de la clave y de la instalación, no tu correo ni los datos de la tarjeta. No envía los chats a Dodo.",
    tribute: "Tribute procesa los pagos por Telegram. Para entregar la clave, SameReply recibe el número y la fecha de compra, el producto, el importe, la moneda y tu identificador de Telegram. El servicio en Cloudflare guarda el número y la fecha de compra, el estado del reembolso, la fecha hasta la que Plus está pago y los hashes del identificador de Telegram, la clave y el identificador aleatorio de instalación. La app guarda la activación fuera de las copias de los chats. Aproximadamente una vez por día envía la clave y el identificador de instalación para verificar la suscripción. No envía tus mensajes para este fin. La clave funciona en una computadora a la vez. Si la ingresás en otra, la suscripción pasa a esa.",
    purchases: "En la versión de la Mac App Store, SameReply Plus es una suscripción mensual que elimina la espera de 15 segundos antes de enviar y añade el acceso desde el celular y el soporte en la aplicación. Apple gestiona los pagos, la restauración y el canje de códigos; SameReply no recibe los datos de tu tarjeta bancaria. Para el acceso desde el celular y el soporte en la aplicación, se envía a nuestro servidor el comprobante de compra firmado por Apple. El servidor lo verifica y no lo guarda. Para contar los envíos diarios, la aplicación guarda en tu computadora los identificadores de los mensajes enviados con éxito y la fecha local.",
    supportTitle: "Sitio web y solicitudes de soporte",
    form: "Cuando envías el <a href=\"{support}\">formulario de soporte</a>, el desarrollador recibe por correo electrónico tu dirección, el mensaje y el idioma de la página para responder a tu consulta. El historial de chats no se adjunta automáticamente. No envíes contraseñas, códigos de acceso, claves de API, códigos QR ni conversaciones privadas. La versión del sitio busca actualizaciones al iniciarse o a pedido, sin enviar chats ni la clave en esa consulta. Al enviar una consulta desde la aplicación, el servicio de activación verifica la clave y el identificador de instalación; la versión de la Mac App Store envía en su lugar el comprobante de compra firmado por Apple. El correo incluye el tema y las versiones de SameReply y macOS, pero no la clave.",
    cloudflare: "El sitio y el formulario utilizan <a href=\"https://www.cloudflare.com/privacypolicy/\">Cloudflare</a>. Tu dirección IP se utiliza para limitar la frecuencia de los envíos del formulario. Las solicitudes se guardan en el buzón de soporte durante el tiempo necesario para resolver la consulta y cumplir las obligaciones legales.",
    statsTitle: "Estadísticas del sitio",
    stats: "<p>Contamos las visitas a samereply.com para entender de dónde llega la gente y si descarga la aplicación. Registramos:</p><ul><li>la fecha de la visita y los clics en los botones de descarga;</li><li>el país y el tipo de dispositivo (computadora o teléfono);</li><li>el idioma de la página;</li><li>de dónde llegaste, a grandes rasgos: un buscador, un catálogo, redes sociales o una visita directa;</li><li>un número de visita aleatorio que solo existe en la pestaña abierta.</li></ul><p>No incluimos en las estadísticas tu nombre, correo ni dirección IP, y no usamos cookies publicitarias. En tu navegador solo queda la fecha y una marca de si hoy visitaste el sitio y pulsaste descargar. Los registros se guardan 90 días en Cloudflare.</p><p>Si tu navegador tiene activado Do Not Track o Global Privacy Control, no contamos tu visita.</p><p>Esto se aplica solo al sitio web. Tus conversaciones en la aplicación no forman parte de estas estadísticas.</p>",
    rightsTitle: "Preguntas sobre tus datos",
    rights: "Para saber qué datos tuyos tiene el desarrollador o solicitar que se corrijan o eliminen, <a href=\"{support}\">escribe al soporte de SameReply</a>. Indica la dirección de correo con la que te comunicaste antes. El desarrollador no tiene acceso a las conversaciones locales de tu computadora. Para consultar los datos que almacena un servicio conectado, ponte en contacto con ese servicio.",
    developer: "<b>Sergei Oseledchik</b><br>Desarrollador de SameReply"
  },
  pt: {
    date: "SameReply para Mac e Windows · 27 de dezembro de 2026",
    title: "Política de privacidade",
    lead: "O histórico de conversas fica no seu computador. O SameReply não o envia ao desenvolvedor. Se você ativar a tradução por IA, o aplicativo enviará o texto diretamente ao serviço que você escolher.",
    lockTitle: "Como desativar a IA em uma conversa",
    lockIntro: "Clique no cadeado na parte superior da conversa. O SameReply vai lembrar da sua escolha apenas para essa conversa.",
    unlocked: "Cadeado aberto",
    unlockedText: "Por padrão, o cadeado fica aberto. Se a tradução estiver ativada, o serviço de IA poderá receber mensagens antes mesmo de você abrir a conversa. Também poderá receber seu rascunho enquanto você digita.",
    locked: "Sem IA",
    lockedText: "O SameReply não envia à IA novas mensagens, rascunhos, legendas de arquivos nem transcrições de mensagens de voz dessa conversa. Você pode continuar enviando arquivos e respondendo sem tradução.",
    linked: "Sua escolha é mantida quando você reinicia o aplicativo. Se o WhatsApp e o e-mail estiverem na mesma ficha de contato, o cadeado valerá para os dois canais. Cada grupo tem seu próprio cadeado. Ao juntar duas fichas, o modo “Sem IA” permanece ativo se já estava ativado em pelo menos uma delas.",
    scope: "<b>O cadeado controla apenas o envio de texto à IA.</b> Ele não criptografa a conversa, não a oculta de quem tem acesso ao seu computador nem recupera textos já enviados. O WhatsApp ou seu serviço de e-mail continua entregando as mensagens.",
    resume: "Para reativar a tradução, clique no cadeado de novo. Só abrir o cadeado não envia mensagens antigas nem o rascunho salvo para tradução. Se você editar o rascunho ou solicitar uma tradução depois disso, o serviço poderá receber o texto.",
    translationTitle: "O que o serviço de tradução recebe",
    connection: "Você escolhe o serviço. Ao verificar a conexão, o SameReply envia uma frase de teste a esse serviço. A versão da Mac App Store solicita uma autorização específica para compartilhar textos antes de ativar a tradução.",
    dataIntro: "Dependendo do que você traduzir, o serviço poderá receber:",
    incoming: "o texto das mensagens recebidas, inclusive de grupos do WhatsApp que você conectar;",
    email: "o corpo do e-mail, incluindo a assinatura e as mensagens anteriores citadas nele;",
    draft: "o rascunho da resposta, os idiomas selecionados, as frases próximas e suas traduções para entender o contexto;",
    history: "até três mensagens recentes e a mensagem à qual se responde, da mesma conversa e do mesmo canal (até 1.500 caracteres no total). Mensagens enviadas ou recebidas com o cadeado fechado não entram nesse contexto;",
    captions: "as legendas dos anexos e o texto obtido com o reconhecimento de fala, se o recurso estiver disponível.",
    send: "<b>A seta verde confirma o envio ao destinatário, não o envio do texto à IA.</b> Com a tradução automática, o serviço pode receber seu rascunho mesmo que você o apague depois ou cancele o envio. O SameReply não envia os arquivos nem as gravações de áudio ao tradutor de IA. Se instalado, o reconhecimento de fala local funciona no seu computador.",
    disable: "Para desativar a tradução em todas as conversas, acesse <b>Configurações → Gerenciar conexões → Desativar tradução</b>. Não é preciso desconectar o WhatsApp nem o e-mail. Em “Gerenciar conexões”, você também pode desconectar sua conta do serviço de tradução ou excluir a chave de API salva.",
    terms: "O tratamento do texto, o prazo de armazenamento e o possível uso das solicitações para melhorar os modelos dependem do serviço, do plano e das configurações da conta. Consulte as políticas da <a href=\"https://openai.com/policies/privacy-policy/\">OpenAI</a>, da <a href=\"https://www.anthropic.com/legal/privacy\">Anthropic</a> e do <a href=\"https://policies.google.com/privacy?hl=pt-BR\">Google</a>. Só compartilhe dados de outras pessoas se tiver o direito de fazer isso.",
    gemini: "Se a sua conexão estiver sujeita aos <a href=\"https://ai.google.dev/gemini-api/terms#unpaid-services\">termos dos serviços gratuitos da API Gemini</a>, o Google proíbe o envio de informações pessoais ou confidenciais. Não use esse plano para traduzir conversas privadas.",
    demo: "A conversa de demonstração com exemplos prontos na versão da Mac App Store funciona localmente. Esses exemplos não são enviados a outra pessoa nem ao tradutor. Se você digitar seu próprio texto no tutorial e testar o tradutor conectado, o serviço receberá o texto para traduzi-lo.",
    channelsTitle: "WhatsApp, e-mail e contatos",
    delivery: "O SameReply se conecta ao WhatsApp como dispositivo vinculado e ao e-mail pelo seu servidor de e-mail. Para entregar as mensagens, esses serviços processam os dados necessários, como endereços, mensagens, anexos e informações de entrega. Enquanto funciona em segundo plano, o aplicativo pode receber e traduzir novas mensagens automaticamente.",
    phone: "Se você conectar um celular, ele troca dados com o computador pelo nosso servidor intermediário. As mensagens são criptografadas entre o celular e o computador, e o servidor não consegue lê-las. Ele processa endereços IP e armazena identificadores técnicos dos aparelhos conectados. Não armazena suas mensagens.",
    discovery: "Ao buscar as configurações de e-mail, o SameReply pode enviar o domínio do seu endereço ao serviço de configuração do provedor ou ao diretório do Thunderbird. Essa consulta não inclui sua senha. O servidor de e-mail ao qual você se conecta recebe seus dados de acesso.",
    contacts: "Você escolhe quais contatos importar e quais grupos do WhatsApp conectar. A importação de contatos não traz conversas antigas. O SameReply recebe as novas mensagens de cada grupo a partir do momento da conexão. Desconectar um grupo não apaga o histórico salvo.",
    storageTitle: "O que fica no computador e como apagar",
    storage: "Para que você possa retomar a conversa, o SameReply salva no computador contatos, conversas, traduções, rascunhos, anexos e configurações. Senhas, chaves de API e dados de conexão ficam armazenados separadamente com a proteção do macOS ou do Windows. Essa proteção não criptografa todo o banco de dados de conversas.",
    deletion: "O histórico fica salvo até você excluí-lo. Para excluir uma conversa individual, abra a conversa, clique na lixeira e confirme. Arquivar não apaga os dados. Excluir dados do computador não apaga as cópias que estão com outras pessoas ou nos serviços conectados.",
    backups: "O backup inclui conversas, contatos e arquivos, mas não inclui senhas de conexão salvas nem chaves de API. <b>Qualquer pessoa com acesso ao arquivo de backup pode ler as conversas.</b> Antes de restaurar um backup, o SameReply cria uma cópia separada dos dados atuais. Exclua separadamente os backups e as cópias anteriores à restauração que não forem mais necessários.",
    purchasesTitle: "Compras e ativação",
    card: "Ao pagar com cartão pelo Dodo Payments, você insere seus dados na página do Dodo. O app salva o pagamento pendente no computador. Para ativar o Plus e verificar se a assinatura está paga, o serviço de licenças consulta no Dodo o estado do pedido e da assinatura. A resposta pode incluir dados de contato e cobrança. O SameReply armazena o número da assinatura, a data até a qual ela está paga e os hashes da chave e da instalação, não seu e-mail ou dados do cartão. As conversas não são enviadas ao Dodo.",
    tribute: "O Tribute processa os pagamentos pelo Telegram. Para entregar a chave, o SameReply recebe o número e a data da compra, o produto, o valor, a moeda e seu identificador do Telegram. O serviço na Cloudflare armazena o número e a data da compra, o status do reembolso, a data até a qual o Plus está pago e os hashes do identificador do Telegram, da chave e do identificador aleatório de instalação. O app salva a ativação fora dos backups das conversas. Cerca de uma vez por dia, envia a chave e o identificador de instalação para verificar a assinatura. Não envia mensagens para esse fim. A chave funciona em um computador por vez. Se for digitada em outro, a assinatura passa para ele.",
    purchases: "Na versão da Mac App Store, o SameReply Plus é uma assinatura mensal que elimina a espera de 15 segundos antes do envio e adiciona o acesso pelo celular e o suporte no aplicativo. A Apple processa os pagamentos, a restauração e o resgate de códigos; o SameReply não recebe os dados do seu cartão. Para o acesso pelo celular e o suporte no aplicativo, é enviado ao nosso servidor o comprovante de compra assinado pela Apple. O servidor o verifica e não o armazena. Para contar os envios do dia, o aplicativo salva no computador os identificadores das mensagens enviadas com sucesso e a data local.",
    supportTitle: "Site e solicitações de suporte",
    form: "Quando você envia o <a href=\"{support}\">formulário de suporte</a>, o desenvolvedor recebe por e-mail seu endereço de e-mail, o texto da solicitação e o idioma da página para responder à sua dúvida. O histórico de conversas não é anexado automaticamente. Não envie senhas, códigos de acesso, chaves de API, códigos QR nem conversas privadas. A versão do site verifica atualizações ao iniciar ou a pedido, sem enviar conversas nem a chave nessa consulta. Ao enviar uma mensagem pelo aplicativo, o serviço de ativação verifica a chave e o identificador da instalação; a versão da Mac App Store envia no lugar deles o comprovante de compra assinado pela Apple. O e-mail inclui o assunto e as versões do SameReply e do macOS, mas não a chave.",
    cloudflare: "O site e o formulário usam a <a href=\"https://www.cloudflare.com/privacypolicy/\">Cloudflare</a>. Seu endereço IP é usado para limitar a frequência de envios do formulário. As solicitações ficam na caixa de entrada do suporte pelo tempo necessário para resolver a questão e cumprir as obrigações legais.",
    statsTitle: "Estatísticas do site",
    stats: "<p>Contamos as visitas ao samereply.com para entender de onde as pessoas vêm e se baixam o aplicativo. Registramos:</p><ul><li>a data da visita e os cliques nos botões de download;</li><li>o país e o tipo de dispositivo (computador ou celular);</li><li>o idioma da página;</li><li>de onde você veio, em linhas gerais: busca, catálogo, redes sociais ou acesso direto;</li><li>um número de visita aleatório que existe apenas na aba aberta.</li></ul><p>Não incluímos nas estatísticas seu nome, e-mail ou endereço IP, e não usamos cookies de publicidade. No navegador fica apenas a data e uma marca de que hoje você visitou o site e clicou em baixar. Os registros são mantidos por 90 dias na Cloudflare.</p><p>Se o seu navegador estiver com Do Not Track ou Global Privacy Control ativado, não contamos sua visita.</p><p>Isso vale apenas para o site. Suas conversas no aplicativo não entram nessas estatísticas.</p>",
    rightsTitle: "Dúvidas sobre seus dados",
    rights: "Para saber quais dados seus o desenvolvedor tem ou solicitar a correção ou exclusão deles, <a href=\"{support}\">fale com o suporte do SameReply</a>. Informe o endereço de e-mail que você usou no contato anterior. O desenvolvedor não tem acesso às conversas locais do seu computador. Para tratar de dados armazenados por um serviço conectado, entre em contato com esse serviço.",
    developer: "<b>Sergei Oseledchik</b><br>Desenvolvedor do SameReply"
  },
  fr: {
    date: "SameReply pour Mac et Windows · 27 décembre 2026",
    title: "Politique de confidentialité",
    lead: "Votre historique de conversations reste sur votre ordinateur. SameReply ne le transmet pas au développeur. Si vous activez la traduction par IA, l’application envoie le texte directement au service que vous choisissez.",
    lockTitle: "Comment désactiver l’IA pour une conversation",
    lockIntro: "Cliquez sur le cadenas en haut de la conversation. SameReply mémorise ce choix pour cette conversation uniquement.",
    unlocked: "Cadenas ouvert",
    unlockedText: "Par défaut, le cadenas est ouvert. Si la traduction est activée, le service d’IA peut recevoir un message avant même que vous ouvriez la conversation. Il peut aussi recevoir votre brouillon pendant que vous écrivez.",
    locked: "Sans IA",
    lockedText: "SameReply ne transmet à l’IA ni les nouveaux messages, ni les brouillons, ni les légendes des pièces jointes, ni les transcriptions des messages vocaux de cette conversation. Vous pouvez toujours envoyer des fichiers et répondre sans traduction.",
    linked: "Ce réglage est conservé au redémarrage de l’application. Si WhatsApp et l’e-mail figurent sur la même fiche de contact, le cadenas s’applique aux deux canaux. Chaque groupe a son propre cadenas. Si vous fusionnez deux fiches, le mode « Sans IA » reste actif s’il était activé sur au moins l’une d’elles.",
    scope: "<b>Le cadenas contrôle uniquement la transmission de texte à l’IA.</b> Il ne chiffre pas la conversation, ne la masque pas aux personnes qui ont accès à votre ordinateur et ne permet pas de retirer un texte déjà transmis. WhatsApp ou votre service de messagerie continue d’acheminer les messages.",
    resume: "Pour réactiver la traduction, cliquez de nouveau sur le cadenas. L’ouvrir ne suffit pas à envoyer les anciens messages ou le brouillon enregistré au traducteur. Si vous modifiez ensuite le brouillon ou demandez une traduction, le service peut recevoir le texte.",
    translationTitle: "Ce que reçoit le service de traduction",
    connection: "Vous choisissez le service. Lorsque vous vérifiez la connexion, SameReply lui envoie une phrase de test. La version du Mac App Store demande une autorisation distincte pour transmettre du texte avant d’activer la traduction.",
    dataIntro: "Selon ce que vous traduisez, le service peut recevoir :",
    incoming: "le texte des messages reçus, y compris ceux des groupes WhatsApp que vous connectez ;",
    email: "le corps d’un e-mail, y compris la signature et les messages précédents cités dans cet e-mail ;",
    draft: "votre brouillon de réponse, les langues choisies, les phrases voisines et leur traduction pour comprendre le contexte ;",
    history: "jusqu’à trois messages récents et le message auquel on répond, dans la même conversation et sur le même canal (1 500 caractères au total maximum). Les messages envoyés ou reçus lorsque le cadenas était fermé sont exclus de ce contexte ;",
    captions: "les légendes des pièces jointes et le texte obtenu par reconnaissance vocale, si cette fonction est disponible.",
    send: "<b>La flèche verte confirme l’envoi au destinataire, pas la transmission du texte à l’IA.</b> Avec la traduction automatique, le service peut recevoir votre brouillon même si vous l’effacez ensuite ou annulez l’envoi. SameReply ne transmet ni les fichiers ni les enregistrements audio au traducteur IA. Si vous installez la reconnaissance vocale locale, elle fonctionne sur votre ordinateur.",
    disable: "Pour désactiver la traduction dans toutes les conversations, ouvrez <b>Paramètres → Gérer les connexions → Désactiver la traduction</b>. Vous pouvez laisser WhatsApp et votre messagerie connectés. Dans « Gérer les connexions », vous pouvez aussi déconnecter votre compte de traduction ou supprimer la clé API enregistrée.",
    terms: "Le traitement du texte, sa durée de conservation et l’utilisation éventuelle des requêtes pour améliorer les modèles dépendent du service, de votre offre et des paramètres de votre compte. Consultez les politiques de confidentialité d’<a href=\"https://openai.com/policies/privacy-policy/\">OpenAI</a>, d’<a href=\"https://www.anthropic.com/legal/privacy\">Anthropic</a> et de <a href=\"https://policies.google.com/privacy?hl=fr\">Google</a>. Ne transmettez les données d’autres personnes que si vous en avez le droit.",
    gemini: "Si les <a href=\"https://ai.google.dev/gemini-api/terms#unpaid-services\">conditions des services gratuits de l’API Gemini</a> s’appliquent à votre connexion, Google interdit de transmettre des informations personnelles ou confidentielles. N’utilisez pas cette offre pour traduire des conversations privées.",
    demo: "La conversation de démonstration avec des exemples prédéfinis de la version du Mac App Store fonctionne en local. Ces exemples ne sont envoyés ni à un destinataire ni au traducteur. Si vous saisissez votre propre texte dans le tutoriel pour essayer le traducteur connecté, le service reçoit ce texte pour le traduire.",
    channelsTitle: "WhatsApp, e-mail et contacts",
    delivery: "SameReply se connecte à WhatsApp en tant qu’appareil associé et à votre messagerie via votre serveur de courrier. Pour acheminer les messages, ces services traitent les données nécessaires, notamment les adresses, les messages, les pièces jointes et les informations de livraison. En arrière-plan, l’application peut recevoir et traduire automatiquement les nouveaux messages.",
    phone: "Si vous connectez un téléphone, il échange des données avec votre ordinateur via notre serveur relais. Les messages sont chiffrés entre le téléphone et l’ordinateur, et le serveur ne peut pas les lire. Il traite les adresses IP et conserve des identifiants techniques des appareils connectés. Il ne conserve pas vos messages.",
    discovery: "Pour trouver les paramètres de messagerie, SameReply peut transmettre le nom de domaine de votre adresse e-mail au service de configuration de votre fournisseur ou à l’annuaire de Thunderbird. Cette requête ne contient pas votre mot de passe. Le serveur de messagerie auquel vous vous connectez reçoit vos identifiants.",
    contacts: "Vous choisissez les contacts à importer et les groupes WhatsApp à connecter. L’importation des contacts n’inclut pas les anciennes conversations. SameReply reçoit les nouveaux messages d’un groupe à partir du moment où vous le connectez. Déconnecter un groupe ne supprime pas l’historique déjà enregistré.",
    storageTitle: "Données enregistrées sur l’ordinateur et suppression",
    storage: "Pour vous permettre de reprendre une conversation, SameReply enregistre sur votre ordinateur les contacts, conversations, traductions, brouillons, pièces jointes et paramètres. Les mots de passe, clés API et données de connexion sont conservés séparément à l’aide des protections de macOS ou de Windows. Ces protections ne chiffrent pas l’intégralité de la base de données des conversations.",
    deletion: "L’historique est conservé jusqu’à ce que vous le supprimiez. Pour supprimer une conversation individuelle, ouvrez-la, cliquez sur la corbeille et confirmez. L’archivage ne supprime pas les données. La suppression sur l’ordinateur n’efface pas les copies conservées par vos interlocuteurs ou les services connectés.",
    backups: "Une sauvegarde contient les conversations, les contacts et les fichiers, mais pas les mots de passe de connexion enregistrés ni les clés API. <b>Toute personne ayant accès au fichier de sauvegarde peut lire les conversations.</b> Avant une restauration, SameReply crée une copie distincte des données actuelles. Supprimez séparément les sauvegardes et les copies créées avant restauration dont vous n’avez plus besoin.",
    purchasesTitle: "Achats et activation",
    card: "Pour payer par carte via Dodo Payments, vous saisissez vos informations sur la page de Dodo. L’application conserve le paiement en attente sur l’ordinateur. Pour activer Plus et vérifier que l’abonnement est payé, le service de licences demande à Dodo l’état de la commande et de l’abonnement. La réponse peut contenir des coordonnées et des données de facturation. SameReply conserve le numéro d’abonnement, la date jusqu’à laquelle il est payé et les empreintes de la clé et de l’installation, sans conserver votre adresse e-mail ni vos données de carte. Aucune conversation n’est envoyée à Dodo.",
    tribute: "Tribute traite les paiements via Telegram. Pour délivrer la clé, SameReply reçoit le numéro et la date d’achat, le produit, le montant, la devise et votre identifiant Telegram. Le service sur Cloudflare conserve le numéro et la date d’achat, le statut du remboursement, la date jusqu’à laquelle Plus est payé et les empreintes de l’identifiant Telegram, de la clé et de l’identifiant aléatoire de l’installation. L’application conserve l’activation hors des sauvegardes des discussions. Environ une fois par jour, elle envoie la clé et l’identifiant d’installation pour vérifier l’abonnement. Aucun message de vos discussions n’est transmis à cette fin. La clé fonctionne sur un ordinateur à la fois. Si vous la saisissez sur un autre, l’abonnement y est transféré.",
    purchases: "Dans la version du Mac App Store, SameReply Plus est un abonnement mensuel qui supprime les 15 secondes d’attente avant l’envoi et ajoute l’accès depuis le téléphone et l’assistance dans l’application. Apple gère les paiements, la restauration et l’utilisation des codes ; SameReply ne reçoit pas les données de votre carte bancaire. Pour l’accès depuis le téléphone et l’assistance dans l’application, la preuve d’achat signée par Apple est envoyée à notre serveur. Le serveur la vérifie sans la conserver. Pour compter les envois quotidiens, l’application enregistre sur votre ordinateur les identifiants des messages envoyés avec succès et la date locale.",
    supportTitle: "Site et demandes d’assistance",
    form: "Lorsque vous envoyez le <a href=\"{support}\">formulaire d’assistance</a>, le développeur reçoit par e-mail votre adresse électronique, le texte de votre demande et la langue de la page pour vous répondre. L’historique des conversations n’est pas joint automatiquement. N’envoyez ni mots de passe, ni codes de connexion, ni clés API, ni codes QR, ni conversations privées. La version du site recherche les mises à jour au démarrage ou sur demande, sans transmettre vos conversations ni votre clé lors de cette recherche. Quand vous écrivez au développeur depuis l’application, le service d’activation vérifie la clé et l’identifiant d’installation ; la version du Mac App Store envoie à la place la preuve d’achat signée par Apple. Le message inclut le sujet et les versions de SameReply et de macOS, mais pas la clé.",
    cloudflare: "Le site et le formulaire utilisent les services de <a href=\"https://www.cloudflare.com/privacypolicy/\">Cloudflare</a>. Votre adresse IP sert à limiter la fréquence d’envoi du formulaire. Les demandes restent dans la boîte de réception de l’assistance le temps nécessaire pour résoudre le problème et respecter les obligations légales.",
    statsTitle: "Statistiques du site",
    stats: "<p>Nous comptons les visites sur samereply.com pour comprendre d’où viennent les visiteurs et s’ils téléchargent l’application. Nous enregistrons :</p><ul><li>la date de la visite et les clics sur les boutons de téléchargement ;</li><li>le pays et le type d’appareil (ordinateur ou téléphone) ;</li><li>la langue de la page ;</li><li>votre provenance, dans les grandes lignes : moteur de recherche, catalogue, réseaux sociaux ou accès direct ;</li><li>un numéro de visite aléatoire qui n’existe que dans l’onglet ouvert.</li></ul><p>Nous n’inscrivons dans ces statistiques ni votre nom, ni votre e-mail, ni votre adresse IP, et nous n’utilisons pas de cookies publicitaires. Votre navigateur conserve seulement la date et une indication de votre visite du jour et d’un éventuel clic sur télécharger. Les enregistrements sont gardés 90 jours chez Cloudflare.</p><p>Si Do Not Track ou Global Privacy Control est activé dans votre navigateur, nous ne comptons pas votre visite.</p><p>Cela concerne uniquement le site. Vos conversations dans l’application ne font pas partie de ces statistiques.</p>",
    rightsTitle: "Questions sur vos données",
    rights: "Pour savoir quelles données le développeur détient à votre sujet, demander leur rectification ou leur suppression, <a href=\"{support}\">contactez l’assistance de SameReply</a>. Précisez l’adresse e-mail utilisée lors de vos précédents échanges. Le développeur n’a pas accès aux conversations locales sur votre ordinateur. Pour les données conservées par un service connecté, adressez-vous directement à ce service.",
    developer: "<b>Sergei Oseledchik</b><br>Développeur de SameReply"
  }
};

export function privacyPage(lang, support) {
  const t = copy[lang];
  const body = `
    <p class="lead">${t.lead}</p>

    <h2 id="lock">${t.lockTitle}</h2>
    <p>${t.lockIntro}</p>
    <div class="lock-demo">
      <div class="lock-row">
        <span class="badge"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M12 14v3M8 10V7a5 5 0 0 1 10 0"/></svg>${t.unlocked}</span>
        <p>${t.unlockedText}</p>
      </div>
      <div class="lock-row">
        <span class="badge closed"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M12 14v3M8 10V7a4 4 0 0 1 8 0v3"/></svg>${t.locked}</span>
        <p>${t.lockedText}</p>
      </div>
    </div>
    <p>${t.linked}</p>
    <p class="note">${t.scope}</p>
    <p>${t.resume}</p>

    <hr>
    <h2 id="translation">${t.translationTitle}</h2>
    <p>${t.connection}</p>
    <p>${t.dataIntro}</p>
    <ul>
      <li>${t.incoming}</li>
      <li>${t.email}</li>
      <li>${t.draft}</li>
      <li>${t.history}</li>
      <li>${t.captions}</li>
    </ul>
    <p>${t.send}</p>
    <p>${t.disable}</p>
    <p>${t.terms}</p>
    <p>${t.gemini}</p>
    <p>${t.demo}</p>

    <h2 id="channels">${t.channelsTitle}</h2>
    <p>${t.delivery}</p>
    <p>${t.phone}</p>
    <p>${t.discovery}</p>
    <p>${t.contacts}</p>

    <h2 id="storage">${t.storageTitle}</h2>
    <p>${t.storage}</p>
    <p>${t.deletion}</p>
    <p>${t.backups}</p>

    <h2 id="purchases">${t.purchasesTitle}</h2>
    <p>${t.card}</p>
    <p>${t.tribute}</p>
    <p>${t.purchases}</p>

    <h2 id="support">${t.supportTitle}</h2>
    <p>${t.form}</p>
    <p>${t.cloudflare}</p>

    <h2 id="statistics">${t.statsTitle}</h2>
    ${t.stats}

    <h2 id="rights">${t.rightsTitle}</h2>
    <p>${t.rights}</p>
    <p>${t.developer}</p>`;
  return { style, logo, date: t.date, title: t.title, body: body.replaceAll('{support}', support) };
}
