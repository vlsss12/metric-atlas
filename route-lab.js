/* Metric Atlas · read-only route comparison and depth scenarios. */
(() => {
  'use strict';
  const M=window.AtlasRouteModel;
  const {address, lower, parseInput, sizes, units}=M;
  const $=suffix=>document.getElementById('rl'+suffix);
  const chains={ethereum:[1,'Ethereum','https://etherscan.io/address/'],BSC:[56,'BNB Chain','https://bscscan.com/address/'],Robinhood:[4663,'Robinhood Chain','https://robinhoodchain.blockscout.com/address/']};
  const colors=['#ffcf69','#81dad0','#bea4ff','#efa080','#8ab5fa','#dcb8a2'];
  const limit=100;
  const active=()=>document.getElementById('route-lab').classList.contains('active-view')&&!document.hidden;
  const short=a=>`${a.slice(0,6)}…${a.slice(-4)}`;
  const tick=stamp=>new Date(stamp).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const percent=(part,total)=>{
    if(!total)return '—';
    const hundredths=(part*10000n+total/2n)/total;
    if(part>0n && !hundredths)return '<0.01%';
    if(part<total && hundredths===10000n)return '>99.99%';
    return units(hundredths,2)+'%';
  };
  const width=(part,total)=>total?Number(part*1000000n/total)/10000:0;
  const impact=n=>n==null?'—':units(n,4)+'%';
  const rawText=(value,token)=>units(value,token.decimals);
  function fmtAmount(value,token,maxPlaces=6){
    const exact=rawText(value,token);
    const [base,frac='']=exact.split('.');
    const sep=base.replace(/\B(?=(\d{3})+(?!\d))/g,',');
    const keep=base==='0'?Math.max(maxPlaces,frac.search(/[1-9]/)+4):maxPlaces;
    const part=frac.slice(0,keep).replace(/0+$/,'');
    return (frac.length>keep?'≈':'')+sep+(part?'.'+part:'');
  }
  const display=(value,token)=>`<span title="${esc(rawText(value,token))} ${esc(token.symbol)}">${esc(fmtAmount(value,token))} ${esc(token.symbol)}</span>`;
  function select(el,entries,selected){
    const content=entries.map(([key,label])=>`<option value="${esc(key)}">${esc(label)}</option>`).join('');
    if(el._markup!==content){el.innerHTML=content;el._markup=content}
    if(entries.some(([key])=>String(key)===selected))el.value=selected;
  }
  const namedPool=p=>`${p.admin? p.admin+' · ':''}${short(p.address)}`;
  const isDecimal=n=>Number.isInteger(n)&&n>=0&&n<=77;
  const modes={smart:'Smart routing',single:'Best single',direct:'Direct pool'};
  let markets=[],market=null,reverse=false,metadata=null,current=null,pending=null,stale=false;
  let selectedMode='smart',edited=false,lastRun=0,blockedUntil=0;
  function catalogue({pools,excludedKeys}) {
    const skip=new Set(excludedKeys);
    const byPair=new Map();
    for(const p of pools) {
      const network=chains[p.chain];
      if(!Array.isArray(network)||!address(p.poolAddress)||!address(p.token0)||!address(p.token1))continue;
      const [id,label,explorer]=network;
      const addr=lower(p.poolAddress);
      if(skip.has(id+':'+addr)||p.classificationSummary?.tierQualification==='black'||Number(p.pauseLevel)>0||p.priceProviderStatus==='pool_paused')continue;
      const tokens=[0,1].map(i=>({address:lower(p['token'+i]),symbol:String(p['token'+i+'Symbol']||short(p['token'+i])).slice(0,36),decimals:p['token'+i+'Decimals']}));
      if(tokens.some(t=>!isDecimal(t.decimals))||tokens[0].address===tokens[1].address)continue;
      const pairKey=[id,...tokens.map(t=>t.address).sort()].join(':');
      if(!byPair.has(pairKey)){
        // Prefer a stable input for the initial size examples, without assuming a fiat peg.
        const stable=t=>['USDC','USDT','USDG','USDS','DAI'].includes(t.symbol);
        const ordered=stable(tokens[1])&&!stable(tokens[0])?[tokens[1],tokens[0]]:tokens;
        byPair.set(pairKey,{id:String(id),label,explorer,key:pairKey,tokens:ordered,pools:[],tvl:0});
      }
      const pair=byPair.get(pairKey);
      if(tokens.some(t=>!pair.tokens.some(a=>a.address===t.address&&a.decimals===t.decimals))){pair.conflict=true;continue}
      const tvl=p.tvlFiat!=null && Number.isFinite(+p.tvlFiat)&&+p.tvlFiat>=0 ? +p.tvlFiat : null;
      pair.tvl+=tvl??0;
      pair.pools.push({address:addr,token0:tokens[0].address,admin:String(p.adminUsername||'').slice(0,30),tvl});
    }
    const result=[...byPair.values()].filter(p=>!p.conflict);
    for(const pair of result)pair.pools.sort((a,b)=>(b.tvl??-1)-(a.tvl??-1)||a.address.localeCompare(b.address));
    return result.sort((a,b)=>b.tvl-a.tvl||a.key.localeCompare(b.key));
  }
  function endpoints(){
    const [a,b]=market.tokens;
    return reverse?[b,a]:[a,b];
  }
  function status(text,warn=false){
    $('Status').textContent=text;
    $('Status').classList.toggle('rl-warn',warn);
  }
  function stop(){
    pending?.abort();
    pending=null;
    $('Run').disabled=false;
    $('Run').textContent='Run analysis';
    $('Workspace').setAttribute('aria-busy','false');
  }
  function clear(){
    stop();
    current=null;
    $('Stamp').textContent='';
    $('Workspace').hidden=true;
  }
  function pairOptions(id,choice){
    const pairs=markets.filter(p=>p.id===id);
    const labels=pairs.map(pair=>pair.tokens.map(t=>t.symbol).join(' / '));
    const seen=new Set(),duplicate=new Set();
    for(const label of labels){if(seen.has(label))duplicate.add(label);seen.add(label)}
    select($('Pair'),pairs.map((p,i)=>{
      const tokens=p.key===choice&&reverse?[...p.tokens].reverse():p.tokens;
      return [p.key,tokens.map(t=>t.symbol).join(' → ')+(duplicate.has(labels[i])?' · '+tokens.map(t=>short(t.address)).join(' / '):'')];
    }),choice);
  }
  function configure(pair,reset){
    market=pair;
    if(reset)reverse=false;
    pairOptions(pair.id,pair.key);
    const [input,out]=endpoints();
    $('Unit').textContent=input.symbol;
    $('Amount').setAttribute('aria-label','Amount in '+input.symbol);
    $('Addresses').textContent=`${pair.label} · ${input.symbol} ${input.address} → ${out.symbol} ${out.address}`;
    const options=pair.pools.map((p,i)=>[p.address,namedPool(p)+(i===0&&p.tvl!==null?' · Top TVL':'')]);
    select($('Pool'),options,reset?options[0][0]:$('Pool').value);
    select($('Omit'),options,reset?options[0][0]:$('Omit').value);
    if(reset){
      $('Amount').removeAttribute('aria-invalid');
      $('Amount').value=['USDC','USDT','USDG','USDS','DAI'].includes(input.symbol)?'10000':'1';
      selectedMode='smart';
      edited=false;
    }
  }
  function initMarkets(detail){
    metadata=detail;
    stale=false;
    markets=catalogue(detail);
    $('Retry').hidden=true;
    if(!markets.length){
      clear();market=null;$('Controls').disabled=true;
      status('No eligible markets were returned. Refresh the market list.',true);
      $('Retry').hidden=false;return;
    }
    const first=markets.find(p=>p.key==='1:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2')||markets[0];
    const previous=market;
    const pair=markets.find(p=>p.key===previous?.key)||first;
    const reset=previous?.key!==pair.key;
    select($('Chain'),Object.values(chains).filter(([id])=>markets.some(m=>m.id===String(id))).map(([id,label])=>[id,label]),pair.id);
    $('Controls').disabled=false;
    if(!reset && pair.tokens[0].address!==previous.tokens[0].address)reverse=!reverse;
    configure(pair,reset);
    if(reset && previous){
      clear();edited=true;status('Previous pair unavailable. Check the new selection and run analysis.',true);return;
    }
    if(edited){
      if($('Amount').getAttribute('aria-invalid')!=='true')status('Run analysis to quote the new amount.');
    }
    else if(active())run();
  }


  // Each run owns its requests. Ignore old results when a pair, amount or view changes.
  async function post(ctx,endpoint,body) {
    if(Date.now()<blockedUntil)throw new Error('Rate limited · retry later');
    const abort=new AbortController();
    const cancel=()=>abort.abort();
    ctx.signal.addEventListener('abort',cancel,{once:true});
    const timer=setTimeout(cancel,endpoint==='route'?9000:22000);
    try{
      const response=await fetch(`https://api.metric.xyz/public/v1/evm/${ctx.pair.id}/${endpoint}`,{
        method:'POST',cache:'no-store',signal:abort.signal,headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body)
      });
      if(response.status===429){
        const retry=response.headers.get('Retry-After');
        const ms=retry && /^\d+$/.test(retry)?Number(retry)*1000:Date.parse(retry)-Date.now();
        blockedUntil=Math.max(blockedUntil,Date.now()+Math.max(1000,ms||60000));
        throw new Error('Rate limited · retry later');
      }
      const result=await response.json().catch(()=>null);
      if(!response.ok){
        const reason={insufficient_liquidity:'Insufficient liquidity',no_route:'No eligible route',token_disabled:'Token disabled'}[result?.code];
        throw new Error(response.status===422&&typeof reason==='string'?reason:`Service error · HTTP ${response.status}`);
      }
      if(!result)throw new Error('Invalid service response');
      return result;
    }catch(e){
      if(e.name==='AbortError')throw new Error('Request timed out');
      if(e instanceof TypeError)throw new Error('Connection unavailable');
      throw e;
    }finally{
      ctx.signal.removeEventListener('abort',cancel);
      clearTimeout(timer);
    }
  }
  async function quote(ctx,size,mode) {
    const request={tokenIn:ctx.input.address,tokenOut:ctx.out.address,tradeType:'exact_in',amountIn:String(size),maxRoutes:mode==='smart'?4:1};
    if(mode==='direct')request.poolAddress=ctx.pool;
    try{
      const plan=M.validatePlan(await post(ctx,'route',request),request);
      const excluded=new Set(ctx.detail.excludedKeys);
      if(plan.routes.some(r=>r.legs.some(l=>excluded.has(ctx.pair.id+':'+l.pool))))throw new Error('Listing changed · refresh markets');
      return plan;
    }catch(e){return {error:e.message}}
  }
  async function depth(ctx){
    const entries=new Map(), books=[], unavailable=[];
    for(let i=0;i<ctx.pair.pools.length&&!ctx.signal.aborted;i+=limit){
      const batch=ctx.pair.pools.slice(i,i+limit);
      try{
        const data=await post(ctx,'bid_ask/batch',{pools:batch.map(p=>p.address),depth:true});
        if(!Array.isArray(data.results)) throw new Error('Invalid depth response');
        for(const row of data.results)entries.set(lower(row?.poolAddress),row);
      }catch(e){for(const pool of batch)entries.set(pool.address,{failure:e.message})}
    }
    for(const pool of ctx.pair.pools){
      const entry=entries.get(pool.address);
      try{
        if(entry?.failure)throw new Error(entry.failure);
        books.push(M.book(pool,entry,ctx.input.address));
      }catch(error){unavailable.push({pool,reason:error.message})}
    }
    return {books,unavailable};
  }
  async function run(){
    if(!market||!active()||stale)return;
    const [input,out]=endpoints();
    let amount;
    try{amount=parseInput($('Amount').value,input.decimals)}
    catch(e){clear();edited=true;status(e.message,true);$('Amount').setAttribute('aria-invalid','true');return}
    $('Amount').removeAttribute('aria-invalid');
    if(blockedUntil>Date.now()){
      clear();status('Rate limit reached. Retry after '+tick(blockedUntil)+'.',true);return;
    }
    stop();
    edited=false;
    pending=new AbortController();
    const ctx={pair:market,detail:metadata,amount,input,out,pool:$('Pool').value,signal:pending.signal,plans:{},samples:new Map(),sizes:sizes(amount),depth:null};
    // Keep a completed sample visible until its replacement is coherent.
    const background=current?.complete && current.pair.key===ctx.pair.key &&
      current.input.address===input.address && current.input.decimals===input.decimals &&
      current.out.decimals===out.decimals && current.amount===amount && current.pool===ctx.pool &&
      current.pair.pools.some(p=>p.address===$('Omit').value);
    lastRun=Date.now();
    $('Run').textContent='Checking…';$('Run').disabled=true;
    $('Workspace').hidden=false;$('Workspace').setAttribute('aria-busy','true');
    if(background)status('Updating quotes · Previous sample shown');
    else{
      current=ctx;
      $('Stamp').textContent='';
      status(`Checking ${input.symbol} → ${out.symbol} on ${market.label}…`);
      renderAll(ctx);
    }
    const jobs=[['smart',amount],['single',amount],['direct',amount],...ctx.sizes.filter(s=>s!==amount).map(s=>['sample',s])];
    async function worker(){
      while(jobs.length&&!ctx.signal.aborted){
        const [mode,n]=jobs.shift();
        const plan=await quote(ctx,n,mode==='sample'?'smart':mode);
        if(ctx.signal.aborted)return;
        if(mode!=='sample')ctx.plans[mode]=plan;
        if(mode==='sample'||mode==='smart')ctx.samples.set(n,plan);
        if(!background){
          if(mode!=='sample')renderPlans(ctx);
          renderSizes(ctx);
        }
      }
    }
    const scan=depth(ctx).then(result=>{ctx.depth=result});
    const deadline=setTimeout(()=>{
      if(!ctx.signal.aborted&&!ctx.complete){
        clear();
        status('Analysis timed out. Run again or wait for the next refresh.',true);
      }
    },45000);
    try{
      await Promise.all([worker(),worker(),scan]);
      if(ctx.signal.aborted)return;
      ctx.complete=true;
      current=ctx;
      renderAll(ctx);
      const failures=[...ctx.samples.values(),ctx.plans.single,ctx.plans.direct].filter(p=>p.error).length;
      const missing=ctx.depth.unavailable.length;
      if(Object.values(ctx.plans).every(p=>p.error))status('No route quote for this amount. See each result below.',true);
      else if(failures||missing)status([failures?`${failures} quote${failures===1?'':'s'} unavailable`:'',missing?`${missing} pool${missing===1?'':'s'} without usable depth`:''].filter(Boolean).join(' · '),true);
      else status('Quotes checked · Read only');
      $('Stamp').textContent=`${tick(lastRun)} – ${tick(Date.now())} local · 60s refresh`;
    }catch{
      if(!ctx.signal.aborted){clear();status('Analysis interrupted. Run it again to collect a fresh sample.',true)}
    }finally{clearTimeout(deadline);if(!ctx.signal.aborted)stop()}
  }


  function icon(token) {
    const name=token.symbol.toUpperCase();
    const glyph=name==='WETH'||name==='ETH'?'<path d="M16 2 7 16l9 5 9-5zM7 18l9 12 9-12-9 5z" fill="currentColor"/><path d="M16 2v19l9-5zm0 21v7l9-12z" fill="#584884"/>':
      name==='USDC'||name==='USDT'?'<path d="M11 5a12 12 0 0 0 0 22M21 5a12 12 0 0 1 0 22M20 11c-1-3-9-3-9 1 0 5 10 2 10 7 0 5-9 5-10 1m5-13v2m0 14v2" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2"/>':
      `<text x="16" y="21" text-anchor="middle" fill="currentColor" font-size="14" font-weight="700">${esc(name.slice(0,2))}</text>`;
    return `<span class="rl-icon ${['ETH','WETH'].includes(name)?'rl-eth':name==='USDC'?'rl-usdc':name==='USDT'?'rl-usdt':''}" aria-hidden="true"><svg viewBox="0 0 32 32">${glyph}</svg></span>`;
  }
  function endpoint(token,volume){
    return `<div class="rl-token">${icon(token)}<strong>${esc(token.symbol)}</strong><span title="${rawText(volume,token)}">${esc(fmtAmount(volume,token))}</span></div>`;
  }
  function strands(routes,mirror) {
    return `<svg class="rl-wires ${mirror?'rl-return':''}" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">${routes.map((r,i)=>{
      const y=(i+0.5)*100/routes.length;
      const d=`M0 50 C43 50 55 ${y} 100 ${y}`;
      return `<g stroke="${colors[i]}"><path d="${d}" stroke-width="8" opacity=".07"/><path d="${d}" stroke-width="1.6" opacity=".56"/><path d="${d}" class="rl-motion" stroke-width="2.5"/></g>`;
    }).join('')}</svg>`;
  }
  const link=(pair,addr)=>`<a href="${pair.explorer+addr}" target="_blank" rel="noopener noreferrer" title="${addr}">${short(addr)} ↗</a>`;
  function renderMap(ctx) {
    const plan=ctx.plans[selectedMode];
    $('MapMode').textContent=modes[selectedMode];
    if(!plan||plan.error){
      $('Flow').innerHTML=`<div class="rl-empty ${!plan?'rl-loading':''}">${esc(plan?.error||'Tracing available paths…')}</div>`;
      $('FlowNote').textContent=plan?'Select another quote or test a different amount.':'';
      return;
    }
    const paths=plan.routes.map((r,i)=>{
      const mid=r.legs[0].to;
      const middle=ctx.detail.pools.find(p=>chains[p.chain]?.[0]===+ctx.pair.id && (lower(p.token0)===mid||lower(p.token1)===mid));
      const symbol=middle?.[lower(middle.token0)===mid?'token0Symbol':'token1Symbol']||short(mid);
      const label=r.legs.length===1?'Direct':`Via ${symbol}`;
      return `<div class="rl-path" style="--tone:${colors[i]}">
        <div><b>${esc(percent(r.input,plan.input))}</b><strong>${esc(label)}</strong></div>
        <div class="rl-contracts">${r.legs.map(l=>link(ctx.pair,l.pool)).join('<span>→</span>')}</div>
        ${plan.routes.length>1?`<small>${display(r.input,ctx.input)} <span>→</span> ${display(r.output,ctx.out)}</small>`:''}
      </div>`;
    }).join('');
    $('Flow').innerHTML=`<div class="rl-network">${endpoint(ctx.input,plan.input)}${strands(plan.routes,false)}
      <div class="rl-paths">${paths}</div>${strands(plan.routes,true)}${endpoint(ctx.out,plan.output)}</div>`;
    const rate=plan.output*10n**BigInt(ctx.input.decimals+40)/plan.input;
    const poolCount=new Set(plan.routes.flatMap(p=>p.legs.map(l=>l.pool))).size;
    $('FlowNote').innerHTML=`<span>${plan.routes.length} path${plan.routes.length===1?'':'s'} · ${poolCount} pool${poolCount===1?'':'s'}</span><span>1 ${esc(ctx.input.symbol)} ≈ ${esc(fmtAmount(rate,{decimals:ctx.out.decimals+40},8)).replace('≈','')} ${esc(ctx.out.symbol)}</span>`;
  }
  function renderPlans(ctx) {
    const focus=$('Quotes').querySelector(':focus')?.dataset.mode;
    $('Quotes').innerHTML=Object.entries(modes).map(([mode,name])=>{
      const q=ctx.plans[mode];
      return `<button class="rl-option" data-mode="${mode}" type="button" aria-pressed="${mode===selectedMode}"><span><b>${name}</b>
        <small>${q?.routes?`${q.routes.length} path${q.routes.length===1?'':'s'} · ${impact(q.peak)} peak`:'View map'}</small></span>
        <strong class="${q?.error?'rl-warn':''}">${q?.routes?display(q.output,ctx.out):esc(q?.error||'Checking…')}</strong></button>`;
    }).join('');
    if(focus)$('Quotes').querySelector(`[data-mode="${focus}"]`)?.focus({preventScroll:true});
    const a=ctx.plans.smart,b=ctx.plans.single;
    let diff='Select any quote to trace its path.';
    if(a?.routes&&b?.routes){
      const d=a.output-b.output;
      diff=d===0n?'Smart and single returned the same output.':`Smart returned ${display(d>0n?d:-d,ctx.out)} ${d>0n?'more':'less'} than single. Sample times may differ.`;
    }
    $('Diff').innerHTML=diff;
    renderMap(ctx);
  }
  function renderSizes(ctx){
    const focus=$('Sizes').querySelector(':focus')?.dataset.size;
    const max=[...ctx.samples.values()].reduce((n,p)=>p.peak>n?p.peak:n,0n);
    $('Sizes').innerHTML=`<div class="rl-size rl-columns"><span>${esc(ctx.input.symbol)} in</span><span>Peak impact</span><span>${esc(ctx.out.symbol)} out</span></div>`+
    ctx.sizes.map(n=>{
      const plan=ctx.samples.get(n);
      const scale=width(plan?.peak??0n,max);
      return `<button type="button" data-size="${n}" aria-pressed="${n===ctx.amount}" class="rl-size">
        <b title="${rawText(n,ctx.input)}">${esc(fmtAmount(n,ctx.input))}</b>
        ${plan?.routes?`<span class="rl-meter">${impact(plan.peak)}<i><i style="width:${scale}%"></i></i></span>
        <span title="${rawText(plan.output,ctx.out)}">${esc(fmtAmount(plan.output,ctx.out))}</span>`:
        `<span class="rl-unfilled ${plan?'rl-warn':''}">${esc(plan?.error||'Checking…')}</span>`}
      </button>`;
    }).join('');
    if(focus)$('Sizes').querySelector(`[data-size="${focus}"]`)?.focus({preventScroll:true});
  }


  function renderModel(ctx){
    const el=$('Model');
    const opened=Boolean(el.querySelector('details[open]'));
    if(!ctx.depth){el.innerHTML='<div class="rl-empty rl-loading">Sampling direct liquidity…</div>';return}
    const {books,unavailable}=ctx.depth;
    const omitted=$('Omit').value;
    const marketPools=ctx.pair.pools;
    const poolMap=new Map(marketPools.map(p=>[p.address,p]));
    const target=books.find(b=>b.address===omitted);
    const before=M.fill(books,ctx.amount);
    const after=M.fill(books,ctx.amount,omitted);
    const quote=ctx.plans.smart;
    const exposure=quote?.routes?.reduce((s,r)=>s+(r.legs.some(l=>l.pool===omitted)?r.input:0n),0n);
    const missing=unavailable.length;
    let result='';
    if(!target)result='Depth is unavailable for the chosen pool. Its removal cannot be estimated.';
    else if(!before.full)result='The sampled pools cannot cover this amount even before removal.';
    else if(!after.full)result=`After removal, sampled depth covers ${esc(percent(after.filled,ctx.amount))} of the input.`;
    else {
      const delta=after.output-before.output;
      result=delta===0n?'Estimated output holds steady at this size.':`Estimated output ${delta<0n?'falls':'rises'} by ${display(delta<0n?-delta:delta,ctx.out)} (${esc(percent(delta<0n?-delta:delta,before.output))}).`;
    }
    function estimate(fill){
      if(!books.length)return '—';
      if(!fill.full)return 'Insufficient depth';
      return display(fill.output,ctx.out);
    }
    const ranked=books.slice().sort((a,b)=>a.capacity===b.capacity?0:a.capacity>b.capacity?-1:1);
    const dependency=target&&before.capacity?percent(target.capacity,before.capacity):'—';
    const share=exposure==null?'—':percent(exposure,ctx.amount);
    const left=target&&before.capacity?width(target.capacity,before.capacity):0;
    el.innerHTML=`<div class="rl-segment-label"><span>Pool share of sampled depth</span><b>${esc(dependency)}</b></div>
      <div class="rl-track ${!target||!before.capacity?'rl-no-data':''}"><div style="width:${left}%"></div></div>
      <div class="rl-segment-label rl-mini"><span>Smart input via this pool</span><b>${esc(share)}</b></div>
      <div class="rl-result"><div><small>With all sampled pools</small><strong>${estimate(before)}</strong></div><div><small>Without this pool</small><strong>${target?estimate(after):'—'}</strong></div></div>
      <p class="rl-note">${result}</p>
      ${target?`<p class="rl-note">Remaining input capacity · ${display(after.capacity,ctx.input)}</p>`:''}
      <details class="rl-breakdown"><summary class="${missing?'rl-warn':''}">${books.length} of ${marketPools.length} direct pools sampled${missing?' · Partial coverage':''}</summary>
        <p class="rl-note">Ranked by available ${esc(ctx.input.symbol)} input depth. Select a pool to remove it from the model.</p>
        ${ranked.map(b=>`<button type="button" data-omit="${b.address}" aria-pressed="${omitted===b.address}"><span>${esc(namedPool(poolMap.get(b.address)))}</span><b>${esc(percent(b.capacity,before.capacity))}</b></button>`).join('')}
        ${unavailable.map(item=>`<div><span>${esc(namedPool(item.pool))}</span><span>${esc(item.reason)}</span></div>`).join('')}
      </details>`;
    el.querySelector('details').open=opened;
  }
  function renderAll(ctx){
    renderPlans(ctx);renderSizes(ctx);renderModel(ctx);
  }

  $('Form').addEventListener('submit',e=>{e.preventDefault();run()});
  $('Amount').addEventListener('input',()=>{
    edited=true;clear();$('Amount').removeAttribute('aria-invalid');
    status('Run analysis to quote the new amount.');
  });
  $('Chain').addEventListener('change',()=>{
    configure(markets.find(p=>p.id===$('Chain').value),true);run();
  });
  $('Pair').addEventListener('change',()=>{
    configure(markets.find(p=>p.key===$('Pair').value),true);run();
  });
  $('Flip').addEventListener('click',()=>{
    const last=current?.plans.smart;
    reverse=!reverse;
    configure(market,false);
    $('Amount').value=last?.output?units(last.output,endpoints()[0].decimals):'1';
    run();
  });
  $('Pool').addEventListener('change',()=>{selectedMode='direct';run()});
  $('Omit').addEventListener('change',()=>{if(current)renderModel(current)});
  $('Model').addEventListener('click',e=>{
    const button=e.target.closest('[data-omit]');
    if(!button||!current)return;
    $('Omit').value=button.dataset.omit;
    renderModel(current);
    $('Model').querySelector('details').open=true;
    $('Model').querySelector('button[aria-pressed=true]')?.focus({preventScroll:true});
  });
  $('Quotes').addEventListener('click',e=>{
    const btn=e.target.closest('[data-mode]');
    if(!btn||!current)return;
    selectedMode=btn.dataset.mode;renderPlans(current);
  });
  $('Sizes').addEventListener('click',e=>{
    const btn=e.target.closest('[data-size]');
    if(!btn||!current)return;
    $('Amount').value=units(BigInt(btn.dataset.size),current.input.decimals);
    run();
  });
  $('Retry').addEventListener('click',()=>window.dispatchEvent(new Event('metric:refresh-requested')));
  window.addEventListener('metric:pools-updated',e=>initMarkets(e.detail));
  window.addEventListener('metric:pools-error',()=>{
    stale=true;clear();$('Controls').disabled=true;$('Retry').hidden=false;
    status('Market data unavailable. Quotes are paused until a complete refresh.',true);
  });
  function visibility(){
    if(!active()){
      if(pending)clear();
      return;
    }
    if(stale||!metadata||edited||!market)return;
    if(Date.now()-Date.parse(metadata.updatedAt)>60000){
      clear();status('Updating the market list…');
      window.dispatchEvent(new Event('metric:refresh-requested'));
    }else if(!current || current.detail!==metadata || Date.now()-lastRun>60000)run();
  }
  document.addEventListener('visibilitychange',visibility);
  window.addEventListener('metric:view',visibility);
})();
