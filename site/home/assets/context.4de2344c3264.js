(() => {
  const section=document.getElementById('sr-context');
  const stage=section.querySelector('.sr-stage');
  const inner=section.querySelector('.sr-inside');
  const buttons=[...section.querySelectorAll('.sr-tabs button')];
  const layers=section.querySelectorAll('[data-row]');
  const quiet=matchMedia('(prefers-reduced-motion: reduce)');
  const topbar=()=>parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar'))||0;
  let side=0, raf=0;
  function select(next){
    if (section.dataset.active===String(next)) return;
    section.dataset.active=next;
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===next)));
    layers.forEach(row=>row.setAttribute('aria-hidden',String(+row.dataset.row!==next)));
  }
  buttons.forEach((button,i)=>button.addEventListener('click',()=>select(i)));
  function update(){
    raf=0;
    if(section.classList.contains('sr-static'))return;
    const span=section.clientHeight-stage.clientHeight;
    const pct=(topbar()-section.getBoundingClientRect().top)/Math.max(1,span);
    // A click remains active until scrolling crosses the midpoint.
    const cur=pct>.53?1:pct<.47?0:side;
    if(cur!==side){side=cur;select(cur)}
  }
  function schedule(){if(!raf)raf=requestAnimationFrame(update)}
  function measure(){
    section.classList.toggle('sr-static',quiet.matches||inner.offsetHeight>window.innerHeight-topbar());
    schedule();
  }
  window.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('resize',measure);
  quiet.addEventListener('change',measure);
  new ResizeObserver(measure).observe(inner);
  window.addEventListener('load',async()=>{
    await document.fonts.ready;
    measure();

  },{once:true});
})();
