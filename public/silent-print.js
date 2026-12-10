// Only a parent from this exact site may request a single print, after durable reservation.
const id=document.body.dataset.job;let printed=false,ready=false;
const send=type=>parent.postMessage({type,job:id},location.origin);
async function load(){try{await Promise.all([...document.images].map(img=>img.decode()));await document.fonts.ready;ready=true;send('snowbrick-print-ready');}catch{send('snowbrick-print-error');}}
addEventListener('message',event=>{
 if(event.origin!==location.origin||event.source!==parent||event.data?.job!==id||event.data.type!=='snowbrick-print-now'||!ready||printed)return;
 printed=true;addEventListener('afterprint',()=>send('snowbrick-afterprint'),{once:true});
 try{window.print();}catch{send('snowbrick-print-error');}
});load();
