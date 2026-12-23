(() => {
  const version='2.0.0';
  if(globalThis.__fullPageCapture?.version===version) return;
  globalThis.__fullPageCapture?.restore();
  let session=null, selectionCleanup=null;
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  // Background tabs may suspend animation frames. Let the worker detect a tab
  // switch and restore the page even when the compositor has stopped painting.
  const painted=()=>Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),wait(750)]);
  const viewport=()=>({width:innerWidth,height:innerHeight,viewWidth:innerWidth,viewHeight:innerHeight,dpr:devicePixelRatio});
  const pageRoot=(doc=document)=>doc.scrollingElement || doc.documentElement;
  const captureCSS='* {scroll-behavior:auto!important;scroll-snap-type:none!important;overflow-anchor:none!important;caret-color:transparent!important;scrollbar-width:none!important} ::-webkit-scrollbar {display:none!important}';
  const hiddenCSS='{transition:none!important;animation:none!important;opacity:0!important;filter:opacity(0)!important}';
  function clearHidden(current) {
    if(!current.hasHidden) return;
    for(const root of current.sheets.keys()) {
      for(const el of root.querySelectorAll('['+current.hiddenAttr+']')) el.removeAttribute(current.hiddenAttr);
    }
    current.hasHidden=false;
  }

  function restore({interrupted=false}={}) {
    selectionCleanup?.();
    if(!session) return;
    const old=session; session=null;
    clearTimeout(old.timer);
    removeEventListener('pagehide',old.interrupt);
    old.controller.abort();
    old.observer.disconnect();
    removeTail(old);
    clearHidden(old);
    old.styles.forEach((properties,el)=>properties.forEach(({value,priority},name)=>{
      if(value) el.style.setProperty(name,value,priority);else el.style.removeProperty(name);
    }));
    // Read the attribute to flush Chromium's lazy CSSOM serialization before
    // removal. Otherwise an initially absent attribute can reappear as style="".
    for(const el of old.noInlineStyle) if(el.getAttribute('style')==='') el.removeAttribute('style');
    for(const [root,sheet] of old.sheets) {
      const index=root.adoptedStyleSheets.indexOf(sheet);
      if(index!==-1) root.adoptedStyleSheets.splice(index,1);
    }
    for(const doc of old.documents) {
      doc.removeEventListener('keydown',old.key,true);
      doc.removeEventListener('wheel',old.block,true);
      doc.removeEventListener('touchmove',old.block,true);
    }
    if(old.restorePosition || interrupted) {
      for(const [el,pos] of old.origins) if(el.isConnected) el.scrollTo({...pos,behavior:'instant'});
    } else if(old.resume && old.target.isConnected) {
      old.target.scrollTo({...old.resume,behavior:'instant'});
    }
  }
  function watchdog() { clearTimeout(session.timer); session.timer=setTimeout(session.interrupt,15000); }
  function prepareRoot(root) {
    if(session.sheets.has(root)) return;
    const doc=root.ownerDocument || root;
    const sheet=new doc.defaultView.CSSStyleSheet();
    sheet.replaceSync(captureCSS+' ['+session.hiddenAttr+'] '+hiddenCSS);
    root.adoptedStyleSheets=[...root.adoptedStyleSheets,sheet];
    session.sheets.set(root,sheet);
    session.observer.observe(root,{attributeFilter:['class','style','src','srcset','aria-busy','hidden','open'],
      childList:true,subtree:true,characterData:true});
    session.pending.set(root,true);
    if(session.documents.has(doc)) return;
    session.documents.add(doc);
    doc.addEventListener('keydown',session.key,true);
    doc.addEventListener('wheel',session.block,{capture:true,passive:false});
    doc.addEventListener('touchmove',session.block,{capture:true,passive:false});
  }
  function remember(el) {
    if(!session.origins.has(el)) session.origins.set(el,{left:el.scrollLeft,top:el.scrollTop});
  }
  function temporaryStyle(el,name,value) {
    let properties=session.styles.get(el);
    if(!properties) {
      if(!el.hasAttribute('style')) session.noInlineStyle.add(el);
      session.styles.set(el,properties=new Map());
    }
    if(!properties.has(name)) properties.set(name,{value:el.style.getPropertyValue(name),priority:el.style.getPropertyPriority(name)});
    if(el.style.getPropertyValue(name)!==value || el.style.getPropertyPriority(name)!=='important') el.style.setProperty(name,value,'important');
  }
  function parent(el) {
    return el.parentElement || el.getRootNode().host || el.ownerDocument.defaultView?.frameElement;
  }
  function hideDuringCapture(el) {
    // Cloning a marked node is safe: its original inline styles remain intact,
    // and the marker on every live copy expires with the capture stylesheet.
    session.hasHidden=true;
    if(!el.hasAttribute(session.hiddenAttr)) el.setAttribute(session.hiddenAttr,'');
  }
  // A changing chat or lazy list should not require a full style scan on each
  // animation frame. Scan new subtrees and re-check individual changed elements.
  function trackChanges(current,records) {
    for(const record of records) {
      const {target,type}=record;
      if(type!=='attributes' && current.target?.contains(target)) current.lastContentChange=performance.now();
      if(type==='childList') {
        current.loading=null;
        if(current.hideFixed) for(const node of record.addedNodes) if(node.nodeType===1) current.pending.set(node,true);
      } else if(type==='attributes') {
        if(record.attributeName==='aria-busy') current.loading=null;
        if(current.hideFixed && !current.pending.has(target)) current.pending.set(target,false);
        if(current.generation>1 && !current.first && current.changed.size<64 && target!==current.target &&
          current.target.contains(target) && ['style','src','srcset'].includes(record.attributeName)) current.changed.add(target);
      }
    }
  }
  const isChatDocument=doc=>['chatgpt.com','chat.openai.com'].includes(doc.location.hostname);
  const chatControls=[
    '#thread-bottom-container:not(:has([data-message-author-role]))',
    '#thread-bottom:not(:has([data-message-author-role]))',
    'form[data-type="unified-composer"]','form:has(#prompt-textarea)',
    '#prompt-textarea','[data-testid="scroll-to-bottom"]'
  ].join(',');
  function prepareComposers() {
    const target=session.target;
    session.hideComposers=session.hideFixed && target.scrollHeight>geometry(target).height+1;
    if(!session.hideComposers) return;
    // Keep these selectors active between the final paint check and the screenshot.
    // The chat can replace its entire composer while a response is streaming.
    for(const [root,sheet] of session.sheets) {
      const doc=root.ownerDocument || root;
      if(isChatDocument(doc) && !session.composerSheets.has(sheet)) {
        sheet.insertRule(chatControls+' '+hiddenCSS,sheet.cssRules.length);
        session.composerSheets.add(sheet);
      }
    }
  }
  function hideOverlappingComposers(root) {
    const target=session.target,doc=target.ownerDocument;
    if(!session.hideComposers || (root.ownerDocument || root)!==doc) return;
    const pane=target===pageRoot(doc)?{left:0,top:0,right:doc.defaultView.innerWidth,bottom:doc.defaultView.innerHeight,height:doc.defaultView.innerHeight}:target.getBoundingClientRect();
    const lowerHalf=pane.top+pane.height/2;
    for(const field of root.querySelectorAll('textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"]')) {
      const rect=field.getBoundingClientRect();
      if(!rect.width || !rect.height || rect.bottom<=lowerHalf || rect.top>=pane.bottom || rect.right<=pane.left || rect.left>=pane.right) continue;
      const knownComposer=isChatDocument(doc) && (field.id==='prompt-textarea' || !!field.closest('form[data-type="unified-composer"]'));
      let node=field,wrapper=null,pinned=null;
      // Stop where this branch meets the scrolling surface. A fixed app shell
      // above that point says nothing about whether a form scrolls with a message.
      while(node && !session.ancestors.has(node)) {
        const box=node.getBoundingClientRect();
        if(box.height && box.top>=lowerHalf && box.bottom<=pane.bottom+1) {
          if(knownComposer && node.querySelector('[data-message-author-role]')) break;
          wrapper=node;
          const position=getComputedStyle(node).position;
          if(position==='sticky' || position==='fixed') pinned=node;
        }
        node=parent(node);
      }
      // A sibling over the pane stays on screen even if its CSS position is
      // static or relative. Hiding its compact wrapper includes buttons and fades.
      const overlay=node===target && !knownComposer?pinned:wrapper;
      if(overlay) hideDuringCapture(overlay);
    }
  }
  function suppressRepeatedHeaders() {
    if(!session.hideFixed) return;
    trackChanges(session,session.observer.takeRecords());
    const inspect=el=>{
      if(!el.isConnected || !el.style || session.ancestors.has(el) || el.hasAttribute(session.hiddenAttr)) return;
      const position=getComputedStyle(el).position;
      if(position==='sticky' || position==='-webkit-sticky') {
        temporaryStyle(el,'position','relative');
        for(const inset of ['top','right','bottom','left']) temporaryStyle(el,inset,'auto');
      } else if(position==='fixed') {
        if(session.first) session.pinned.add(el);
        else hideDuringCapture(el);
      }
    };
    if(!session.first) {
      session.pinned.forEach(inspect);
      session.pinned.clear();
    }
    if(!session.pending.size) return;
    for(const root of session.sheets.keys()) hideOverlappingComposers(root);
    for(const [node,deep] of session.pending) {
      inspect(node);
      if(deep && node.isConnected) node.querySelectorAll('*').forEach(inspect);
    }
    session.pending.clear();
    session.observer.takeRecords();
  }
  function elementAt(x,y) {
    let el=document.elementFromPoint(x,y);
    while(el) {
      const shadowHit=el.shadowRoot?.elementFromPoint(x,y);
      if(shadowHit && shadowHit!==el && shadowHit.getRootNode()===el.shadowRoot) {el=shadowHit;continue;}
      const frame=el.localName==='iframe' && el.contentDocument;
      if(!frame) break;
      const rect=el.getBoundingClientRect();
      x-=rect.left+el.clientLeft;y-=rect.top+el.clientTop;
      const hit=frame.elementFromPoint(x,y);
      if(!hit) break;
      el=hit;
    }
    return el;
  }
  function scrollWeight(el) {
    const style=getComputedStyle(el),isRoot=el===pageRoot(el.ownerDocument);
    if(el.scrollHeight-el.clientHeight>2 && (isRoot || el.scrollTop!==0 || /auto|scroll|overlay/.test(style.overflowY))) return 1;
    if(el.scrollWidth-el.clientWidth>2 && (isRoot || el.scrollLeft!==0 || /auto|scroll|overlay/.test(style.overflowX))) return .65;
    return 0;
  }
  function panelAt(x,y) {
    for(let el=elementAt(x,y);el;el=parent(el)) if(scrollWeight(el)) return el;
    return pageRoot();
  }
  // Sample the visible surface. A long sidebar or an invisible overflow node
  // should not win just because its scrollHeight is larger than the main pane.
  function findTarget() {
    const main=pageRoot(), votes=new Map();
    let opaqueFrameHits=0;
    for(const fx of [.12,.32,.5,.68,.88]) for(const fy of [.18,.42,.65,.84]) {
      let el=elementAt(innerWidth*fx,innerHeight*fy);
      if(el?.localName==='iframe') opaqueFrameHits++;
      for(;el;el=parent(el)) {
        if(el===main) break;
        votes.set(el,(votes.get(el)||0)+1);
      }
    }
    let best=main,score=0;
    for(const [el,hits] of votes) {
      if(hits<3 || el.clientWidth<innerWidth*.26 || el.clientHeight<innerHeight*.25) continue;
      const weight=hits*scrollWeight(el);
      if(weight>score) {best=el;score=weight;}
    }
    // Prefer a normal scrolling article over a code sample embedded in it.
    if(main.scrollHeight-innerHeight>innerHeight*.45 && getComputedStyle(main).overflowY!=='hidden') return main;
    if(opaqueFrameHits>=12) {
      session.frameVisibleOnly=true;
      return main;
    }
    return best;
  }
  function geometry(el) {
    if(el===pageRoot()) return {x:0,y:0,width:innerWidth,height:innerHeight};
    const doc=el.ownerDocument,isRoot=el===pageRoot(doc);
    const rect=el.getBoundingClientRect();
    let x=isRoot?0:rect.left+el.clientLeft,y=isRoot?0:rect.top+el.clientTop;
    for(let frame=doc.defaultView.frameElement;frame;frame=frame.ownerDocument.defaultView.frameElement) {
      const box=frame.getBoundingClientRect();x+=box.left+frame.clientLeft;y+=box.top+frame.clientTop;
    }
    return {x,y,width:el.clientWidth,height:el.clientHeight};
  }
  function surfaceColor(x,y) {
    for(let node=document.elementFromPoint(x,y);node;node=parent(node)) {
      const color=getComputedStyle(node).backgroundColor;
      if(color!=='rgba(0, 0, 0, 0)' && color!=='transparent') return color;
    }
    return 'white';
  }
  function metrics() {
    const el=session.target,clip=geometry(el);
    const width=Math.max(clip.width,el.scrollWidth),physicalHeight=Math.max(clip.height,el.scrollHeight);
    const tailRoom=session.tail?.target===el && session.tail.node.isConnected?session.tail.size:0;
    return {...viewport(),clip,width,height:physicalHeight-tailRoom,tailRoom,generation:session.generation,
      x:el.scrollLeft+(session.reverseX?width-clip.width:0),y:el.scrollTop+(session.reverseY?physicalHeight-clip.height:0)};
  }
  function go(x,y) {
    const el=session.target,{width,height,clip,tailRoom}=metrics();
    el.scrollTo({left:x-(session.reverseX?width-clip.width:0),top:y-(session.reverseY?height+tailRoom-clip.height:0),behavior:'instant'});
  }
  function paneBox(target) {
    const doc=target.ownerDocument;
    if(target===pageRoot(doc)) return {top:0,left:0,width:doc.defaultView.innerWidth,height:doc.defaultView.innerHeight};
    const r=target.getBoundingClientRect();
    return {top:r.top+target.clientTop,left:r.left+target.clientLeft,width:target.clientWidth,height:target.clientHeight};
  }
  // Keep a few witnesses near the seam in page memory. A removed row above
  // them changes their document coordinates, but not their place in the PNG.
  function anchorOffset(info) {
    const target=session.target,box=paneBox(target);
    for(const a of session.anchors || []) {
      let el=a.el;
      if(!target.contains(el) || (a.key && el.getAttribute(a.key)!==a.value)) {
        // An application may recreate the same row. Stable item identifiers
        // survive that render. A numerical list index alone can be reassigned.
        if(!a.value || a.key==='data-index') continue;
        const replacements=target.querySelectorAll('['+a.key+'="'+CSS.escape(a.value)+'"]');
        if(replacements.length!==1) continue;
        el=replacements[0];
      }
      const r=el.getBoundingClientRect();
      if(!r.width || !r.height) continue;
      const offset=r.top-box.top+info.y-a.logicalTop;
      if(Math.abs(offset-session.offset)>1) session.offset=offset;
      return true;
    }
    return false;
  }
  function sampleAnchors(info) {
    const target=session.target,box=paneBox(target),anchors=new Map();
    // Sample both sides of the next seam and the last visible rows. A small
    // virtualization window can evict every row in the middle in one scroll.
    for(const fy of [.70,.62,.78,.94,.98,.45]) for(const fx of [.52,.32]) {
      const hits=target.getRootNode().elementsFromPoint(box.left+box.width*fx,box.top+box.height*fy);
      const el=hits.find(n=>n!==target && n!==target.ownerDocument.body && target.contains(n) &&
        !n.closest('['+session.hiddenAttr+']') && !session.ancestors.has(n));
      if(!el || anchors.has(el)) continue;
      let pinned=false;
      for(let n=el;n && n!==target;n=n.parentElement) {
        const pos=getComputedStyle(n).position;
        // Virtual lists often place real rows absolutely inside a spacer.
        if(pos==='fixed' || pos==='sticky' || (pos==='absolute' && !target.contains(n.offsetParent))) {pinned=true;break;}
      }
      if(pinned) continue;
      const owner=el.closest('[data-message-id],[data-key],[data-index]');
      const row=owner && target.contains(owner) && owner!==target?owner:el;
      const key=['data-message-id','data-key','data-index'].find(k=>row.hasAttribute(k));
      anchors.set(row,{el:row,key,value:key && row.getAttribute(key),logicalTop:row.getBoundingClientRect().top-box.top+info.y-session.offset});
    }
    session.anchors=[...anchors.values()];
  }
  function capturePosition() {
    const info=metrics();
    const matched=anchorOffset(info);
    return {...info,offset:session.offset,matched};
  }
  function openingChanges() {
    if(!session) return {cancelled:true};
    const target=session.target,rect=paneBox(target),position=metrics(),changed=[];
    for(const el of session.changed) {
      if(!target.contains(el) || el.hasAttribute(session.hiddenAttr)) continue;
      const box=el.getBoundingClientRect(),top=box.top-rect.top+position.y;
      if(top>=-1 && top<rect.height && box.height>0 && box.height<2*rect.height)
        changed.push({top,bottom:top+box.height});
    }
    return changed;
  }
  async function beforeCapture({x,y}) {
    if(!session) return {cancelled:true};
    watchdog();
    const current=session;
    function misplaced() {
      if(!current.target.isConnected) return true;
      const pos=capturePosition();
      const goalY=Math.max(0,Math.min(pos.height+pos.tailRoom-pos.clip.height,y+pos.offset));
      return Math.abs(pos.x-x)>1 || Math.abs(pos.y-goalY)>1;
    }
    if(misplaced()) {
      // Some pages reposition their list when a lazy section finishes loading.
      const result=await move({x,y,first:session.first});
      if(result.cancelled || result.unavailable) return result;
    }
    suppressRepeatedHeaders();
    await painted();
    if(session!==current) return {cancelled:true};
    if(!session.target.isConnected) return {unavailable:true};
    if(misplaced()) throw new Error('A página interrompeu a rolagem. Feche painéis sobrepostos e tente novamente.');
    suppressRepeatedHeaders();
    hideBottomLayers();
    const info=capturePosition();
    info.hasOpeningChanges=current.changed.size>0;
    sampleAnchors(info);
    return info;
  }
  async function prepare(settings={}) {
    restore();
    const manual=settings.manualPanel?await select(true):null;
    if(settings.manualPanel && !manual) return {cancelled:true};
    const current=session={styles:new Map(),sheets:new Map(),composerSheets:new WeakSet(),documents:new Set(),origins:new Map(),ancestors:new Set(),generation:0,offset:0,
      hiddenAttr:'data-scrollshot-hidden-'+Math.random().toString(36).slice(2),
      pending:new Map(),pinned:new Set(),changed:new Set(),noInlineStyle:new Set(),controller:new AbortController(),
      first:true,hideFixed:settings.hideFixed!==false,restorePosition:settings.restorePosition!==false,
      feedLimit:settings.feedLimit ?? 8,settleDelay:settings.settleDelay ?? 0};
    current.observer=new MutationObserver(records=>trackChanges(current,records));
    current.block=e=>e.preventDefault();
    current.interrupt=()=>{
      if(current!==session) return;
      restore({interrupted:true});
      // The extension may have been reloaded while this document stayed open.
      try {void chrome.runtime.sendMessage({type:'cancel',id:settings.captureId}).catch(()=>{});} catch {}
    };
    addEventListener('pagehide',current.interrupt,{once:true});
    current.key=e=>{
      if(e.key==='Escape') {e.preventDefault();e.stopImmediatePropagation();current.interrupt();}
      else if(['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '].includes(e.key)) e.preventDefault();
    };
    watchdog();
    const main=pageRoot();
    remember(main);
    temporaryStyle(main,'scroll-snap-type','none');
    if(!manual || manual===main) main.scrollTo({left:0,top:0,behavior:'instant'});
    await painted();
    if(session!==current) return {cancelled:true};
    bindTarget(manual || findTarget());
    go(0,0);
    suppressRepeatedHeaders();
    await Promise.race([current.target.ownerDocument.fonts.ready,wait(1600)]);
    await painted();
    return session===current?describe():{cancelled:true};
  }
  function bindTarget(el) {
    const current=session,previous=current.target;
    if(previous===el) return;
    if(previous && !previous.isConnected) {
      removeTail(current);
      current.origins.set(el,current.origins.get(previous));
      // A cloned pane inherits any temporary inline style from its old node.
      if(el.style.scrollSnapType==='none' && el.style.getPropertyPriority('scroll-snap-type')==='important') {
        current.styles.set(el,new Map(current.styles.get(previous)));
        if(current.noInlineStyle.has(previous)) current.noInlineStyle.add(el);
      }
      current.pending.set(el,true);
      current.changed.clear();
    } else {
      remember(el);
    }
    current.target=el;
    current.generation++;
    current.ancestors.clear();
    current.loading=null;
    for(let node=el;node;node=parent(node)) {
      current.ancestors.add(node);
      prepareRoot(node.getRootNode());
    }
    const style=getComputedStyle(el);
    temporaryStyle(el,'scroll-snap-type','none');
    current.area=geometry(el);
    current.reverseX=style.direction==='rtl';
    current.reverseY=style.display.includes('flex') && style.flexDirection==='column-reverse';
    prepareComposers();
  }
  function describe() {
    if(!session) return {cancelled:true};
    const current=session;
    const info=metrics(),c=info.clip;
    // Returning to an earlier window of a virtual list may create different
    // rows. Preserve the originally photographed pixels in that case.
    const virtualList='[data-virtuoso-scroller],[data-virtuoso-grid],cdk-virtual-scroll-viewport,.ReactVirtualized__Grid,.ReactVirtualized__List';
    const row=current.target.querySelector('[data-index],[aria-rowindex]');
    info.windowed=!!(current.target.matches(virtualList) || current.target.querySelector(virtualList) ||
      (row && (getComputedStyle(row).position==='absolute' || getComputedStyle(row).transform!=='none')));
    info.frameVisibleOnly=!!current.frameVisibleOnly;
    if(c.x < -1 || c.y < -1 || c.x+c.width>innerWidth+1 || c.y+c.height>innerHeight+1)
      throw new Error('O painel de rolagem está parcialmente fora da janela. Amplie a janela e tente novamente.');
    if(current.target!==pageRoot()) {
      info.surround={
        left:surfaceColor(c.x/2,c.y+c.height/2),
        right:surfaceColor((innerWidth+c.x+c.width)/2,c.y+c.height/2),
        top:surfaceColor(c.x+c.width/2,c.y/2),
        bottom:surfaceColor(c.x+c.width/2,(innerHeight+c.y+c.height)/2)
      };
    }
    return info;
  }
  // Inspect layers at the actual photo position. A sibling or an absolutely
  // positioned child anchored outside the scroller stays over the conversation.
  function hideBottomLayers() {
    const target=session.target;
    if(!session.hideFixed || target.scrollHeight<=target.clientHeight+1) return;
    const box=paneBox(target);
    for(const fx of [.23,.5,.77]) for(const fy of [.74,.84,.92,.97]) {
      const x=box.left+box.width*fx,y=box.top+box.height*fy;
      const hit=target.getRootNode().elementFromPoint(x,y);
      let overlay=null,detached=false,el=hit;
      for(;el && !session.ancestors.has(el);el=parent(el)) {
        const rect=el.getBoundingClientRect();
        if(rect.height<=0 || rect.top<box.top+box.height*.55 || rect.bottom>box.top+box.height+1) continue;
        overlay=el;
        const position=getComputedStyle(el).position;
        if(position==='fixed' || (position==='absolute' && !target.contains(el.offsetParent))) detached=true;
      }
      if(overlay && (detached || (el && el!==target))) {
        session.hasBottomLayer=true;
        hideDuringCapture(overlay);
      }
    }
  }
  function visibleLoading(current) {
    const target=current.target,box=paneBox(target);
    if(target.matches('[aria-busy="true"]')) return true;
    current.loading??=target.querySelectorAll('[aria-busy="true"],img');
    for(const el of current.loading) {
      if(el.localName==='img' && el.complete) continue;
      const r=el.getBoundingClientRect();
      if(r.width && r.height && r.top<box.top+box.height && r.bottom>box.top && r.left<box.left+box.width && r.right>box.left) return true;
    }
    return false;
  }
  // Cancel a wait immediately on Esc or when the worker asks us to restore.
  function delay(current,ms) {
    const signal=current.controller.signal;
    if(signal.aborted) return Promise.resolve();
    return new Promise(resolve=>{
      const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();};
      const timer=setTimeout(done,ms);
      signal.addEventListener('abort',done,{once:true});
    });
  }
  async function recoverTarget(current) {
    const deadline=performance.now()+1800;
    do {
      const replacement=findTarget();
      if(replacement!==pageRoot()) {
        const clip=geometry(replacement);
        if(Math.abs(clip.x-current.area.x)<=1 && Math.abs(clip.width-current.area.width)<=1) {
          bindTarget(replacement);
          return true;
        }
      }
      await delay(current,90);
    } while(current===session && performance.now()<deadline);
    return false;
  }
  function removeTail(current) {
    if(!current.tail) return;
    const {node}=current.tail;
    node.remove();
    // A virtualized app may have cloned the pane with our spacer inside.
    for(const root of current.sheets.keys()) {
      for(const candidate of root.querySelectorAll('['+current.hiddenAttr+'-tail]'))
        if(candidate.isEqualNode(node)) candidate.remove();
    }
    current.tail=null;
  }
  function extendTail({size}) {
    if(!session) return {cancelled:true};
    const target=session.target,doc=target.ownerDocument,before=metrics();
    if(!size || before.height<=before.clip.height || (!session.hasBottomLayer && !isChatDocument(doc))) return before;
    const host=target===pageRoot(doc)?doc.body:target;
    if(!host) return before;
    // Move the last real lines into the clean middle of the viewport. Keep this
    // extra scroll range out of all reported image dimensions and exports.
    const node=doc.createElement('div');
    node.setAttribute('aria-hidden','true');
    node.setAttribute(session.hiddenAttr+'-tail','');
    node.style.cssText='all:initial!important;display:block!important;position:static!important;contain:strict!important;visibility:hidden!important;width:0!important;height:'+size+'px!important;flex:none!important;pointer-events:none!important';
    const last=host.lastElementChild,oldTop=last?.getBoundingClientRect().top;
    if(session.reverseY) host.prepend(node);else host.append(node);
    const after=metrics(),extra=after.height-before.height;
    if(Math.abs(extra-size)>1 || after.width!==before.width || after.clip.height!==before.clip.height ||
      (last && Math.abs(last.getBoundingClientRect().top-oldTop)>1)) {
      node.remove();
    } else session.tail={target,node,size:extra};
    return metrics();
  }
  async function move({x,y,first,tailSize=0,repair=false}) {
    const current=session;
    if(!current) return {cancelled:true};
    watchdog();
    if(repair && !current.resume) {
      current.resume={left:current.target.scrollLeft,top:current.target.scrollTop};
      current.anchors=[];
    }
    if(first) {
      if(!current.first) {
        clearHidden(current);
        for(const root of current.sheets.keys()) current.pending.set(root,true);
      }
      current.anchors=[];current.offset=0;
    }
    current.first=first;
    if(current.target.isConnected) anchorOffset(metrics());
    const deadline=performance.now()+4500;
    let headLoads=0,headLimited=false;
    while(true) {
      if(!current.target.isConnected && !await recoverTarget(current))
        return current===session?{unavailable:true}:{cancelled:true};
      go(x,y+current.offset);
      if(current.settleDelay) await delay(current,current.settleDelay);
      else await painted();
      if(current!==session) return {cancelled:true};
      while(current.target.isConnected && performance.now()<deadline &&
        (performance.now()-(current.lastContentChange ?? -Infinity)<150 || visibleLoading(current))) {
        await delay(current,80);
        if(current!==session) return {cancelled:true};
      }
      if(!current.target.isConnected) {
        if(performance.now()>=deadline) return {unavailable:true};
        continue;
      }
      // History loaded above the initial viewport can push it down. Realign
      // only if the app has moved it. Never scroll away to trigger a load.
      if(first && !repair && metrics().y>1) {
        if(++headLoads<current.feedLimit && performance.now()<deadline) continue;
        headLimited=true;
        go(0,0);
      }
      break;
    }
    prepareComposers();
    const position=capturePosition();
    // Give real pagination the chance to fire *before* adding scroll room.
    // A spacer on the first tile can prevent a feed from ever reaching its end.
    if(tailSize && !current.tail && !repair && position.y+position.clip.height>=position.height-1)
      extendTail({size:tailSize});
    return {...position,headLimited};
  }
  function select(panel=false) {
    restore();
    return new Promise(resolve=>{
      const host=document.createElement('div');
      host.style.cssText='all:initial;position:fixed;inset:0;z-index:2147483647;';
      const shadow=host.attachShadow({mode:'closed'});
      shadow.innerHTML='<style>:host{color-scheme:light} .overlay{position:fixed;inset:0;cursor:crosshair;background:#11182755;touch-action:none} .box{position:absolute;border:2px solid #a99bff;background:#ffffff12;box-sizing:border-box} .hint{position:absolute;top:20px;left:50%;transform:translateX(-50%);background:#24213d;color:white;padding:12px 20px;border-radius:12px;font:14px system-ui;pointer-events:none}</style><div class="overlay"><div class="box" hidden></div><div class="hint">Arraste para selecionar • Esc para cancelar</div></div>';
      document.documentElement.append(host);
      const overlay=shadow.querySelector('.overlay'),box=shadow.querySelector('.box');
      let start,rect;
      const cleanup=()=>{
        clearTimeout(timer);
        host.remove();
        removeEventListener('keydown',key,true);
        removeEventListener('pagehide',cleanup);
        selectionCleanup=null;
        resolve(null);
      };
      const timer=setTimeout(cleanup,120000);
      const key=e=>{if(e.key==='Escape') {e.stopImmediatePropagation();cleanup();}};
      selectionCleanup=cleanup;
      addEventListener('keydown',key,true);
      addEventListener('pagehide',cleanup,{once:true});
      overlay.onpointercancel=cleanup;
      if(panel) {
        shadow.querySelector('.hint').textContent='Clique no painel a capturar • Esc para cancelar';
        overlay.style.cursor='pointer';
        const point=e=>{
          host.style.pointerEvents='none';
          let el;
          try {el=panelAt(e.clientX,e.clientY);}
          finally {host.style.pointerEvents='';}
          const r=geometry(el);
          box.hidden=false;
          Object.assign(box.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'});
          return el;
        };
        overlay.onpointermove=point;
        overlay.onclick=e=>{e.preventDefault();e.stopPropagation();resolve(point(e));cleanup();};
        return;
      }
      overlay.onpointerdown=e=>{e.preventDefault();rect=null;start={x:e.clientX,y:e.clientY};overlay.setPointerCapture(e.pointerId);};
      overlay.onpointermove=e=>{
        if(!start) return;
        const x=Math.max(0,Math.min(innerWidth,e.clientX)),y=Math.max(0,Math.min(innerHeight,e.clientY));
        rect={x:Math.min(start.x,x),y:Math.min(start.y,y),width:Math.abs(start.x-x),height:Math.abs(start.y-y)};
        box.hidden=false;Object.assign(box.style,{left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px'});
      };
      overlay.onpointerup=()=>{if(rect?.width>=2 && rect.height>=2) {resolve(rect);cleanup();} else {start=null;}};
    });
  }
  globalThis.__fullPageCapture={version,prepare,move,beforeCapture,openingChanges,restore,select:()=>select(),viewport};
})();
