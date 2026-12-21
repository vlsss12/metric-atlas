/* Metric Atlas Lifecycle Observatory. Read-only evidence, never an inferred delisting reason. */
import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';

(() => {
  const FACTORY = '0x2a53833cc95548cf52c7b159110e22D3a9018f32';
  const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
  const ABI = parseAbi([
    'function nextPoolIdx() view returns (uint256)',
    'function idxToPool(uint256 idx) view returns (address)',
    'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)',
  ]);
  const CHAIN = [
    {id:1,name:'Ethereum',rpc:['https://ethereum-rpc.publicnode.com','https://eth.llamarpc.com'],explorer:'https://etherscan.io/address/'},
    {id:56,name:'BNB Chain',rpc:['https://bsc-dataseed-public.bnbchain.org','https://bsc-rpc.publicnode.com'],explorer:'https://bscscan.com/address/'},
    {id:4663,name:'Robinhood Chain',rpc:['https://rpc.mainnet.chain.robinhood.com','https://robinhood-rpc.publicnode.com'],explorer:'https://robinhoodchain.blockscout.com/address/'},
  ];
  const CHAIN_BY_ID = new Map(CHAIN.map(chain => [chain.id,chain]));
  const CHAIN_BY_NAME = {ethereum:1,BSC:56,Robinhood:4663};
  const CACHE_PREFIX = 'metric-atlas:lifecycle-registry:v1:';
  const BATCH_SIZE = 100;
  const PAGE_SIZE = 20;
  const CHECK_MS = 60_000;
  const $ = id => document.getElementById(id);
  const safe = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const validAddress = value => typeof value==='string' && /^0x[0-9a-fA-F]{40}$/.test(value || '') && !/^0x0{40}$/i.test(value);
  const key = (chainId,address) => `${chainId}:${address.toLowerCase()}`;
  const short = address => address ? `${address.slice(0,8)}…${address.slice(-6)}` : '—';
  const when = iso => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString([], {dateStyle:'medium',timeStyle:'medium'}) : 'Not checked';
  const asNumber = value => { const n = Number(value); if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid factory index'); return n; };
  const state = {
    chains:new Map(CHAIN.map(chain => [chain.id,{status:'loading',cache:null,checkedAt:null,error:null}])),
    api:null,apiError:false,selected:null,userSelected:false,quote:null,quoteSerial:0,page:1,busy:false,lastFactoryCheck:null,
  };

  function readCache(chain) {
    try {
      const data = JSON.parse(localStorage.getItem(CACHE_PREFIX + chain.id));
      if (data?.version !== 1 || data.chainId !== chain.id || data.factory !== FACTORY.toLowerCase() || !Number.isSafeInteger(data.nextPoolIdx) || data.nextPoolIdx < 1 || !Array.isArray(data.addresses) || data.addresses.length !== data.nextPoolIdx || data.addresses[0] !== null || !data.addresses.slice(1).every(validAddress)) return null;
      return data;
    } catch { return null; }
  }
  function saveCache(chain,data) { try { localStorage.setItem(CACHE_PREFIX + chain.id,JSON.stringify(data)); } catch { /* Storage is optional. */ } }

  async function rpc(chain,method,params) {
    let lastError;
    for (const url of chain.rpc) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(),12_000);
      try {
        const response = await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:controller.signal,cache:'no-store'});
        if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
        const body = await response.json();
        if (body?.error) throw new Error(`RPC ${body.error.code ?? ''}: ${String(body.error.message || 'request failed').slice(0,120)}`);
        if (typeof body?.result !== 'string') throw new Error('Invalid RPC result');
        return body.result;
      } catch (error) { lastError = error; }
      finally { clearTimeout(timer); }
    }
    throw new Error(`${chain.name} RPC unavailable: ${lastError?.message || 'unknown error'}`);
  }
  const callData = (name,args=[]) => encodeFunctionData({abi:ABI,functionName:name,args});
  const decode = (name,result) => decodeFunctionResult({abi:ABI,functionName:name,data:result});

  async function scanChain(chain) {
    const chainHex = await rpc(chain,'eth_chainId',[]);
    if (asNumber(BigInt(chainHex)) !== chain.id) throw new Error(`${chain.name} RPC returned the wrong chain`);
    const next = asNumber(decode('nextPoolIdx',await rpc(chain,'eth_call',[{to:FACTORY,data:callData('nextPoolIdx')},'latest'])));
    if (next < 1 || next > 100_000) throw new Error(`Unexpected ${chain.name} factory count`);
    let cache = readCache(chain);
    if (cache && cache.nextPoolIdx > next) cache = null;
    const addresses = cache ? [...cache.addresses] : [null];
    const start = cache ? cache.nextPoolIdx : 1;
    const ranges = [];
    for (let first=start; first<next; first+=BATCH_SIZE) ranges.push([first,Math.min(first+BATCH_SIZE,next)]);
    // Bounded concurrency protects public RPCs during a first-visit backfill.
    for (let cursor=0; cursor<ranges.length; cursor+=3) {
      const results = await Promise.all(ranges.slice(cursor,cursor+3).map(async ([first,end]) => {
        const calls=[];
        for (let idx=first; idx<end; idx++) calls.push({target:FACTORY,allowFailure:false,callData:callData('idxToPool',[BigInt(idx)])});
        const raw = await rpc(chain,'eth_call',[{to:MULTICALL,data:callData('aggregate3',[calls])},'latest']);
        const decoded = decode('aggregate3',raw);
        if (!Array.isArray(decoded) || decoded.length !== calls.length) throw new Error(`Incomplete ${chain.name} registry batch`);
        const values=decoded.map(item => {
          if (!item.success) throw new Error(`Failed ${chain.name} registry read`);
          const address=decode('idxToPool',item.returnData);
          if (!validAddress(address)) throw new Error(`Invalid ${chain.name} pool address`);
          return address.toLowerCase();
        });
        return {first,values};
      }));
      for (const {first,values} of results) values.forEach((address,offset) => { addresses[first+offset]=address; });
    }
    if (addresses.length !== next || addresses.slice(1).some(address => !validAddress(address)) || new Set(addresses.slice(1)).size !== next-1) throw new Error(`Incomplete ${chain.name} factory registry`);
    const complete = {version:1,chainId:chain.id,factory:FACTORY.toLowerCase(),nextPoolIdx:next,addresses,checkedAt:new Date().toISOString()};
    saveCache(chain,complete);
    return complete;
  }

  async function refreshFactories() {
    if (state.busy) return;
    state.busy=true;
    CHAIN.forEach(chain => { const item=state.chains.get(chain.id); if (item.status==='loading') item.cache=readCache(chain); });
    render();
    const results=await Promise.allSettled(CHAIN.map(scanChain));
    results.forEach((result,index) => {
      const chain=CHAIN[index], previous=state.chains.get(chain.id);
      state.chains.set(chain.id,result.status==='fulfilled'
        ? {status:'ready',cache:result.value,checkedAt:result.value.checkedAt,error:null}
        : {status:'error',cache:previous.cache || readCache(chain),checkedAt:previous.checkedAt,error:String(result.reason?.message||result.reason)});
    });
    state.lastFactoryCheck=new Date().toISOString();
    state.busy=false;
    const priorSelected=state.selected;
    render();
    const selected=rows().find(row=>row.id===state.selected);
    if(!selected||status(selected)!=='listed'){
      if(state.quote){cancelProbe();render();}
    }else if(state.selected!==priorSelected||state.quote?.key!==state.selected)probeQuote();
  }

  function apiCurrent() { return Boolean(state.api && !state.apiError && Date.now()-Date.parse(state.api.checkedAt) < 150_000); }
  function rows() {
    const result=new Map();
    for (const chain of CHAIN) {
      const cache=state.chains.get(chain.id).cache;
      if (!cache) continue;
      for (let idx=1; idx<cache.nextPoolIdx; idx++) {
        const address=cache.addresses[idx];
        result.set(key(chain.id,address),{id:key(chain.id,address),chain,index:idx,address,metadata:null,registryFresh:state.chains.get(chain.id).status==='ready'});
      }
    }
    if (state.api) for (const [id,metadata] of state.api.pools) {
      const [chainId]=id.split(':');
      const chain=CHAIN_BY_ID.get(Number(chainId));
      if (!chain) continue;
      if (result.has(id)) result.get(id).metadata=metadata;
      else result.set(id,{id,chain,index:null,address:metadata.poolAddress,metadata,registryFresh:false});
    }
    return [...result.values()];
  }
  function status(row) {
    if (!apiCurrent()) return 'api-unknown';
    if (state.api.excluded.has(row.id)) return 'excluded';
    if (state.api.pools.has(row.id)) return row.registryFresh && row.index ? 'listed' : 'api-only';
    if (row.index) return row.registryFresh?'factory-only':'cached';
    return 'api-unknown';
  }
  const labels={cached:'Cached factory record',listed:'API listed',excluded:'Excluded response','factory-only':'Not returned by API','api-only':'Factory not verified','api-unknown':'API status unverified'};
  function summary() {
    const complete=CHAIN.every(chain=>state.chains.get(chain.id).status==='ready');
    const all=rows();
    const current=apiCurrent();
    $('lifecycleRegistered').textContent=complete ? all.filter(row=>row.index).length.toLocaleString() : '—';
    $('lifecycleListed').textContent=current ? state.api.pools.size.toLocaleString() : '—';
    $('lifecycleMissing').textContent=complete&&current ? all.filter(row=>status(row)==='factory-only').length.toLocaleString() : '—';
    $('lifecycleExcluded').textContent=current ? state.api.excluded.size.toLocaleString() : '—';
    const ready=CHAIN.filter(chain=>state.chains.get(chain.id).status==='ready');
    const failed=CHAIN.filter(chain=>state.chains.get(chain.id).status==='error');
    const parts=[`${ready.length}/${CHAIN.length} factory registries checked`,current?`API checked ${when(state.api.checkedAt)}`:state.apiError?'Latest API check failed':'Waiting for current API check'];
    if (complete && current) {
      const outsideV1=all.filter(row=>!row.index&&state.api.pools.has(row.id)).length;
      if (outsideV1) parts.push(`${outsideV1} API records not verified in this v1 factory`);
    }
    if (failed.length) parts.push(`RPC issue: ${failed.map(chain=>chain.name).join(', ')}`);
    if (state.busy) parts.push('Refreshing factory registries');
    $('lifecycleStatus').textContent=parts.join(' · ');
    $('lifecycleStatus').dataset.state=failed.length||state.apiError?'warning':complete&&current?'ready':'loading';
  }
  function filteredRows(all) {
    const query=$('lifecycleSearch').value.trim().toLowerCase();
    const chain=$('lifecycleChain').value;
    const filter=$('lifecycleFilter').value;
    const rank={listed:0,'factory-only':1,excluded:2,'api-only':3,'api-unknown':4,cached:5};
    return all.filter(row => (chain==='all'||String(row.chain.id)===chain) && (filter==='all'||(status(row)===filter)) && (!query||[row.address,row.metadata?.pair,row.metadata?.token0Symbol,row.metadata?.token1Symbol,row.metadata?.adminUsername].some(value=>String(value||'').toLowerCase().includes(query))))
      .sort((a,b) => rank[status(a)]-rank[status(b)] || (Number(b.metadata?.createdTimestamp)||0)-(Number(a.metadata?.createdTimestamp)||0) || a.chain.id-b.chain.id || (a.index||0)-(b.index||0));
  }
  function renderList(all) {
    const filtered=filteredRows(all);
    const pages=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));
    const selection=state.userSelected?filtered.findIndex(row=>row.id===state.selected):-1;
    state.page=selection<0?Math.min(state.page,pages):1+Math.floor(selection/PAGE_SIZE);
    $('lifecycleCount').textContent=`${filtered.length.toLocaleString()} of ${all.length.toLocaleString()} observed pools`;
    $('lifecyclePage').textContent=`Page ${state.page} of ${pages}`;
    $('lifecyclePrev').disabled=state.page===1;
    $('lifecycleNext').disabled=state.page===pages;
    const subset=filtered.slice((state.page-1)*PAGE_SIZE,state.page*PAGE_SIZE);
    if(selection<0){
      state.selected=subset[0]?.id??null;
      if(!state.selected)state.userSelected=false;
    }
    const empty=all.length?'No pools match the current search and filters.':state.apiError?'Pool data unavailable. Retry the latest check.':'Checking factory registries and API listings…';
    $('lifecycleRows').innerHTML=subset.length ? subset.map(row=>{
      const stateName=status(row);
      return `<button class="lifecycle-row ${row.id===state.selected?'selected':''}" type="button" data-lifecycle-key="${safe(row.id)}" aria-pressed="${row.id===state.selected?'true':'false'}"><span class="lifecycle-row-main"><strong>${safe(row.metadata?.pair||short(row.address))}</strong><small>${safe(row.chain.name)} · ${safe(short(row.address))}${row.index?` · factory #${row.index}`:''}</small></span><span class="lifecycle-badge ${stateName}">${safe(labels[stateName])}</span></button>`;
    }).join('') : `<div class="empty-card">${empty}</div>`;
  }
  function evidenceStep(label,value,detail,kind='neutral') { return `<li class="${kind}"><div><strong>${safe(label)}</strong><span>${safe(detail)}</span></div><b>${safe(value)}</b></li>`; }
  function renderDetail(all) {
    const row=all.find(item=>item.id===state.selected);
    if (!row) { $('lifecycleDetail').innerHTML='<div class="empty-card">Choose a pool to inspect the evidence.</div>';return; }
    const chainState=state.chains.get(row.chain.id);
    const apiStatus=status(row);
    const quote=state.quote?.key===row.id?state.quote:null;
    const explorer=row.chain.explorer+row.address;
    const factoryExplorer=row.chain.explorer+FACTORY;
    const created=new Date(Number(row.metadata?.createdTimestamp)*1000);
    const reportedTime=Number.isFinite(+created)&&+created>0 ? when(created.toISOString()) : 'Unavailable';
    let apiDetail='No current complete API response';
    if (apiCurrent()) apiDetail=apiStatus==='cached'?'No matching API entry. Factory check unavailable.':apiStatus==='listed'?'Present in the normal public metadata response':apiStatus==='excluded'?'Present in Metric’s separate excluded response':apiStatus==='factory-only'?'Absent from both complete metadata responses; cause unconfirmed':'Present in API; this factory registry has not verified it';
    const quoteLabel=quote?.status==='received'?'Quote data returned':quote?.status==='empty'?'No usable quote returned':quote?.status==='error'?'Quote probe failed':quote?.status==='checking'?'Checking quote':'Not checked';
    const quoteDetail=quote?.status==='received'?`Provider: ${quote.provider}; token0 depth: ${quote.depth0?'present':'zero'}; token1 depth: ${quote.depth1?'present':'zero'}. This does not prove routing or execution.`:quote?.status==='empty'?'The sampled response did not contain a usable bid and ask. This does not prove the pool cannot be traded.':quote?.status==='error'?quote.error:apiStatus==='listed'?'A quote probe runs for the selected listed pool.':'Quote probing is limited to pools in the current normal API response.';
    const factoryDetail=row.index?`idxToPool(${row.index}) returned this address · checked ${when(chainState.cache?.checkedAt||chainState.checkedAt)}${row.registryFresh?'':' · cached registry'}`:chainState.status==='error'?`RPC read failed: ${chainState.error}`:chainState.status==='ready'?'No matching entry in the complete v1 factory registry':'Factory check pending';
    $('lifecycleDetail').innerHTML=`<div class="lifecycle-detail-head"><div><span class="kicker">EVIDENCE FILE</span><h3>${safe(row.metadata?.pair||short(row.address))}</h3><p>${safe(row.chain.name)} · ${safe(row.address)}</p></div><span class="lifecycle-badge ${apiStatus}">${safe(labels[apiStatus])}</span></div><ol class="lifecycle-steps">${evidenceStep('Factory registration',row.index?`#${row.index}`:chainState.status==='ready'?'Not in v1 registry':'Unverified',factoryDetail,row.index&&row.registryFresh?'good':'neutral')}${evidenceStep('API creation time',reportedTime,row.metadata?'Reported by Metric metadata; not an independently verified block timestamp':'No API creation timestamp available','neutral')}${evidenceStep('Public API response',labels[apiStatus],`${apiDetail}${apiCurrent()?` · checked ${when(state.api.checkedAt)}`:''}`,apiStatus==='listed'?'good':apiStatus==='excluded'||apiStatus==='factory-only'?'attention':'neutral')}${evidenceStep('Selected-pool quote',quoteLabel,`${quoteDetail}${quote?.checkedAt?` · checked ${when(quote.checkedAt)}`:''}`,quote?.status==='received'?'good':quote?.status==='empty'?'attention':'neutral')}</ol><div class="lifecycle-evidence-links"><a href="${explorer}" target="_blank" rel="noopener noreferrer">Pool contract</a><a href="${factoryExplorer}" target="_blank" rel="noopener noreferrer">Factory contract</a><a href="https://github.com/Metricxyz/pool-contracts/blob/main/contracts/interfaces/IMetricOmmPoolFactory/IMetricOmmPoolFactory.sol" target="_blank" rel="noopener noreferrer">Factory interface</a></div><p class="lifecycle-detail-note">A missing API record or quote is an observation, not a verified reason for removal. No transaction is sent by this page.</p>`;
  }
  function render() {
    summary();
    const all=rows();
    renderList(all);
    renderDetail(all);
  }

  let quoteRequest=null,searchTimer;
  function cancelProbe(){
    clearTimeout(searchTimer);
    state.quoteSerial++;
    quoteRequest?.abort();
    quoteRequest=null;
    state.quote=null;
  }
  async function probeQuote() {
    cancelProbe();
    const selected=state.selected, row=rows().find(item=>item.id===selected);
    const serial=state.quoteSerial;
    if (!row || status(row)!=='listed') {state.quote=null;render();return;}
    state.quote={key:selected,status:'checking',checkedAt:null};render();
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12_000);
    quoteRequest=controller;
    try {
      const response=await fetch(`https://api.metric.xyz/public/v1/evm/${row.chain.id}/bid_ask/batch`,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({pools:[row.address],depth:false}),cache:'no-store',signal:controller.signal});
      if (!response.ok) throw new Error(`Metric quote API returned HTTP ${response.status}`);
      const data=await response.json();
      if (!Array.isArray(data?.results)) throw new Error('Invalid Metric quote response');
      const entry=data.results.find(item=>String(item?.poolAddress||'').toLowerCase()===row.address.toLowerCase());
      if(!entry||entry.error)throw new Error('Missing or incomplete pool quote');
      const q=entry.quote;
      let received=false,depth0=false,depth1=false;
      if (q && typeof q==='object') {
        const bid=BigInt(q.bidAdj||0),ask=BigInt(q.askAdj||0);
        depth0=BigInt(q.totalToken0Available||0)>0n;depth1=BigInt(q.totalToken1Available||0)>0n;
        received=bid>0n&&ask>0n&&ask<(2n**128n-1n);
      }
      if (serial!==state.quoteSerial) return;
      state.quote={key:selected,status:received?'received':'empty',provider:String(q?.priceProviderStatus||'not reported'),depth0,depth1,checkedAt:new Date().toISOString()};
    } catch (error) {
      if (serial!==state.quoteSerial) return;
      state.quote={key:selected,status:'error',error:String(error?.message||error).slice(0,180),checkedAt:new Date().toISOString()};
    } finally { clearTimeout(timer); if (serial===state.quoteSerial) {quoteRequest=null;render();} }
  }

  window.addEventListener('metric:pools-updated',event=>{
    const pools=new Map();
    for (const pool of event.detail?.pools||[]) {
      const chainId=CHAIN_BY_NAME[pool?.chain];
      if (chainId && validAddress(pool.poolAddress)) pools.set(key(chainId,pool.poolAddress),pool);
    }
    state.api={pools,excluded:new Set((event.detail?.excludedKeys||[]).filter(id=>typeof id==='string')),checkedAt:event.detail.updatedAt};
    state.apiError=false;
    render();
    probeQuote();
  });
  window.addEventListener('metric:pools-error',()=>{state.apiError=true;cancelProbe();render();});
  function changePage(page,debounce=false){
    cancelProbe();
    state.page=Math.max(1,page);
    state.userSelected=false;
    render();
    state.userSelected=Boolean(state.selected);
    $('lifecycleRows').scrollTop=0;
    if(debounce)searchTimer=setTimeout(probeQuote,300);
    else probeQuote();
  }
  $('lifecycleSearch').addEventListener('input',()=>changePage(1,true));
  $('lifecycleChain').addEventListener('change',()=>changePage(1));
  $('lifecycleFilter').addEventListener('change',()=>changePage(1));
  $('lifecycleRows').addEventListener('click',event=>{
    const button=event.target.closest('[data-lifecycle-key]');
    if (!button) return;
    state.selected=button.dataset.lifecycleKey;
    state.userSelected=true;
    state.quote=null;
    render();probeQuote();
  });
  $('lifecyclePrev').addEventListener('click',()=>changePage(state.page-1));
  $('lifecycleNext').addEventListener('click',()=>changePage(state.page+1));
  $('lifecycleRefresh').addEventListener('click',()=>{
    refreshFactories();
    window.dispatchEvent(new Event('metric:refresh-requested'));
  });
  setInterval(()=>{if(!document.hidden) refreshFactories();},CHECK_MS);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&(!state.lastFactoryCheck||Date.now()-Date.parse(state.lastFactoryCheck)>CHECK_MS))refreshFactories();});
  window.MetricLifecycle={refreshFactories,rows,status};
  render();refreshFactories();
})();
