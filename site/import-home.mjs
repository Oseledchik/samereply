// Import the static design handoff without running its scripts or copying launch files.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , sample, packet] = process.argv;
assert(sample && packet, 'node site/import-home.mjs <samereply-light> <copy.json>');
const pack = JSON.parse(readFileSync(packet, 'utf8'));
assert.equal(pack.id, 'SR-HOME-COPY-20261212 / rev1');
assert.equal(pack.source.id, 'SR-HOME-DESIGN-20261212 / rev1');
const preview = join(sample, 'preview');
const output = new URL('./home/', import.meta.url);
const files = new Map();
// The original preview predates the in-app support and update policy.
const activation = {
  en:["How long is the wait in the free version?","Activate in the app to remove the delay and get all in-app updates and personal support. Manual updates and critical fixes are free for everyone."],
  ru:["Сколько ждать в бесплатной версии?","Активируйте SameReply в приложении, чтобы убрать задержку, получать все обновления из приложения и писать разработчику. Обновление вручную и критические исправления бесплатны для всех."],
  es:["¿Cuánto hay que esperar en la versión gratuita?","Activá SameReply en la aplicación para quitar la espera, recibir todas las actualizaciones desde la aplicación y acceder a soporte personal. Las actualizaciones manuales y las correcciones críticas son gratis para todos."],
  pt:["Quanto tempo é preciso esperar na versão gratuita?","Ative o SameReply no aplicativo para remover a espera, receber todas as atualizações pelo aplicativo e ter suporte personalizado. As atualizações manuais e as correções críticas são gratuitas para todos."],
  fr:["Combien de temps faut-il attendre dans la version gratuite ?","Activez SameReply dans l’application pour supprimer le délai, bénéficier de toutes les mises à jour intégrées et d’une assistance personnalisée. Les mises à jour manuelles et les correctifs critiques restent gratuits pour tous."],
};
const assetName = /\b[\w-]+\.([0-9a-f]{12})\.(?:avif|webp|woff2|svg|css|js)\b/g;
function collect(text) {
  for (const [name, digest] of text.matchAll(assetName)) {
    const path = 'assets/' + name;
    if (files.has(path)) continue;
    const body = readFileSync(join(preview, path));
    assert.equal(createHash('sha256').update(body).digest('hex').slice(0, 12), digest, name);
    files.set(path, body);
    if (/\.(?:js|css)$/.test(name)) collect(body.toString());
  }
}

for (const locale of ['en', 'ru', 'es', 'pt', 'fr']) {
  const c = pack.locales[locale];
  const html = readFileSync(join(preview, locale === 'en' ? '' : locale, 'index.html'), 'utf8')
    .replace(/(href|value)="(?:\.\.\/)?(?:(ru|es|pt|fr)\/)?index\.html"/g, (_, key, lang) => key + '="/' + (lang || '') + '"')
    .replace(/(<a\b[^>]*href=")https:\/\/samereply\.impria\.app\//g, '$1/')
    .replace(/(^|[" ,])(?:\.\.\/)?assets\//g, '$1/assets/');
  for (const phrase of [c.hero.title, c.price.explanation, ...Object.values(c.offer), c.download.beforeRelease]) {
    assert(html.includes(phrase), locale + ': ' + phrase);
  }
  assert.doesNotMatch(html, /index\.html|\.dmg|ru-01-preview|web\.tribute\.tg|SameReplyKeysBot|\/api\/license|\$(?:10|20)\b|<form\b/i);
  collect(html);
  const [question, benefits] = activation[locale];
  files.set('home-' + locale + '.html', html.replace(c.price.title,question).replace(c.offer.inApp,benefits));
}
files.set('nunito-OFL.txt', readFileSync(join(sample, 'nunito-OFL.txt')));
mkdirSync(new URL('assets/', output), {recursive: true});
for (const [path, body] of files) writeFileSync(new URL(path, output), body);
console.log('Imported ' + files.size + ' files to site/home');
