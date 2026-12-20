/* Achmage Workbench — navigation, component reactions and interactive product examples. */
(() => {
  'use strict';
  const d = document, root = d.documentElement;
  const $ = (q, el = d) => el.querySelector(q), all = (q, el = d) => [...el.querySelectorAll(q)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const motion = () => !reduce.matches;
  const text = (ko, en) => root.lang === 'en' ? en : ko;
  const pad = n => String(n).padStart(2, '0');
  const clamp = n => Math.max(0, Math.min(1,n));
  const store = (key, value) => { try { localStorage.setItem('achmage-'+key, value); } catch {} };
  const lang = $('.locale'), theme = $('.theme'), header = $('.nav');
  const menu = $('#menu'), hamburger = $('.hamburger');
  const anchors = all('[data-anchor]');
  const appModes = $('.modes');
  const paletteSet = [{"id":"aurora-blend","name":"Aurora Blend","family":"gradient","light":["#F9F6FD","#252B43","#4A52A1","#FFE5EA","#E7D6FF","#99BEFF"],"dark":["#17192D","#F1EEFF","#BBC5FF","#6D396A","#3C356D","#234C86"]},{"id":"mint-breeze","name":"Mint Breeze","family":"gradient","light":["#F5FFF9","#163B32","#16644C","#E8FFF1","#B8F2D6","#3ED3A4"],"dark":["#142923","#E6FAEF","#8CE8BF","#205544","#176052","#0E8F6E"]},{"id":"ocean-depths","name":"Ocean Depths","family":"gradient","light":["#F2FBFA","#062A4A","#12666B","#D7F9EE","#ACE7E3","#36D9C6"],"dark":["#101D2C","#E4F6F5","#7DE2D4","#09475F","#062A4A","#0D7F7B"]},{"id":"coral-velvet","name":"Coral Velvet","family":"gradient","light":["#FFF8F4","#432924","#943C30","#FFF3E6","#FFC6A8","#FF7B6B"],"dark":["#321F24","#FFF0E7","#FFBBA7","#703A3E","#54303D","#A24639"]},{"id":"serene-mist","name":"Serene Mist","family":"gradient","light":["#F7F9FC","#27364D","#4C5085","#D8F8E7","#D8C5FF","#B9D8FF"],"dark":["#1C2436","#EBF4FC","#C3CFFF","#2B5353","#413960","#355784"]},{"id":"earthy-olive","name":"Earthy Olive","family":"gradient","light":["#F7F5EA","#30391F","#45552F","#E8D9C1","#C7D1A8","#9BAF88"],"dark":["#252A1E","#F2EEDC","#CBD9A5","#5E422E","#3E4A22","#596648"]},{"id":"sunset-drift","name":"Sunset Drift","family":"gradient","light":["#FEF5F1","#49263E","#873A60","#FFD8B4","#E9B7C5","#E99879"],"dark":["#302035","#FDEDF5","#F2C0D7","#8C4639","#4B2145","#7B4867"]},{"id":"ivory-taupe","name":"Ivory Taupe","family":"gradient","light":["#FAF6EC","#3A3732","#65554D","#FAF6EC","#E6D8C8","#A89A8C"],"dark":["#282624","#F3EBDF","#E2C8AE","#63564B","#3A3732","#5C5249"]},{"id":"arctic-bloom","name":"Arctic Bloom","family":"gradient","light":["#F3FCFF","#1D2D56","#2C47A1","#E6FBFF","#CFBBFF","#7EE6FF"],"dark":["#15243D","#E8F8FF","#9DDFFF","#15617D","#362C73","#2861C1"]},{"id":"terracotta-dusk","name":"Terracotta Dusk","family":"gradient","light":["#FFF5EF","#42283F","#84403D","#FFE6D9","#F8BBB0","#FF8A6B"],"dark":["#2F2032","#FFEFE7","#FFBA9F","#844538","#5B2E56","#A65349"]},{"id":"forest-glow","name":"Forest Glow","family":"gradient","light":["#F9F9F3","#243128","#315E44","#F0DCBA","#EFF2D9","#B2C5B1"],"dark":["#13251C","#EDF5DF","#CFDFA4","#71582C","#0B2D1B","#4E7A4A"]},{"id":"halftone-sun","name":"Halftone Sun","family":"print","light":["#FFF9EC","#412B21","#8B3C18","#FFE9C4","#FFF4E0","#FFD23F"],"dark":["#322018","#FFF1D7","#F9CB74","#91461D","#57291A","#A56030"]},{"id":"ember-halftone","name":"Ember Halftone","family":"print","light":["#FFF5E8","#432720","#963B20","#FFE1B8","#FFD2A2","#FF9B3D"],"dark":["#271913","#FFECDD","#FFB375","#803619","#321710","#974722"]},{"id":"halftone-tide","name":"Halftone Tide","family":"print","light":["#FAF6EE","#1A2440","#813546","#FFE0A4","#F3ECE0","#EAA39A"],"dark":["#1A2440","#F3ECE0","#F7D490","#77443C","#292C47","#444F71"]},{"id":"riso-halftone","name":"Riso Halftone","family":"print","light":["#FBF8F3","#2D2C3C","#3C489A","#FFDC82","#FFBCCD","#C4CEFF"],"dark":["#22243D","#F4F0EB","#B8C7FF","#743B62","#51466A","#3A50AA"]},{"id":"halftone-cyan","name":"Halftone Cyan","family":"print","light":["#F7FBFF","#203557","#0B3D91","#FFCCE5","#EEF6FF","#7CCCE9"],"dark":["#152642","#E9F7FE","#8FE4F8","#743759","#0B3D72","#167EA6"]},{"id":"night-halftone","name":"Night Halftone","family":"print","light":["#F1F9FE","#202D54","#253AB2","#D9FBFF","#C0CEFF","#47C6FF"],"dark":["#141B30","#E5F7FF","#8DD9FF","#234574","#17234F","#334DD8"]},{"id":"sage-halftone","name":"Sage Halftone","family":"print","light":["#F5F6ED","#2F4A3A","#3F5F49","#E3E7D6","#EEF0E6","#A8C79A"],"dark":["#202C24","#EEF2E3","#B8D5A8","#505B41","#2F4A3A","#5C8A6B"]},{"id":"halftone-forest","name":"Halftone Forest","family":"print","light":["#F7F9EF","#16341F","#2D5F3A","#EDF4BC","#DFE9D0","#B8E04B"],"dark":["#192B20","#EEF3DB","#DBEB91","#5B6D27","#16341F","#2F7A44"]},{"id":"halftone-mono","name":"Halftone Mono","family":"print","light":["#F7F5F1","#252525","#484848","#FCFAF6","#ECE9E3","#ADADAD"],"dark":["#242424","#F6F5F2","#D4D4D4","#585754","#333231","#525252"]},{"id":"dot-screen","name":"Dot Screen","family":"print","light":["#F7F3EA","#2B2B2B","#4A453D","#F7F3EA","#E8E2D4","#B9AE9D"],"dark":["#252321","#F3EFE6","#D5CABE","#544C43","#2B2B2B","#484139"]}];
  const brand = 'Achmage Workbench 0.6.5';
  const meta = $('meta[name=description]'), initialDescription = meta.content;
  const scenes = all('main .scene'), steps = all('.steps li');
  const reel = $('.film-run'), stage = $('.film-stage');
  const frames = all('.frame'), captions = all('#shot-caption p'), cuts = all('[data-cut]');
  let frame = -1, frameStart = 0, span = 0, running = false, currentScene = -1;
  let raf = 0, resizeFrame = 0, sceneOffsets = [], maxScroll = 0;
  const pinned = matchMedia('(min-height: 610px) and (min-width: 340px)');
  function fitTitle() {
    const word = $('.word');
    if (root.dataset.theme !== 'dark' || !word.offsetWidth) return;
    const width = $('.marque').clientWidth;
    word.style.setProperty('--stretch', (width / word.offsetWidth).toFixed(5));
  }
  function chooseFrame(i) {
    if (i === frame) return;
    const forward = frame < i;
    frame = i;
    stage.dataset.cut = i;
    stage.classList.toggle('reverse', !forward);
    frames.forEach((f,n) => {
      f.classList.toggle('current', n === i);
      f.setAttribute('aria-hidden', String(n !== i));
      captions[n].hidden = n !== i;
      cuts[n].setAttribute('aria-pressed',String(n===i));
    });
    $('.frame-count').textContent = pad(i+1)+' / '+pad(frames.length);
    $('.original').href = frames[i].dataset.large;
    $('.film-ruler i').style.transform = 'translateX('+(100*i)+'%)';
  }
  function chooseTake(i) {
    all('.take').forEach((el,n) => {el.hidden = i!==n;});
    $('.engine-demo').dataset.engine = i;
  }
  function cue(i) {
    i = (i+frames.length)%frames.length;
    if (running) scrollTo({top: frameStart+span*(i+.46)/frames.length, behavior:'instant'});
    chooseFrame(i);
  }
  cuts.forEach((btn,i)=>btn.addEventListener('click',()=>cue(i)));
  $('.prev').addEventListener('click',()=>cue(frame-1));
  $('.next').addEventListener('click',()=>cue(frame+1));
  function layout() {
    resizeFrame = 0;
    fitTitle();
    const hh = header.offsetHeight;
    root.style.setProperty('--bar', hh+'px');
    const space = innerHeight - hh;
    const fits = pinned.matches && motion() && stage.offsetHeight <= space + 2;
    reel.classList.toggle('pinned',fits);
    running = fits;
    frameStart = reel.getBoundingClientRect().top + scrollY - hh - Math.max(0,(space-stage.offsetHeight)/2);
    span = Math.max(0,reel.offsetHeight-stage.offsetHeight);
    stage.style.setProperty('--stick', (hh+Math.max(0,(space-stage.offsetHeight)/2))+'px');
    sceneOffsets = scenes.map(s => s.getBoundingClientRect().top+scrollY);
    maxScroll = Math.max(1, root.scrollHeight-innerHeight);
    paint();
  }
  function paint() {
    raf = 0;
    const y = scrollY;
    const fraction = clamp(y/maxScroll);
    $('.progress i').style.transform = 'scaleX('+fraction.toFixed(5)+')';
    const active = sceneOffsets.filter(v=>v<=y+innerHeight*.36).length-1;
    if (active !== currentScene) {
      currentScene=active;
      all('[data-sc]').forEach(a=>{
        if(a.dataset.sc===scenes[active]?.id) a.setAttribute('aria-current','location');
        else a.removeAttribute('aria-current');
      });
      steps.forEach((s,n)=>s.classList.toggle('on',n===Math.max(0,active)));
    }
    if (running && span) chooseFrame(Math.min(frames.length-1,Math.floor(clamp((y-frameStart)/span)*frames.length)));
    if (motion() && y <= innerHeight*1.4) $('.kv--hero').style.setProperty('--travel',clamp(y/(innerHeight*.65)).toFixed(3));
    if (motion() && currentScene===3) {
      const p = clamp((y+innerHeight*.68-sceneOffsets[3])/Math.max(innerHeight*.56,1));
      $('.dispatch').style.setProperty('--relay',p.toFixed(3));
    }
  }
  const reflow = () => {if(!resizeFrame) resizeFrame = requestAnimationFrame(layout);};
  const onScroll = () => {if(!raf) raf = requestAnimationFrame(paint);};
  addEventListener('scroll',onScroll,{passive:true});
  addEventListener('resize',reflow,{passive:true});
  addEventListener('pageshow',reflow);
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(reflow);
    [header,stage,...anchors].forEach(el=>ro.observe(el));
  }
  // Remember the scene, the selected film frame, and the closest reading position.
  function remember() {
    const y=innerHeight*.4, cutoff=header.offsetHeight;
    const el=anchors.filter(a=>a.getBoundingClientRect().top<=y).at(-1)||anchors[0];
    const r=el.getBoundingClientRect(), cr=stage.getBoundingClientRect();
    const film=cr.top <= cutoff+Math.max(0,(innerHeight-cutoff-cr.height)/2)+4 && cr.bottom>innerHeight*.45;
    const marker=all('.copy,.engine-demo,.palette-control,.color-stage,details,.platforms,.dispatch,.stage-head,.film-foot',el)
      .find(m=>{const b=m.getBoundingClientRect();return b.top<y && b.bottom>y && b.height>0;});
    return {el,offset:(y-r.top)/r.height,top:scrollY<=5,bottom:scrollY>=maxScroll-3,film,
      shot:frame,shotPosition:running && span ? clamp((scrollY-frameStart)/span) : (frame+.45)/frames.length,
      marker,markerY:marker?.getBoundingClientRect().top,cutoff};
  }
  function restore(prev) {
    layout();
    const r=prev.el.getBoundingClientRect();
    let target=scrollY+r.top+prev.offset*r.height-innerHeight*.4;
    if(prev.top) target=0;
    else if(prev.bottom) target=maxScroll;
    else if(prev.film) {
      target=running ? frameStart+span*prev.shotPosition
        : scrollY+stage.getBoundingClientRect().top-header.offsetHeight;
      chooseFrame(prev.shot);
    } else if(prev.marker && prev.marker.offsetHeight) {
      target=scrollY+prev.marker.getBoundingClientRect().top-prev.markerY;
    }
    scrollTo({top:Math.max(0,target),behavior:'instant'});
    paint();
  }
  function localize() {
    const en = root.lang==='en';
    d.title=brand+' — '+text('일하는 창은 하나면 됩니다','One window for your work');
    meta.content=en?'Use Claude Code, Codex and Gemini alongside documents and the web. Download Workbench 0.6.5 for Windows, macOS and Linux, with Mac installation and Telegram connection fixes.':initialDescription;
    lang.textContent=en?'한국어':'EN';
    lang.lang=en?'ko':'en';
    lang.setAttribute('aria-label',en?'한국어로 전환':'Switch to English');
    all('[data-label-en]').forEach(el=>{
      el.dataset.labelKo ||= el.getAttribute('aria-label');
      el.setAttribute('aria-label',en?el.dataset.labelEn:el.dataset.labelKo);
    });
    all('[data-alt-en]').forEach(el=>{
      el.dataset.altKo ||= el.alt;
      el.alt=en?el.dataset.altEn:el.dataset.altKo;
    });
    const dark=root.dataset.theme==='dark';
    theme.setAttribute('aria-label',dark?text('라이트 모드로 전환','Switch to light mode'):text('다크 모드로 전환','Switch to dark mode'));
    $('.hero').setAttribute('aria-labelledby',dark?'title':'white-title');
    $('.copy-status').textContent='';
  }
  function adjustUrl(key,value) {
    try {
      const u = new URL(location.href);
      if (key==='lang' || u.searchParams.has(key)) {
        u.searchParams.set(key,value);
        history.replaceState(history.state,'',u);
      }
    } catch {}
  }
  let switching=false;
  function change(key, value) {
    if (switching) return;
    const prev=remember(), isTheme=key==='theme';
    let done=false;
    function commit() {
      if(done)return;
      done=true;
      if(isTheme) root.dataset.theme=value;
      else root.lang=value;
      store(key,value);adjustUrl(key,value);
      localize();restore(prev);
    }
    if(!motion()) return commit();
    switching=true;
    all('.arrive').forEach(el=>el.classList.remove('arrive'));
    root.dataset.switch=isTheme?value:'lang';
    const finish=()=>{switching=false;delete root.dataset.switch;reflow();};
    if(d.startViewTransition) {
      const t=d.startViewTransition(commit);
      t.finished.catch(commit).finally(finish);
    } else if(isTheme) {
      root.classList.add('covering');
      setTimeout(commit,264);
      setTimeout(()=>{root.classList.remove('covering');finish();},610);
    } else {commit();finish();}
  }
  lang.addEventListener('click',()=>change('lang',root.lang==='ko'?'en':'ko'));
  theme.addEventListener('click',()=>change('theme',root.dataset.theme==='light'?'dark':'light'));
  hamburger.addEventListener('click',()=>{menu.showModal();hamburger.setAttribute('aria-expanded','true');});
  $('.dismiss').onclick=()=>menu.close();
  menu.addEventListener('close',()=>{hamburger.setAttribute('aria-expanded','false');});
  menu.addEventListener('click',e=>{if(e.target.closest('a'))menu.close();});
  // Adapted from the HIG Kit's segmented control. Native button clicks, a roving radio group.
  function group(el,initial,action,grid=false) {
    const items=all('[role=radio]',el);
    let cur=initial;
    const select=(n,focus=false)=>{
      cur=n;
      items.forEach((b,k)=>{b.setAttribute('aria-checked',String(k===n));b.tabIndex=k===n?0:-1;});
      el.style.setProperty('--_i',n);
      if(focus)items[n].focus({preventScroll:true});
      action(n);
    };
    items.forEach((b,i)=>b.addEventListener('click',()=>select(i)));
    el.addEventListener('keydown',e=>{
      const n=items.length, cols=grid?getComputedStyle(el).gridTemplateColumns.split(' ').length:1;
      const map={ArrowRight:1,ArrowDown:cols,ArrowLeft:-1,ArrowUp:-cols};
      if(!(e.key in map)&&e.key!=='Home'&&e.key!=='End')return;
      e.preventDefault();select(e.key==='Home'?0:e.key==='End'?n-1:(cur+n+map[e.key])%n,true);
    });
    select(initial);
    return select;
  }
  group($('.engines'),0,chooseTake);
  const platform = navigator.userAgentData?.platform||navigator.platform||'';
  const initialOS=/Mac|iPhone|iPad/.test(platform)?1:/Linux|X11/.test(platform)&&!/Android/.test(navigator.userAgent)?2:0;
  group($('.systems'),initialOS,i=>{
    all('.os').forEach((p,k)=>p.hidden=k!==i);
    $('.copy-status').textContent='';
    reflow();
  });
  let mode = root.dataset.theme==='light' ? 0 : 1;
  const selected=[0,2], sample=$('.sample'), chips=all('.swatches button');
  const colors = p => mode ? p.dark : p.light;
  const pickColor=group($('.swatches'),selected[mode],i=>{
    selected[mode]=i;
    const p=paletteSet[i];
    $('#palette-name').textContent=p.name;
    sample.dataset.family=p.family;
    const c=colors(p);
    ['paper','ink','key','glow','tint','edge'].forEach((n,j)=>sample.style.setProperty('--'+n,c[j]));
    if(motion() && sample.animate) sample.animate([{clipPath:'inset(0 0 0 0)',opacity:.73},{opacity:1}],{duration:230,easing:'ease-out'});
  },true);
  group(appModes,mode,i=>{
    mode=i;pickColor(selected[i]);
    chips.forEach((el,j)=>{const c=colors(paletteSet[j]);el.style.setProperty('--c1',c[2]);el.style.setProperty('--c2',c[5]);el.style.setProperty('--c3',c[3]);});
  });
  const classic=$('.classic'), old=all('.classic-options button');
  old.forEach(btn=>btn.onclick=()=>{
    old.forEach(other=>other.setAttribute('aria-pressed',String(other===btn)));
    const img=$('img',classic);img.src=btn.dataset.src;img.alt=btn.innerText;
  });
  let approved=false;
  $('.approve').onclick=()=>{
    approved=!approved;
    $('.dispatch').classList.toggle('passed',approved);
    ['.approve > span','.relay-result p'].forEach(q=>all(q).forEach((el,i)=>el.hidden=i!==Number(approved)));
  };
  $('.cmd button').onclick=async()=>{
    const code=$('.cmd code');
    let ok=false;
    try {await navigator.clipboard.writeText(code.textContent);ok=true;} catch {
      const sel=getSelection(), range=d.createRange();range.selectNodeContents(code);sel.removeAllRanges();sel.addRange(range);
      try {ok=d.execCommand('copy');} catch {}
      if(ok) sel.removeAllRanges();
    }
    $('.copy-status').textContent=ok?text('명령을 복사했습니다.','Command copied.'):text('선택된 명령을 복사하세요.','Copy the selected command.');
  };
  // Local coordinates, linked feedback and touch release follow Slides Ultra 5.3.1.
  let last=null, move=0, point, pressed=false, touchEnd=0;
  function clear() {
    cancelAnimationFrame(move);move=0;clearTimeout(touchEnd);
    if(last)delete last.dataset.point;
    last=null;pressed=false;
  }
  function showPoint() {
    move=0;
    if(!motion()||!point)return;
    const el=point.target.closest('[data-react],.btn,.engines button,.film-buttons button,.steps li,summary,.theme,.nav-links a,.swatches button');
    if(!el){clear();return;}
    if(el!==last){if(last)delete last.dataset.point;last=el;}
    const b=el.getBoundingClientRect();
    const x=clamp((point.clientX-b.left)/b.width),y=clamp((point.clientY-b.top)/b.height);
    el.style.setProperty('--mx',(x*100).toFixed(1)+'%');
    el.style.setProperty('--my',(y*100).toFixed(1)+'%');
    el.style.setProperty('--dx',((x-.5)*2).toFixed(2));
    el.style.setProperty('--dy',((y-.5)*2).toFixed(2));
    el.dataset.point=pressed?'press':'over';
  }
  d.addEventListener('pointermove',ev=>{
    if(!motion()||ev.pointerType==='touch'||ev.buttons)return;
    point=ev;if(!move)move=requestAnimationFrame(showPoint);
  },{passive:true});
  d.addEventListener('pointerdown',ev=>{clear();pressed=true;point=ev;showPoint();},{passive:true});
  d.addEventListener('pointerup',ev=>{pressed=false;if(last)last.dataset.point='over';if(ev.pointerType==='touch')touchEnd=setTimeout(clear,540);},{passive:true});
  d.addEventListener('pointercancel',clear);
  d.addEventListener('pointerout',ev=>{
    if(last && ev.pointerType!=='touch' && !last.contains(ev.relatedTarget)) clear();
  },{passive:true});
  d.documentElement.addEventListener('pointerleave',clear);
  addEventListener('blur',clear);
  if('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries=>{
      for(const e of entries) {
        if(e.isIntersecting && !e.target.classList.contains('entered')) {
          e.target.classList.add('entered');
          if(!switching && motion()){
            const el=e.target;
            el.classList.add('arrive');
            setTimeout(()=>el.classList.remove('arrive'),850);
          }
        }
        else if(e.target.getBoundingClientRect().top>=innerHeight) e.target.classList.remove('entered');
      }
    },{threshold:0,rootMargin:'0px 0px -5%'});
    all('.scene .copy,.wipe,.slate,.engine-demo,.color-stage,.dispatch,.updates,.platforms').forEach(el=>observer.observe(el));
    root.classList.add('observe');
  }
  reduce.addEventListener('change',()=>{clear();layout();});
  function openLegacySection() {
    if (location.hash==='#memory' || location.hash==='#bookmarks') {
      const item=$(location.hash);
      item.open=true;
      item.scrollIntoView({block:'center'});
    }
  }
  addEventListener('hashchange',openLegacySection);
  localize();chooseFrame(0);layout();openLegacySection();
  d.fonts.ready.then(reflow);
})();