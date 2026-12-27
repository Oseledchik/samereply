// A page for people who search how to translate a voice message. Linked from the footers only.
const copy = {
  ru: {
    link: 'Перевод голосовых', title: 'Как перевести голосовое сообщение в WhatsApp',
    description: 'SameReply на Mac и Windows расшифровывает голосовые из WhatsApp и переводит их на ваш язык.',
    lead: 'Вам прислали голосовое на языке, который вы не понимаете. SameReply на компьютере покажет, что в нём сказано, и переведёт на ваш язык.',
    button: 'Скачать бесплатно', image: ['voice-ru.0778c4dd56fa.webp', 502, 'Голосовое на испанском с расшифровкой и переводом на русский'],
    steps: ['Три шага', 'Установите SameReply на Mac или Windows.', 'Подключите WhatsApp и свой ИИ: ChatGPT, Claude или Google. Программа предложит скачать распознавание речи.', 'Откройте чат. Расшифровка и перевод нового голосового появятся сами, рядом друг с другом.'],
    reply: ['Ответить тоже можно', 'Напишите или надиктуйте ответ на своём языке. Перед отправкой вы увидите перевод.'],
    faq: ['Частые вопросы',
      ['Это бесплатно?', 'Да, перевод голосовых есть в бесплатной версии*.'],
      ['Какой длины голосовое можно перевести?', 'До 2 минут.'],
      ['Работает на телефоне?', 'Нужен компьютер с SameReply. С подпиской Plus можно подключить телефон и читать переводы на нём, пока компьютер включён.'],
      ['Куда уходит голосовое?', 'Речь распознаётся на вашем компьютере. Для перевода текст получает выбранный вами ИИ.']],
    fine: '* У ИИ-сервиса свои лимиты. В бесплатной SameReply после 15 отправленных за день сообщений перед отправкой пауза 15 секунд.'
  },
  en: {
    link: 'Translate voice messages', title: 'How to translate a WhatsApp voice message',
    description: 'SameReply for Mac and Windows transcribes WhatsApp voice messages and translates them into your language.',
    lead: 'Someone sent you a voice message in a language you don’t understand. SameReply on your computer shows what it says and translates it into your language.',
    button: 'Download free', image: ['voice-en.d29160c1d927.webp', 502, 'A Spanish voice message with its transcript and English translation'],
    steps: ['Three steps', 'Install SameReply on a Mac or Windows computer.', 'Connect WhatsApp and your own AI: ChatGPT, Claude or Google. The app offers to download speech recognition.', 'Open the chat. The transcript and translation of a new voice message appear on their own, side by side.'],
    reply: ['You can answer too', 'Type or dictate your reply in your own language. You see the translation before you send it.'],
    faq: ['Common questions',
      ['Is it free?', 'Yes, voice message translation is included in the free version*.'],
      ['How long can a voice message be?', 'Up to 2 minutes.'],
      ['Does it work on a phone?', 'You need a computer with SameReply. With SameReply Plus you can connect your phone and read the translations on it while the computer is on.'],
      ['Where does the voice message go?', 'Speech is recognized on your computer. For translation, the text goes to the AI you chose.']],
    fine: '* The AI service has its own limits. In the free version of SameReply, after 15 messages sent in a day there is a 15-second pause before each send.'
  },
  es: {
    link: 'Traducir audios', title: 'Cómo traducir un audio de WhatsApp',
    description: 'SameReply para Mac y Windows pasa los audios de WhatsApp a texto y los traduce a tu idioma.',
    lead: 'Te mandaron un audio en un idioma que no entendés. SameReply, en tu computadora, te muestra qué dice y lo traduce a tu idioma.',
    button: 'Descargar gratis', image: ['voice-es.4919649c426e.webp', 542, 'Un audio en inglés con su texto y la traducción al español'],
    steps: ['Tres pasos', 'Instalá SameReply en una computadora con Mac o Windows.', 'Conectá WhatsApp y tu IA: ChatGPT, Claude o Google. La aplicación te ofrece descargar el reconocimiento de voz.', 'Abrí el chat. El texto y la traducción de un audio nuevo aparecen solos, uno al lado del otro.'],
    reply: ['También podés responder', 'Escribí o dictá tu respuesta en tu idioma. Ves la traducción antes de enviarla.'],
    faq: ['Preguntas frecuentes',
      ['¿Es gratis?', 'Sí, la traducción de audios está en la versión gratuita*.'],
      ['¿De cuánto puede ser el audio?', 'De hasta 2 minutos.'],
      ['¿Funciona en el teléfono?', 'Necesitás una computadora con SameReply. Con SameReply Plus podés conectar el teléfono y leer ahí las traducciones mientras la computadora esté encendida.'],
      ['¿A dónde va el audio?', 'La voz se reconoce en tu computadora. Para traducir, el texto va a la IA que elijas.']],
    fine: '* El servicio de IA tiene sus propios límites. En la versión gratuita de SameReply, después de 15 mensajes enviados en el día hay una pausa de 15 segundos antes de cada envío.'
  },
  pt: {
    link: 'Traduzir áudios', title: 'Como traduzir áudio do WhatsApp',
    description: 'O SameReply para Mac e Windows transcreve áudios do WhatsApp e traduz para o seu idioma.',
    lead: 'Mandaram um áudio em um idioma que você não entende. O SameReply, no computador, mostra o que ele diz e traduz para o seu idioma.',
    button: 'Baixar grátis', image: ['voice-pt.e39f04c84f35.webp', 502, 'Um áudio em espanhol com a transcrição e a tradução para o português'],
    steps: ['Três passos', 'Instale o SameReply em um computador Mac ou Windows.', 'Conecte o WhatsApp e a sua IA: ChatGPT, Claude ou Google. O aplicativo oferece baixar o reconhecimento de fala.', 'Abra a conversa. A transcrição e a tradução de um áudio novo aparecem sozinhas, lado a lado.'],
    reply: ['Dá para responder também', 'Digite ou dite a resposta no seu idioma. Você vê a tradução antes de enviar.'],
    faq: ['Perguntas frequentes',
      ['É grátis?', 'Sim, a tradução de áudios está na versão gratuita*.'],
      ['Qual a duração máxima do áudio?', 'Até 2 minutos.'],
      ['Funciona no celular?', 'É preciso um computador com o SameReply. Com o SameReply Plus você conecta o celular e lê as traduções nele enquanto o computador estiver ligado.'],
      ['Para onde vai o áudio?', 'A fala é reconhecida no seu computador. Para traduzir, o texto vai para a IA que você escolher.']],
    fine: '* O serviço de IA tem os próprios limites. Na versão gratuita do SameReply, depois de 15 mensagens enviadas no dia há uma pausa de 15 segundos antes de cada envio.'
  },
  fr: {
    link: 'Traduire les vocaux', title: 'Comment traduire un message vocal WhatsApp',
    description: 'SameReply pour Mac et Windows transcrit les messages vocaux WhatsApp et les traduit dans votre langue.',
    lead: 'On vous a envoyé un vocal dans une langue que vous ne comprenez pas. SameReply, sur votre ordinateur, affiche ce qu’il dit et le traduit dans votre langue.',
    button: 'Télécharger gratuitement', image: ['voice-fr.cc0ebc610bfb.webp', 502, 'Un message vocal en espagnol avec sa transcription et sa traduction en français'],
    steps: ['Trois étapes', 'Installez SameReply sur un ordinateur Mac ou Windows.', 'Connectez WhatsApp et votre IA : ChatGPT, Claude ou Google. L’application propose de télécharger la reconnaissance vocale.', 'Ouvrez la conversation. La transcription et la traduction d’un nouveau vocal apparaissent toutes seules, côte à côte.'],
    reply: ['Vous pouvez aussi répondre', 'Écrivez ou dictez votre réponse dans votre langue. Vous voyez la traduction avant l’envoi.'],
    faq: ['Questions fréquentes',
      ['Est-ce gratuit ?', 'Oui, la traduction des vocaux est incluse dans la version gratuite*.'],
      ['Quelle est la durée maximale ?', 'Jusqu’à 2 minutes.'],
      ['Est-ce que ça marche sur un téléphone ?', 'Il faut un ordinateur avec SameReply. Avec SameReply Plus, vous pouvez connecter votre téléphone et y lire les traductions tant que l’ordinateur est allumé.'],
      ['Où part le vocal ?', 'La parole est reconnue sur votre ordinateur. Pour la traduction, le texte est envoyé à l’IA que vous avez choisie.']],
    fine: '* Le service d’IA a ses propres limites. Dans la version gratuite de SameReply, après 15 messages envoyés dans la journée, une pause de 15 secondes précède chaque envoi.'
  }
};

const style = `
.cta{display:inline-block;background:var(--mint);color:#0b1824;font-weight:700;padding:.8rem 1.5rem;border-radius:.65rem;text-decoration:none}
a.cta:hover{color:#0b1824;background:#c5f5df}
main img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:.9rem;margin:1.4rem 0}
main h2{font-size:1.35rem;line-height:1.3;margin:2rem 0 .6rem}
main ol{padding-left:1.3rem;color:#c3d6e0}main li{margin-bottom:.6rem}
main h3{font-size:1.05rem;margin:1.3rem 0 .3rem}main h3+p{margin:.3rem 0}
.fine{font-size:.8rem;color:#8fa3b5;margin-top:2rem}`;

export const voiceLink = lang => copy[lang].link;

export function voicePage(lang, home) {
  const t = copy[lang];
  const [file, height, alt] = t.image;
  const [stepsTitle, ...steps] = t.steps;
  const [faqTitle, ...faq] = t.faq;
  return {
    title: t.title, description: t.description, style,
    body: `<p>${t.lead}</p>
<a class="cta" href="${home}#CTA">${t.button}</a>
<img src="/assets/${file}" width="1186" height="${height}" alt="${alt}">
<h2>${stepsTitle}</h2><ol>${steps.map(s => `<li>${s}</li>`).join('')}</ol>
<h2>${t.reply[0]}</h2><p>${t.reply[1]}</p>
<h2>${faqTitle}</h2>${faq.map(([q, a]) => `<h3>${q}</h3><p>${a}</p>`).join('')}
<p class="fine">${t.fine}</p>`
  };
}
