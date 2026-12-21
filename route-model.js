/* Shared by Route Lab and its deterministic checks. */
(function(){
  'use strict';
  const address = s => typeof s==='string' && /^0x[0-9a-f]{40}$/i.test(s) && !/^0x0{40}$/i.test(s);
  const lower = s => String(s ?? '').toLowerCase();
  const max = (1n<<128n)-1n;
  function uint(value) {
    if (typeof value!=='string' || !/^\d{1,78}$/.test(value)) throw new Error('Invalid amount in response');
    return BigInt(value);
  }
  function parseInput(value, decimals) {
    const clean=value.trim();
    if(!/^(?:\d+\.?\d*|\.\d+)$/.test(clean) || clean.length>100) throw new Error('Enter a positive amount using digits and a decimal point.');
    const [whole,fraction='']=clean.split('.');
    if(fraction.length>decimals) throw new Error(`This token supports ${decimals} decimal places.`);
    const amount=BigInt(whole+fraction.padEnd(decimals,'0'));
    if(amount<1n || amount>max) throw new Error('Enter a positive amount within the supported range.');
    return amount;
  }
  function units(raw,decimals) {
    const str=String(raw).padStart(decimals+1,'0');
    return decimals ? (str.slice(0,-decimals)+'.'+str.slice(-decimals)).replace(/\.?0+$/,'') : str;
  }
  function sizes(amount) {
    return [...new Set([amount/100n,amount/10n,amount,amount*5n,amount*10n].filter(n=>n>0n && n<=max))];
  }
  function validatePlan(data, request) {
    const invalid=()=>{throw new Error('Incomplete or mismatched quote')};
    if(!data || data.tradeType!=='exact_in' || lower(data.tokenIn)!==request.tokenIn || lower(data.tokenOut)!==request.tokenOut ||
      uint(data.amountIn)!==BigInt(request.amountIn) || !Array.isArray(data.routes) || !data.routes.length || data.routes.length>request.maxRoutes) invalid();
    let totalIn=0n,totalOut=0n,peak=0n;
    const routes=data.routes.map(path=>{
      const input=uint(path.amountIn), output=uint(path.amountOut);
      if(!input||!output||!Array.isArray(path.legs)||![1,2].includes(path.legs.length)) invalid();
      if(request.poolAddress && (path.legs.length!==1 || lower(path.legs[0].poolAddress)!==request.poolAddress)) invalid();
      let previous=request.tokenIn, volume=input;
      const legs=path.legs.map(leg=>{
        if(!address(leg.poolAddress)||lower(leg.tokenIn)!==previous || !address(leg.tokenOut) ||
           lower(leg.tokenOut)===previous || uint(leg.amountIn)!==volume) invalid();
        previous=lower(leg.tokenOut);
        volume=uint(leg.amountOut);
        if(!volume) invalid();
        const impact=leg.priceImpactE6==null ? null : uint(String(leg.priceImpactE6));
        if(impact===null)peak=null;
        else if(peak!==null && impact>peak) peak=impact;
        return {pool:lower(leg.poolAddress),from:lower(leg.tokenIn),to:previous,impact};
      });
      if(previous!==request.tokenOut||volume!==output) invalid();
      totalIn+=input; totalOut+=output;
      return {input,output,legs};
    });
    if(totalIn!==BigInt(request.amountIn)||totalOut!==uint(data.amountOut))invalid();
    return {input:totalIn,output:totalOut,routes,peak};
  }

  // Depth volumes are cumulative raw token units, already adjusted for pool fees.
  // Preserve the order of bins in each pool even when rounding reverses adjacent rates.
  function book(pool,entry,inputToken) {
    const q=entry?.quote, sell=pool.token0===inputToken;
    const levels=sell?q?.depth?.bids:q?.depth?.asks;
    if(entry?.error || !q || lower(entry.poolAddress)!==pool.address || (q.poolAddress && lower(q.poolAddress)!==pool.address))throw new Error('Missing pool quote');
    if(q.priceProviderStatus!=='healthy')throw new Error('Provider '+String(q.priceProviderStatus||'unknown').replaceAll('_',' '));
    const price=uint(sell?q.bidAdj:q.askAdj);
    if(price<=0n||price>=max||!Array.isArray(levels))throw new Error('No usable depth');
    const bins=[];
    let capacity=0n,output=0n;
    for(const level of levels) {
      const end=uint(level.cumulativeInputVolume),out=uint(level.cumulativeVolume);
      if(end<capacity || out<output || (end===capacity && out!==output))throw new Error('Inconsistent depth');
      if(end===capacity)continue;
      bins.push({input:end-capacity,output:out-output});
      capacity=end;
      output=out;
    }
    return {address:pool.address,bins,capacity};
  }
  function fill(books, amount, omit) {
    const entries=books.filter(b=>b.address!==omit).map(b=>({book:b,index:0,crossedZero:false}));
    const capacity=entries.reduce((total,v)=>total+v.book.capacity,0n);
    let left=amount,output=0n;
    while(left>0n){
      let best=null,bin=null;
      for(const entry of entries){
        const next=entry.book.bins[entry.index];
        if(next && (!bin || next.output*bin.input>bin.output*next.input)){
          best=entry;bin=next;
        }
      }
      if(!bin)break;
      const used=left<bin.input ? left : bin.input;
      if(used===bin.input)output+=bin.output;
      else if(!best.crossedZero)output+=bin.output*used/bin.input;
      if(!bin.output)best.crossedZero=true;
      left-=used;
      best.index++;
    }
    return {capacity,filled:amount-left,full:left===0n,output};
  }
  const api={address,lower,parseInput,units,sizes,validatePlan,book,fill};
  if(typeof module==='object' && module.exports)module.exports=api;
  else window.AtlasRouteModel=api;
})();
