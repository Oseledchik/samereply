import { guideLessons, guideProgress } from './guide-content.js';
import { getLanguage, localizedError, t } from './i18n.js';

const actionLabels = {
  demo:'Демочат', language:'Настроить языки', interface:'Язык интерфейса',
  translator:'Настроить переводчик', whatsapp:'Настройки WhatsApp', contact:'Новый контакт',
  email:'Настроить почту', contacts:'Контакты', groups:'Добавить группу', board:'Чаты', archive:'Архив',
  workspace:'Рабочая папка', settings:'Настройки', phone:'Телефон',
};
const boardActions = new Set(['contact','contacts','groups','board','archive']);
const $ = id => document.getElementById(id);
const normalize = value => value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const textFor = item => item.text[getLanguage()] || item.text.en;
function node(tag,text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}
function button(label,action,className = 'button') {
  const element = node('button',label);
  element.type = 'button';
  element.className = className;
  element.onclick = action;
  return element;
}

export function createHelpGuide({ save, runAction, hideReminder, hasTourProgress }) {
  const panel = $('help-guide'), search = $('help-search'), list = $('help-lessons');
  let progress = guideProgress(), pendingSave = Promise.resolve();
  let actionRunning = false;

  function report(error) {
    $('help-error').textContent = localizedError(error.message);
    $('help-error').hidden = false;
  }
  function matching() {
    const terms = normalize(search.value).trim().split(/\s+/).filter(Boolean);
    return guideLessons.filter(item => terms.every(term => normalize(textFor(item).join(' ')).includes(term)));
  }
  function update(next) {
    const snapshot = progress = guideProgress(next);
    $('help-error').hidden = true;
    render();
    // Keep the last click as the saved position, even when navigation is rapid.
    pendingSave = pendingSave.then(() => save(snapshot)).catch(report);
  }
  function select(item,done = progress.done) {
    update({ ...progress, lesson:item.id, done });
    $('help-question').focus();
  }
  async function doAction(id,control) {
    if (actionRunning) return;
    actionRunning = control.disabled = true;
    $('help-error').hidden = true;
    try {
      if (boardActions.has(id)) panel.close();
      await runAction(id);
    } catch (error) {
      if (!panel.open) panel.showModal();
      report(error);
    } finally { actionRunning = control.disabled = false; }
  }
  function render() {
    $('help-tour').textContent = t(hasTourProgress() ? 'Продолжить показ' : 'Открыть подсказки');
    const visible = matching();
    const current = visible.find(item => item.id === progress.lesson);
    const done = new Set(progress.done);
    const scroll = list.scrollTop;
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.lesson;
    list.replaceChildren();
    for (const item of visible) {
      const number = guideLessons.indexOf(item) + 1;
      const entry = button(`${number}. ${textFor(item)[0]}`,() => select(item),'button help-item');
      entry.dataset.lesson = item.id;
      entry.toggleAttribute('data-read',done.has(item.id));
      if (item === current) entry.setAttribute('aria-current','step');
      list.append(entry);
    }
    list.scrollTop = scroll;
    if (focused) list.querySelector(`[data-lesson="${CSS.escape(focused)}"]`)?.focus({preventScroll:true});
    $('help-progress').textContent = t('Прочитано: {0} из {1}',done.size,guideLessons.length);
    $('help-empty').hidden = !!current;
    $('help-lesson').hidden = !current;
    if (!current) {
      $('help-empty').textContent = t(visible.length ? 'Выбери вопрос из результатов поиска.' : 'Ничего не найдено. Попробуй другой запрос.');
      return;
    }
    const [question,...steps] = textFor(current);
    $('help-question').textContent = question;
    $('help-steps').replaceChildren(...steps.map(step => node('li',step)));
    $('help-actions').replaceChildren(...current.actions.map(id =>
      button(t(actionLabels[id]),e => void doAction(id,e.currentTarget),'button primary')));
    $('help-done').textContent = t(done.has(current.id) ? 'Снять отметку' : 'Отметить прочитанным');
    $('help-done').setAttribute('aria-pressed',done.has(current.id));
    const next = guideLessons[guideLessons.indexOf(current)+1];
    $('help-next').textContent = t(next ? 'Дальше' : 'Завершить обучение');
    $('help-next').onclick = () => {
      done.add(current.id);
      search.value = '';
      if (next) select(next,[...done]);
      else { update({ ...progress, done:[...done] }); panel.close(); }
    };
  }

  search.oninput = render;
  $('help-done').onclick = () => {
    const done = new Set(progress.done);
    if (!done.delete(progress.lesson)) done.add(progress.lesson);
    update({ ...progress, done:[...done] });
  };
  $('help-hide').onclick = async e => {
    const control = e.currentTarget;
    control.disabled = true;
    try { await hideReminder(); panel.close(); }
    catch (error) { report(error); }
    finally { control.disabled = false; }
  };
  return {
    load(saved) { progress = guideProgress(saved); if (panel.open) render(); },
    open() {
      if (panel.open) return;
      search.value = '';
      $('help-error').hidden = true;
      render();
      panel.showModal();
      list.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
    },
    refreshLanguage() { if (panel.open) render(); },
  };
}
