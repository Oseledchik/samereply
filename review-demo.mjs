import { randomUUID } from 'node:crypto';
import { fail } from './store.mjs';

const number = '+12025550109'; // Reserved North American fictional number.
const pairs = [
  ['Hi! When can I pick up my order?', '¡Hola! ¿Cuándo puedo retirar mi pedido?'],
  ['Your order will be ready on Friday.', 'Tu pedido estará listo el viernes.'],
  ['Your order will be ready on Saturday.', 'Tu pedido estará listo el sábado.'],
  ['Thanks!', '¡Gracias!'],
  ['Great, thank you!', '¡Genial, gracias!'],
  ['Hi!', '¡Hola!'],
  ['When can I pick up my order?', '¿Cuándo puedo retirar mi pedido?'],
];
const normalize = text => text.trim().toLowerCase().replace(/^[¿¡]+|[.!?]+$/g,'');

export function practiceChat(store, locale, { primary, translate, manual, files, onSend }) {
  store.setSetting('interface_locale',locale);
  store.setLanguagePreferences({ primary, fluent:[] });
  const { id } = store.createContact(number,'SameReply · Demo',null,primary === 'es' ? 'en' : 'es');
  return {
    demo:{ id, practice:true, guided:true, manual, files, samples:[] },
    translation:{ configured:() => true, translate },
    transport:() => ({
      status:() => ({ state:'idle' }),
      async send(address, _text, claim) {
        if (address !== number) throw fail(403,'Действие недоступно в демочате.');
        claim(randomUUID());
        onSend?.();
      },
      stop() {},
    }),
  };
}

export function reviewChat(store, locale, guided) {
  store.setSetting('interface_locale',locale);
  store.setLanguagePreferences({ primary:'en', fluent:[] });
  const name = 'Lucía · Demo';
  const { id } = store.createContact(number,name,null,'es');
  const answer = onMessage => onMessage({ number, name, body:pairs[4][1], providerId:randomUUID() });
  return {
    demo:{ id, guided, samples:[pairs[1][0],pairs[2][0]] },
    translation:{
      configured:() => false,
      async translate(text,from,to,context) {
        const source = from === 'en' && to === 'es' ? 0 : from === 'es' && to === 'en' ? 1 : -1;
        const one = phrase => {
          const pair = source < 0 ? null : pairs.find(row => normalize(row[source]) === normalize(phrase));
          if (!pair) throw fail(422,'В демочате используй одну из фраз-примеров.');
          return pair[1-source];
        };
        if (context?.markers) {
          const pieces = text.split(/(⟦PART_[^⟦⟧]+⟧)/g);
          return context.markers.map((marker,i) => marker + ' ' + one(pieces[i*2+2])).join('\n');
        }
        return Array.from(new Intl.Segmenter(from,{granularity:'sentence'}).segment(text), s => one(s.segment)).join(' ');
      },
    },
    transport({ onMessage }) {
      onMessage({ number, name, body:pairs[0][1], providerId:'review-greeting' });
      return {
        status:() => ({ state:'idle' }),
        async send(address, _text, claim) {
          if (address !== number) throw fail(403,'Действие недоступно в демочате.');
          claim(randomUUID());
          answer(onMessage);
        },
        stop() {},
      };
    },
  };
}
