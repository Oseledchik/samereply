import { randomUUID } from 'node:crypto';
import { homedir, userInfo } from 'node:os';
import { delimiter, join } from 'node:path';
import { fail } from './store.mjs';

export function localAgentEnvironment() {
  const keys = ['HOME','PATH','TMPDIR','TEMP','TMP','LANG','LC_ALL','USERPROFILE','LOCALAPPDATA','APPDATA','SystemRoot','PATHEXT','ComSpec','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'];
  const env = Object.fromEntries(keys.filter(key => process.env[key] != null).map(key => [key,process.env[key]]));
  // App Sandbox redirects HOME. Resolve the executables only; leave HOME and login data in the container.
  const sandboxed = process.platform === 'darwin' && process.env.APP_SANDBOX_CONTAINER_ID;
  const bin = join(sandboxed ? userInfo().homedir : homedir(),'.local','bin');
  const agyWindows = process.platform === 'win32' && join(env.LOCALAPPDATA || join(homedir(),'AppData','Local'),'agy','bin');
  env.PATH = [bin,agyWindows,env.PATH].filter(Boolean).join(delimiter);
  return env;
}

export function agentSelection({ preference,getSetting,setSetting,translateDraft }) {
  let checked, revision = 0;
  const status = () => JSON.parse(getSetting(preference) || 'null');
  const forgetCheck = () => { checked = undefined; revision++; };
  return {
    status,
    forgetCheck,
    async check(model,effort = '') {
      if (typeof model !== 'string' || !model || typeof effort !== 'string') throw fail(400,'Выбери модель.');
      forgetCheck();
      const current = revision;
      const { text,name } = await translateDraft({model,effort},'Привет, как дела?','ru','es');
      if (current !== revision) throw fail(409,'Сначала проверь перевод.');
      const token = randomUUID();
      checked = { token,selection:{model,name,effort},expires:Date.now()+10*60_000 };
      return { token,text };
    },
    finish(token) {
      if (!checked || checked.token !== token || Date.now() > checked.expires) throw fail(409,'Сначала проверь перевод.');
      setSetting(preference,JSON.stringify(checked.selection));
      forgetCheck();
    },
    async translate(text,from,to,context,signal) {
      const selection = status();
      if (!selection) throw fail(503,'Сначала выбери модель переводчика.');
      return (await translateDraft(selection,text,from,to,context,signal)).text;
    },
  };
}
