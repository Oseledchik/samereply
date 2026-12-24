import { t } from './i18n.js';

const box = typeof document === 'object' ? document.getElementById('context-coach') : null;
const $ = id => document.getElementById(id);
const edge = 10;
const clamp = (value,min,max) => Math.max(min,Math.min(value,max));
export const activeModal = () =>
  document.activeElement?.closest('dialog:modal') || [...document.querySelectorAll('dialog:modal')].at(-1);

export function placeCoach({ innerWidth, innerHeight, modal, panel, rect, editor, coachWidth:w, coachHeight:h, targetId }) {
  const beside = editor?.height && editor.left >= w + 2*edge;
  const bottom = editor?.height && !beside ? editor.top : innerHeight;
  let maxHeight = bottom < innerHeight ? `min(45dvh, ${Math.max(64,bottom-2*edge)}px)` : '';
  let left = beside ? editor.left-w-edge :
    innerWidth >= 840 ? clamp((panel?.right ?? innerWidth)+edge,edge,innerWidth-w-edge) : (innerWidth-w)/2;
  let top = innerWidth >= 840 && panel ? clamp(rect.top,edge,innerHeight-h-edge) : Math.max(edge,bottom-h-edge);
  if (!modal && targetId === 'settings-open') {
    const targetLeft = clamp(rect.right-w,edge,innerWidth-w-edge);
    const overlapsEditor = !!(editor?.height && targetLeft < editor.right && targetLeft+w > editor.left);
    const limit = overlapsEditor ? Math.min(innerHeight,editor.top) : innerHeight;
    const spaceBelow = limit-rect.bottom-2*edge;
    if (spaceBelow >= Math.min(h,96)) {
      left = targetLeft;
      top = rect.bottom+edge;
      maxHeight = spaceBelow < h ? `${Math.max(96,Math.floor(spaceBelow))}px` : '';
    } else if (rect.left-w-2*edge >= 0) {
      left = clamp(rect.left-w-edge,edge,innerWidth-w-edge);
      top = clamp(rect.top,edge,Math.max(edge,innerHeight-h-edge));
      maxHeight = h > innerHeight-2*edge ? `${Math.max(64,innerHeight-2*edge)}px` : '';
    }
  } else if (!modal && rect.top < top+h && rect.bottom > top && rect.left < left+w && rect.right > left) {
    top = Math.max(edge,rect.top-h-edge);
  }
  return { left:Math.round(left), top:Math.round(top), maxHeight };
}

// Priority follows the task, not the current scroll position.
export function findCue(host,cues) {
  for (const [selector,message] of cues) {
    for (const current of host.querySelectorAll(selector)) {
      if (current.checkVisibility({checkVisibilityCSS:true}) && current.getClientRects().length) {
        return {current,message};
      }
    }
  }
}

// Keep the bubble above its active dialog without trapping clicks or keyboard focus.
export function createCoach() {
  let step, target, frame = 0, entrance, revealed, docked;
  const observer = new MutationObserver(schedule);
  const composer = document.querySelector('#chat .compose');
  const composerResize = new ResizeObserver(schedule);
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
    const cue = findCue(host,step.cues());
    if (!cue) { suspend(); return; }
    const {current,message} = cue;
    if ($('coach-message').textContent !== message) {
      $('coach-message').textContent = message;
      $('coach-message').scrollTop = 0;
      revealed = undefined;
    }
    if (current !== target) {
      clearTarget();
      revealed = undefined;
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
    // In list view the chat isn't a modal. Leave both halves of the editor free.
    const editor = !modal && composer?.closest('.chat-dock') && composer.getBoundingClientRect();
    const w = box.offsetWidth;
    if (modal) {
      docked = modal;
      modal.dataset.coachDock = innerWidth >= 840 ? 'side' : 'bottom';
      modal.style.setProperty('--coach-reserve',`${box.offsetHeight+edge}px`);
    }
    // Dock before revealing the target: reserving space changes a short dialog's viewport.
    if (current !== revealed) {
      revealed = current;
      current.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    const panel = modal?.getBoundingClientRect();
    const rect = (target.closest('.address-book-actions') || target).getBoundingClientRect();
    let placed = placeCoach({ innerWidth, innerHeight, modal, panel, rect, editor,
      coachWidth:w, coachHeight:box.offsetHeight, targetId:target.id });
    if (box.style.maxHeight !== placed.maxHeight) {
      box.style.maxHeight = placed.maxHeight;
      placed = placeCoach({ innerWidth, innerHeight, modal, panel, rect, editor,
        coachWidth:box.offsetWidth, coachHeight:box.offsetHeight, targetId:target.id });
    }
    if (modal) modal.style.setProperty('--coach-reserve',`${box.offsetHeight+edge}px`);
    box.style.left = `${placed.left}px`;
    box.style.top = `${placed.top}px`;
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
        if (composer) composerResize.observe(composer);
        observer.observe(document.body,{subtree:true,attributes:true,
          attributeFilter:['hidden','open','data-chat-open','data-ready','data-saved','aria-busy','aria-pressed']});
        window.addEventListener('resize',resize);
        document.addEventListener('scroll',schedule,true);
        document.addEventListener('focusin',schedule);
        document.addEventListener('keydown',key,true);
      }
      step = next;
      $('coach-title').textContent = step.title;
      $('coach-count').textContent = step.count || '';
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
      composerResize.disconnect();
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
