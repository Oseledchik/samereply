const labels = {
  ru:['Скачать бесплатно','Скачать','Mac и Windows','Продажи пока закрыты. Ключ или промокод можно ввести в настройках.'],
  en:['Download free','Download','Mac and Windows','Sales are not open yet. You can enter a key or promo code in Settings.'],
  es:['Descargar gratis','Descargar','Mac y Windows','La venta aún no está abierta. Podés ingresar tu clave o código promocional en Ajustes.'],
  pt:['Baixar grátis','Baixar','Mac e Windows','As vendas ainda não começaram. Insira sua chave ou código promocional nas configurações.'],
  fr:['Télécharger gratuitement','Télécharger','Mac et Windows','Les ventes ne sont pas encore ouvertes. Vous pouvez saisir une clé ou un code promo dans les paramètres.'],
};
// Under the main button: works with what the visitor already has.
const hero = {
  ru:['Скачать для Mac', 'Скачать для Windows', 'Работает с вашим ChatGPT, Claude или Google', 'Для Mac с Apple Silicon и Windows'],
  en:['Download for Mac', 'Download for Windows', 'Works with your ChatGPT, Claude or Google account', 'For Apple Silicon Macs and Windows'],
  es:['Descargar para Mac', 'Descargar para Windows', 'Funciona con tu cuenta de ChatGPT, Claude o Google', 'Para Mac con Apple Silicon y Windows'],
  pt:['Baixar para Mac', 'Baixar para Windows', 'Funciona com sua conta do ChatGPT, Claude ou Google', 'Para Mac com Apple Silicon e Windows'],
  fr:['Télécharger pour Mac', 'Télécharger pour Windows', 'Fonctionne avec votre compte ChatGPT, Claude ou Google', 'Pour Mac Apple Silicon et Windows'],
};
// Shown where people choose a download: the computer comes first, the phone second.
const computerFirst = {
  ru:'Сначала установите SameReply на компьютер. Телефон подключается потом, из самой программы.',
  en:'Install SameReply on your computer first. You connect your phone afterwards, from the app.',
  es:'Primero instalá SameReply en la computadora. El celular se conecta después, desde la aplicación.',
  pt:'Primeiro instale o SameReply no computador. O celular é conectado depois, pelo aplicativo.',
  fr:'Installez d’abord SameReply sur votre ordinateur. Le téléphone se connecte ensuite, depuis l’application.',
};
const storeSoon = { ru:'Скоро', en:'Coming soon', es:'Próximamente', pt:'Em breve', fr:'Bientôt' };
// Windows-установщик без подписи Microsoft: показываем проверку только для той сборки, которую проверяли.
const windowsScans = {
  '1.2.0':'7ed2d0a843c074e4f2926345d96b0fd84100d23e61d31fca475c9b05da9dc5bb',
  '1.2.1':'8430df5437b0525cffced56a26d8f22e69191eef25cc949cb0bf2e432fc3a241',
  '1.3.0':'9150b3b077847ae53546b02c6b24de443449e5cd4758a34680a0decffb80bd42',
  '1.4.0':'7bda7feff119c7a8728c77c39f8fb9c2e829459e0041858821d64522cd88ad4c',
  '1.5.0':'fda7b68cd4e4258e77fc53f0490d12eedff05e94602987146f6a98333c269405',
  '1.5.1':'5d7e36b6dd018d6447eaa9d65b8769cf08d9754337d40a3a132c226345904ae0',
};
const scanText = {
  ru:['У Windows-версии пока нет официальной цифровой подписи, поэтому Windows может показать предупреждение. Мы проверили этот установщик на VirusTotal: ни один антивирус не нашёл угроз.','Посмотреть отчёт'],
  en:['The Windows version has no official digital signature yet, so Windows may show a warning. We checked this installer on VirusTotal: no antivirus engine found a threat.','View the report'],
  es:['La versión para Windows todavía no tiene firma digital oficial, así que Windows puede mostrar una advertencia. Revisamos este instalador en VirusTotal: ningún antivirus encontró amenazas.','Ver el informe'],
  pt:['A versão para Windows ainda não tem assinatura digital oficial, por isso o Windows pode exibir um aviso. Verificamos este instalador no VirusTotal: nenhum antivírus encontrou ameaças.','Ver o relatório'],
  fr:['La version Windows n’a pas encore de signature numérique officielle, Windows peut donc afficher un avertissement. Nous avons vérifié cet installateur sur VirusTotal : aucun antivirus n’a détecté de menace.','Voir le rapport'],
};
const version = /^\d{1,8}\.\d{1,8}\.\d{1,8}$/;
const style = `<style>
#CTA{scroll-margin-top:110px}
#HERO .download,#CTA .download,.plusBlock .download,header .download{display:inline-flex;align-items:center;justify-content:center;gap:10px;border-radius:10px;padding:13px 21px;background:var(--m,#a5efcf);color:#10222d;font-size:16px;font-weight:700;text-decoration:none;line-height:1.3}
#HERO .download:hover,#CTA .download:hover,.plusBlock .download:hover,header .download:hover{background:#d1ffeb}
#HERO .download:focus-visible,#CTA .download:focus-visible,.plusBlock .download:focus-visible,header .download:focus-visible{outline:2px solid white;outline-offset:4px}
#CTA .download::before{content:"↓";font-size:20px;line-height:1}
#CTA.directCTA{align-items:start}
#CTA .store-soon:disabled{display:block;max-width:100%;margin:12px auto 0;padding:10px 16px;border:1px solid #51616e;border-radius:10px;background:#2b3945;color:#c0c9d0;font:inherit;font-size:14px;font-weight:600;line-height:1.35;opacity:1;cursor:default}
.windows .scan{max-width:44ch;margin:14px auto 0;font-size:13px;line-height:1.45;color:#b7cbda}
.windows .scan a{color:var(--m,#a5efcf)}
.windows .scan code{display:block;margin-top:6px;font-size:11px;overflow-wrap:anywhere}
#HERO .heroDownload{margin:18px 0 6px}
#HERO .heroNote{margin:4px auto 14px;font-size:14px;line-height:1.5;color:#b7cbda}
#HERO .heroNote a{color:inherit}
.computerFirst{grid-column:1/-1;max-width:56ch;margin:0 auto;text-align:center;font-size:16px;line-height:1.45}
header .download{padding:9px 14px;font-size:14px;white-space:nowrap}
@media(max-width:1100px){header .download{display:none}}
</style>`;

// The live homepage includes extra copy and animation. Enhance it without replacing its assets.
export function downloadPage(html,lang,env,agent = '') {
  const [free,download,platforms,closed] = labels[lang] || labels.en;
  html = html.replace(/(<button data-dest="PRICE">)[^<]+/, '$1SameReply Plus')
    .replace('<!--sales-->', env.SALES_OPEN === true ? '' : `<small class="sale-note">${closed}</small>`);
  const mac = env.MAC_DOWNLOAD, win = env.WINDOWS_RELEASES?.[0];
  if (!version.test(mac?.version) || !version.test(win?.version)) return html;
  const button = (file,href) => `<a class="download" href="${href}" download>${download} ${file}</a>`;
  const macLink = button('DMG','/downloads/mac-arm64/'+mac.version+'.dmg');
  const store = `<button type="button" class="store-soon" disabled>Mac App Store · ${storeSoon[lang] || storeSoon.en}</button>`;
  const winLink = button('EXE','/updates/win-x64/'+win.version+'.exe');
  const sha = windowsScans[win.version];
  const [scanNote,scanLink] = scanText[lang] || scanText.en;
  const scan = sha ? `<p class="scan">${scanNote} <a href="https://www.virustotal.com/gui/file/${sha}" target="_blank" rel="noopener">${scanLink}</a><code>SHA-256: ${sha}</code></p>` : '';
  const [forMac,forWindows,works,systems] = hero[lang] || hero.en;
  // Android agents contain "Linux" and iPhone ones "Mac OS X": phones keep the plain button.
  const phone = /iPhone|iPad|Android|Mobile/i.test(agent);
  const start = !phone && /Windows/.test(agent) ? `<a class="download heroDownload" href="/updates/win-x64/${win.version}.exe" download>${forWindows}</a>` :
    !phone && /Macintosh/.test(agent) ? `<a class="download heroDownload" href="/downloads/mac-arm64/${mac.version}.dmg" download>${forMac}</a>` :
    `<a class="download heroDownload" href="#CTA">${free}</a>`;
  const heroBlock = `${start}<p class="heroNote">${works}<br><a href="#CTA">${systems}</a></p>`;
  return html.replace(/Mac(?=\s*:)/g,platforms)
    .replace('</head>',style+'<script defer src="/funnel.js"></script></head>')
    .replace(/(<button data-dest="CTA">)[^<]+/, '$1'+free)
    .replace(/(<div id="HERO"[^>]*>[\s\S]*?<\/p>)/, (_,intro)=>intro+heroBlock)
    .replace('</select></header>',`</select><a class="download" href="#CTA">${free}</a></header>`)
    .replace(/<div class="mac">[\s\S]*?<div class="mockStatus"/,
      `<p class="computerFirst">${computerFirst[lang] || computerFirst.en}</p>`+
      `<div class="mac"><h2>macOS</h2><p>Apple Silicon · ${mac.version}</p>${macLink}${store}</div>`+
      `<div class="windows"><h2>Windows</h2><p>x64 · ${win.version}</p>${winLink}${scan}</div><div class="mockStatus"`);
}
