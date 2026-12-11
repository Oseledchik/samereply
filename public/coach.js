import { t } from './i18n.js';

const box = document.getElementById('context-coach');
const $ = id => document.getElementById(id);
const edge = 10;
const clamp = (value,min,max) => Math.max(min,Math.min(value,max));
export const activeModal = () =>
  document.activeElement?.closest('dialog:modal') || [...document.querySelectorAll('dialog:modal')].at(-1);

// Keep the bubble above its active dialog without trapping clicks or keyboard focus.
export function createCoach() {
  let step, target, frame = 0, entrance, revealed, docked;
  const observer = new MutationObserver(schedule);
  function clearTarget() {
    if (!target) return;
    target.removeAttribute('data-coach-focus');
    const ids = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== 'coach-message');
    if (ids.length) target.setAttribute('aria-describedby',ids.join(' '));
    else target.removeAttribute('aria-describedby');
    target = undefined;
  }
  function suspend() {
    clearTarget();
    clearDock();
    if (box.matches(':popover-open')) box.hidePopover();
  }
  function clearDock() {
    docked?.removeAttribute('data-coach-dock');
    docked?.style.removeProperty('--coach-reserve');
    docked = undefined;
  }
  function schedule() {
    if (step && !frame) frame = requestAnimationFrame(position);
  }
  function resize() {
    revealed = undefined;
    schedule();
  }
  function position() {
    frame = 0;
    if (!step) return;
    const modal = activeModal();
    if (docked && docked !== modal) clearDock();
    const side = innerWidth >= 840;
    if (docked) docked.dataset.coachDock = side ? 'side' : 'bottom';
    const host = modal || document.body;
    const bounds = modal?.getBoundingClientRect();
    const available = el => el.checkVisibility({checkVisibilityCSS:true}) && el.getClientRects().length;
    const visible = el => {
      if (!available(el)) return false;
      const {left,right,top,bottom} = el.getBoundingClientRect();
      return right > 0 && bottom > (bounds?.top ?? 0) && left < innerWidth && top < Math.min(bounds?.bottom ?? innerHeight,innerHeight);
    };
    const candidates = step.targets.flatMap(selector => [...host.querySelectorAll(selector)]);
    const match = candidates.find(visible);
    if (!match && modal && step.backToBoard) {
      const offscreen = candidates.find(available);
      if (offscreen && offscreen !== revealed) {
        revealed = offscreen;
        offscreen.scrollIntoView({block:'nearest'});
        schedule();
        return;
      }
    }
    const current = match || (step.backToBoard && modal && [...modal.querySelectorAll('[data-close],h1')].find(visible));
    if (!current) { suspend(); return; }
    const message = $('coach-message');
    const text = match ? step.message : step.backToBoard;
    if (message.textContent !== text) message.textContent = text;
    if (current !== target) {
      clearTarget();
      target = current;
      target.dataset.coachFocus = '';
      const described = target.getAttribute('aria-describedby');
      target.setAttribute('aria-describedby',described ? described+' coach-message' : 'coach-message');
    }
    if (box.parentElement !== host) {
      if (box.matches(':popover-open')) box.hidePopover();
      host.append(box);
    }
    if (!box.matches(':popover-open')) box.showPopover();
    const w = box.offsetWidth, h = box.offsetHeight;
    if (modal) {
      docked = modal;
      modal.dataset.coachDock = side ? 'side' : 'bottom';
      modal.style.setProperty('--coach-reserve',`${h+edge}px`);
    }
    const panel = modal?.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const left = side ? clamp((panel?.right ?? innerWidth)+edge,edge,innerWidth-w-edge) : (innerWidth-w)/2;
    const top = side && panel ? clamp(rect.top,edge,innerHeight-h-edge) : innerHeight-h-edge;
    box.style.left = `${Math.round(left)}px`;
    box.style.top = `${Math.round(top)}px`;
    if (modal && match && (rect.top < panel.top || rect.bottom > panel.bottom) && match !== revealed) {
      revealed = match;
      match.scrollIntoView({block:'nearest'});
    }
    if (entrance !== step.id) {
      entrance = step.id;
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        $('coach-icon').animate([{transform:'translateY(8px) scale(.85)',opacity:0},
          {transform:'translateY(-4px) scale(1.08)',opacity:1,offset:.65},{transform:'none',opacity:1}],
        {duration:310,easing:'ease-out'});
      }
    }
  }
  function key(e) {
    if (e.key === 'Escape' && box.matches(':popover-open') &&
        (box.contains(e.target) || !e.target.closest?.('dialog:modal'))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      step?.close();
    }
  }
  return {
    show(next) {
      if (step?.id !== next.id) revealed = undefined;
      if (!step) {
        observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['hidden','open','data-chat-open']});
        window.addEventListener('resize',resize);
        document.addEventListener('scroll',schedule,true);
        document.addEventListener('focusin',schedule);
        document.addEventListener('keydown',key,true);
      }
      step = next;
      $('coach-title').textContent = step.title;
      $('coach-count').textContent = step.count || '';
      const message = $('coach-message');
      if (message.textContent !== step.message) message.textContent = step.message;
      $('coach-prev').hidden = !step.prev;
      $('coach-next').hidden = !step.next;
      $('coach-next').textContent = step.nextLabel || t('Дальше');
      $('coach-prev').textContent = t('Назад');
      $('coach-prev').onclick = step.prev || null;
      $('coach-next').onclick = step.next || null;
      $('coach-hide').onclick = step.close;
      schedule();
    },
    hide() {
      step = entrance = revealed = undefined;
      observer.disconnect();
      window.removeEventListener('resize',resize);
      document.removeEventListener('scroll',schedule,true);
      document.removeEventListener('focusin',schedule);
      document.removeEventListener('keydown',key,true);
      cancelAnimationFrame(frame); frame = 0;
      suspend();
      if (box.parentElement !== document.body) document.body.append(box);
    },
  };
}
