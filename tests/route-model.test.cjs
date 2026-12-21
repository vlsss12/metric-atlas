
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseInput,units,sizes,validatePlan,book,fill}=require('../route-model.js');

const addr=n=>'0x'+String(n).padStart(40,'0');
const [tokenIn,tokenOut,via,a,b,c]=[1,2,3,4,5,6].map(addr);
const request={tokenIn,tokenOut,tradeType:'exact_in',amountIn:'100',maxRoutes:4};
const leg=(poolAddress,tokenIn,tokenOut,amountIn,amountOut,priceImpactE6)=>({poolAddress,tokenIn,tokenOut,amountIn,amountOut,priceImpactE6});
function split(){
  return {...request,amountOut:'177',routes:[
    {amountIn:'60',amountOut:'110',legs:[leg(a,tokenIn,tokenOut,'60','110','12')]},
    {amountIn:'40',amountOut:'67',legs:[leg(b,tokenIn,via,'40','50','90'),leg(c,via,tokenOut,'50','67','3')]}
  ]};
}
test('exact base units and size sweep preserve small or high precision orders',()=>{
  const input='10000000000.000000000000000001';
  assert.equal(units(parseInput(input,18),18),input);
  assert.deepEqual(sizes(1n),[1n,5n,10n]);
  assert.equal(units(1000000000n,6),'1000');
  for(const v of ['','-2','0','1e6','0.0000001','2,100'])assert.throws(()=>parseInput(v,6));
});
test('split with an intermediate token conserves amounts and reports the peak leg',()=>{
  const q=validatePlan(split(),request);
  assert.equal(q.output,177n);assert.equal(q.peak,90n);
  assert.equal(q.routes[1].legs[1].pool,c);
  assert.throws(()=>validatePlan(split(),{...request,maxRoutes:1}));
  const broken=split();
  broken.routes[1].legs[1].amountIn='49';
  assert.throws(()=>validatePlan(broken,request));
  assert.throws(()=>validatePlan({...split(),amountOut:'178'},request));
  assert.throws(()=>validatePlan({...split(),tokenOut:via},request));
});
function depth(address,rows,token0=tokenIn,input=tokenIn){
  const side=rows.map(([i,o])=>({cumulativeInputVolume:String(i),cumulativeVolume:String(o)}));
  return book({token0,address},{poolAddress:address,quote:{bidAdj:'12',askAdj:'14',priceProviderStatus:'healthy',depth:{bids:side,asks:[]}}},input);
}
test('competing pools consume cumulative bins only once and removal can create a shortfall',()=>{
  const books=[depth(a,[[10,30],[10,30],[40,60]]),depth(b,[[20,40]])];
  assert.deepEqual(fill(books,15n),{capacity:60n,output:40n,filled:15n,full:true});
  assert.equal(fill(books,15n,a).output,30n);
  assert.equal(fill(books,35n).output,75n);
  assert.deepEqual(fill(books,35n,a),{capacity:20n,filled:20n,output:40n,full:false});
  assert.equal(fill(books,1n).output,3n);
  assert.equal(depth(c,[[10,10]],tokenIn,tokenOut).capacity,0n);
  assert.throws(()=>depth(c,[[20,10],[10,12]]));
});
test('a failed feed or missing quote is not valid zero depth',()=>{
  assert.throws(()=>book({address:a,token0:tokenIn},{poolAddress:a,quote:{priceProviderStatus:'feed_down',bidAdj:'0',depth:{bids:[]}}},tokenIn));
  assert.throws(()=>book({address:a,token0:tokenIn},undefined,tokenIn));
  assert.equal(fill([depth(a,[[2,0],[12,50]])],5n).output,0n);
});

