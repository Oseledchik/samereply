// Every listed code is supported by the bundled multilingual Whisper Base model as well.
const codes = 'ru es en pt fr de it nl ca eu gl sv no da fi is el pl cs sk sl hr sr bs ro hu bg uk be lt lv et tr ar he fa ur hi bn pa gu ta te kn ml mr ne si th vi id ms tl zh ja ko sw af am ka hy'.split(' ');
const originalNames = { ru:'Русский', es:'Español', en:'English', pt:'Português', fr:'Français' };
export const languages = Object.freeze(Object.fromEntries(codes.map(code => [
  code, originalNames[code] || new Intl.DisplayNames([code,'en'],{ type:'language' }).of(code),
])));
export const defaultLanguagePreferences = { primary:'ru', fluent:['en'] };
