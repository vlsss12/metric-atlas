(async function(){
  const {chromium}=require('playwright'), assert=require('node:assert/strict');
  const path=require('node:path');
  const url='https://metric-atlas.test/';
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||undefined});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.log(e.stack?.slice(0,430))});
    const routes=[];page.on('response',r=>{if(r.url().endsWith('/route'))routes.push(r.status())});

    // Keep fixtures isolated from the live APIs, external fonts and RPC services.
    await page.route('**/*',r=>r.abort());
    await page.route(url+'**',async route=>{
      const name=new URL(route.request().url()).pathname.slice(1)||'index.html';
      if(!/^[a-z0-9-]+\.(css|js|html|webp|svg)$/i.test(name))return route.abort();
      await route.fulfill({path:path.join(__dirname,'..',name)});
    });
    page.setDefaultTimeout(7500);
    const addr=n=>'0x'+String(n).repeat(40);
    const usdc='0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',weth='0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
    let broken=false,failed=false,limited=false,delay=false,partial=false;
    const sample=(n,chain='ethereum')=>({poolAddress:addr(n),token0:usdc,token1:weth,token0Decimals:6,token1Decimals:18,token0Symbol:'USDC',token1Symbol:'WETH',chain,pair:'USDC/WETH',pauseLevel:0,tvlFiat:1000000/n,createdTimestamp:'bad',priceProviderStatus:'healthy'});
    const pools=[sample(1),sample(2),sample(3,'BSC'),sample(4,'Robinhood')];
    await page.route('https://api.metric.xyz/**',async route=>{
      const req=route.request(),url=req.url();
      if(url.includes('/metadata?')){
        if(broken)return route.fulfill({json:{total:null,data:[]}});
        const data=url.includes('blacklistedOnly')?[]:pools;
        return route.fulfill({json:{total:data.length,data}});
      }
      const input=req.postDataJSON();
      if(url.endsWith('/bid_ask/batch')){
        const level={cumulativeInputVolume:'20000000000',cumulativeVolume:'10000000000000000000'};
        const results=input.pools.map(poolAddress=>({poolAddress,quote:{priceProviderStatus:partial&&poolAddress===addr(1)?'feed_down':'healthy',bidAdj:'10',askAdj:'20',depth:{bids:[level],asks:[level]}}}));
        return route.fulfill({json:{results}});
      }
      if(limited)return route.fulfill({status:429,headers:{'Retry-After':'1','Access-Control-Expose-Headers':'Retry-After'},json:{}});
      if(failed)return route.fulfill({status:422,json:{code:'no_route'}});
      const {tokenIn,tokenOut,maxRoutes,poolAddress,amountIn}=input;
      const value=BigInt(amountIn);
      const path=(amt,via)=>{
        const out=amt*(maxRoutes===4?501000000n:500000000n);
        const leg=(n,a,b,s,t)=>({poolAddress:poolAddress||addr(n),tokenIn:a,tokenOut:b,amountIn:String(s),amountOut:String(t),priceImpactE6:230});
        return {amountIn:String(amt),amountOut:String(out),legs:via?[leg(5,tokenIn,addr(9),amt,amt),leg(6,addr(9),tokenOut,amt,out)]:[leg(1,tokenIn,tokenOut,amt,out)]};
      };
      const paths=maxRoutes===4&&value>10n?[path(value*6n/10n,false),path(value-value*6n/10n,true)]:[path(value,false)];
      if(delay)await new Promise(r=>setTimeout(r,800));
      return route.fulfill({json:{...input,routes:paths,amountOut:String(paths.reduce((s,row)=>s+BigInt(row.amountOut),0n))}}).catch(()=>{});
    });
    await page.route('https://api.github.com/**',r=>r.fulfill({json:{object:{sha:'e'.repeat(40)}}}));
    await page.route('https://raw.githubusercontent.com/**',async r=>{
      const p=r.request().url();
      if(p.includes('2026-01-01'))return r.fulfill({status:404,json:{}});
      if(p.includes('2026-01-02'))return r.fulfill({status:503,json:{}});
      const date=p.match(/(\d{4}-\d{2}-\d{2})\.json/)?.[1]||'2026-12-01';
      if(date==='2026-01-03')await new Promise(y=>setTimeout(y,500));
      const events=[0,1].map(n=>({id:date+n,title:'Report '+date+' '+n,observedAt:date+'T00:0'+n+':00Z',poolKey:'k',chain:'ethereum',pair:'USDC / WETH',address:addr(1),category:'tier',severity:'attention'}));
      return r.fulfill({json:{schemaVersion:1,events,generatedAt:new Date().toISOString(),coverage:{}}});
    });

    await page.goto(url+'#route-lab',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>!!document.querySelector('#rlStamp').textContent);

    const $=x=>page.locator(x),nav=v=>$(`[data-view="${v}"]`).click();
    const wait=()=>page.waitForFunction(()=>!document.querySelector('#rlWorkspace').hidden&&document.querySelector('#rlWorkspace').getAttribute('aria-busy')==='false');
    const run=async()=>{await $('#rlRun').click();await wait()};
    console.log('initial',await $('#rlStatus').textContent(),routes);
    assert.equal(await $('.rl-path').count(),2);
    assert.match(await $('#rlFlow').innerText(),/60%/);
    assert.match(await $('#rlFlow').innerText(),/40%/);
    assert.match(await $('#rlModel').innerText(),/50%[\s\S]*60%/);
    await $('[data-mode=single]').click();assert.equal(await $('.rl-path').count(),1);
    await $('[data-mode=smart]').click();await $('#rlOmit').selectOption(addr(2));assert.match(await $('.rl-mini').innerText(),/\b0%/);
    await $('#rlAmount').fill('1.1234567');await $('#rlRun').click();assert.match(await $('#rlStatus').textContent(),/6 decimal/);
    assert(await $('#rlWorkspace').isHidden());
    await $('#rlAmount').fill('145');delay=true;await $('#rlRun').click();
    await $('#rlChain').selectOption('56');delay=false;await $('#rlChain').selectOption('4663');
    await wait();await page.waitForTimeout(950);
    assert.match(await $('#rlAddresses').textContent(),/Robinhood/);
    await $('#rlChain').selectOption('1');await wait();
    await $('#rlFlip').click();await wait();assert.equal(await $('#rlUnit').innerText(),'WETH');
    await $('#rlFlip').click();await wait();
    for(const width of [1440,390,320]){
      await page.setViewportSize({width,height:900});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    }
    console.log('Split, multihop, removal, reverse, precision & switching OK');
    failed=true;await run();assert.equal(await $('.rl-path').count(),0);assert.match(await $('#rlFlow').textContent(),/No eligible route/);
    failed=false;partial=true;await run();assert.match(await $('#rlModel').textContent(),/cannot be estimated/);
    limited=true;await run();assert.match(await $('#rlStatus').innerText(),/unavailable|No route/);
    await $('#rlRun').click();assert.match(await $('#rlStatus').textContent(),/Rate limit/);
    limited=false;partial=false;await page.waitForTimeout(1150);await run();
    assert.equal(await $('.rl-path').count(),2);
    broken=true;
    await page.evaluate(()=>window.dispatchEvent(new Event('metric:refresh-requested')));
    await page.waitForFunction(()=>document.querySelector('#liveLabel').innerText==='OFFLINE');
    assert(await $('#rlWorkspace').isHidden());
    await nav('overview');await $('#poolSearch').fill('USDC');
    assert.match(await $('#mascotStatFreshness').textContent(),/UNAVAILABLE/);
    await nav('route-lab');broken=false;await $('#rlRetry').click();await wait();
    console.log('422, 429, incomplete depth, failed metadata and recovery OK');
    const conditions=await page.evaluate(pool=>{
      const {reconcile}=window.MetricMission;
      const tick=(obs,x,day,skip=[])=>reconcile(obs,[{...pool,...x}],`2026-01-0${day}T00:00:00Z`,new Set(skip));
      const a=tick({},{priceProviderStatus:'feed_down',pauseLevel:1},1);
      const b=tick(a,{priceProviderStatus:null,pauseLevel:null},2);
      const c=tick(b,{priceProviderStatus:'healthy',pauseLevel:0},3,['1:'+pool.poolAddress]);
      const d=tick(c,{priceProviderStatus:'healthy',pauseLevel:0},4);
      return [a,b,c,d].map(obs=>Object.values(obs).filter(x=>x.status==='active').length);
    },pools[0]);
    assert.deepEqual(conditions,[2,2,3,0]);
    await nav('flight');const date=async n=>{await $('#flightDate').fill('2026-01-0'+n);await $('#flightDate').dispatchEvent('change')};
    await date(1);await page.getByText(/No archive file/).first().waitFor();
    await date(2);await page.getByText(/Could not load this date/).first().waitFor();
    await date(3);await date(4);await page.waitForTimeout(750);
    const detail=await $('#flightDetailBody').innerText();assert.match(detail,/Report 2026-01-04 1/);assert.match(detail,/Report 2026-01-04 0/);assert(!detail.includes('2026-01-03'));
    console.log('Unverified incidents, daily archive, competing dates and related evidence OK');

    await nav('market');await $('#spread').fill('');assert.equal(await $('#readiness .score').count(),0);
    await $('#spread').fill('20001');assert.equal(await $('#shockResult').innerText(),'—');
    await $('#spread').fill('20');assert.equal(await $('#readiness .score').innerText(),'7/7');
    await $('#priceReference').selectOption('metric-pool');assert.equal(await $('#readiness .score').innerText(),'6/7');
    await nav('overview');await $('#poolSearch').fill('');
    await $('[data-detail]').first().click();await $('#poolDialog').waitFor();await $('#closeDialog').click();
    await $('[data-watch]').first().click();await $('#sentinel.active-view').waitFor();await $('[data-remove]').first().click();
    await nav('mission');await $('#missionSearch').fill('notapair_xyz');assert.equal(await $('.mission-card').count(),0);
    await nav('lifecycle');await $('#lifecycleRows .selected').waitFor();assert.match(await $('#lifecycleDetail').innerText(),/Unavailable/);
    await $('#guideRobot').click();await $('[data-topic="route-lab"]').click();
    await $('[data-guide-back]').click();await $('[data-topic="resilience"]').click();
    await $('[data-guide-view="route-lab"]').click();await $('#route-lab.active-view').waitFor();
    console.log('Preflight, overview, watch list, mission, registry, and help OK');
    assert.deepEqual(errors,[]);


  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)})
