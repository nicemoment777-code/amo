// One shared queue for all Windows clients, browser downloads and batch preparation.
export function createRequestSpacing({interval=10000,now=Date.now,wait=ms=>new Promise(r=>setTimeout(r,ms))}={}) {
  let tail=Promise.resolve(),next=0;
  return work=>{
    const result=tail.then(async()=>{
      while(next>now())await wait(next-now());
      next=now()+interval;
      const response=await work();
      if([429,503].includes(response.status)){
        const header=response.headers.get('retry-after'),seconds=Number(header);
        const until=header?(Number.isFinite(seconds)?now()+seconds*1000:Date.parse(header)):now()+60000;
        next=Math.max(next,Number.isFinite(until)?until:now()+60000);
      }
      return response;
    });tail=result.catch(()=>{});return result;
  };
}
