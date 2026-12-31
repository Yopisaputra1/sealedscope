const caps=[0,10,50,100,250];let step=0;
const $=id=>document.getElementById(id);
function render(){
  $('askVal').textContent=$('ask').value;
  const btns=[$('b1'),$('b2'),$('b3'),$('b4')];
  btns.forEach((b,i)=>{b.disabled=i!==step;b.className=i<step?'done':(i===step?'next':'');if(i<step)b.querySelector('small').textContent='✓ Done';});
  $('stStatus').textContent=['Not started','Funded','Submitted','Approved','Claimed'][step];
  $('stAsk').innerHTML=step>=2?(step>=4?$('ask').value:'<span class=blur>80</span> hidden'):'—';
  $('stCap').innerHTML=step>=3?(step>=4?caps[$('tier').value]:'<span class=blur>80</span> hidden'):'—';
  $('payoutBox').hidden=step<4;
  if(step>=4)$('payoutVal').textContent=Math.min(+$('ask').value,caps[$('tier').value])+' paid';
}
$('ask').oninput=render;$('tier').onchange=render;
[$('b1'),$('b2'),$('b3'),$('b4')].forEach(b=>b.onclick=()=>{step++;render()});
$('reset').onclick=()=>location.reload();
render();

const RPC="https://bsc-testnet-dataseed.bnbchain.org",VAULT="0xC25B396Ea70A20a53a8dECc84c3BaFAf18614CeC";
const pad=n=>BigInt(n).toString(16).padStart(64,"0");
async function call(data){const r=await fetch(RPC,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"eth_call",params:[{to:VAULT,data},"latest"]})});const j=await r.json();if(j.error)throw new Error(j.error.message);return j.result}
const word=(h,i)=>h.slice(2+i*64,2+(i+1)*64),asInt=(h,i)=>BigInt("0x"+word(h,i));
(async()=>{try{
  $('next').textContent=asInt(await call("0x6e79bbf6"),0).toString();
  const c=[];for(let i=0;i<5;i++)c.push(Number(asInt(await call("0xb4a38335"+pad(i)),0))/1e6);
  $('caps').textContent=c.join(" / ");
  const s=Number(asInt(await call("0x4e7f9b19"+pad(0)),7));
  $('reportStatus').textContent=["None","Submitted","Approved","Claimed","Rejected"][s]||s;
  $('status').textContent="Live, read-only.";
}catch(e){$('status').textContent="Chain read failed: "+e.message}})();
