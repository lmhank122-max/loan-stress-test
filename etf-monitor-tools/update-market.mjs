import {mergeMarketMonth} from '../etf-monitor/market-data.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const file=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../etf-monitor/market.json');
const origin='https://lmhank122-max.github.io';
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const closeReady=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date())>='14:00';
const numeric=x=>Number(String(x).replaceAll(',','')),roc=x=>{const [y,m,d]=x.split('/');return `${+y+1911}-${m}-${d}`;};
async function get(url,format='json'){let error;for(let i=0;i<3;i++){try{const r=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0',Origin:origin},signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('HTTP '+r.status);if(url.includes('/STOCK_DAY?'))console.log('TWSE STOCK_DAY browser access: '+(r.headers.get('access-control-allow-origin')||'not advertised'));return await (format==='json'?r.json():r.text());}catch(e){error=e;if(i<2)await new Promise(r=>setTimeout(r,1000));}}throw error;}
// Share the same TWSE response across the original monitor and the K-line view.
const requests = new Map();
function stock(month,symbol) {
 const key = month + ':' + symbol;
 if (!requests.has(key)) {
   const req = get(`https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${month}01&stockNo=${symbol}&response=json`);
   requests.set(key,req);
   req.catch(()=>requests.delete(key));
 }
 return requests.get(key);
}
export function parseDividends(html){const rows=[];for(const tr of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){const cells=[...tr[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(x=>x[1].replace(/<[^>]*>/g,'').replace(/&nbsp;/g,' ').trim());if(cells[0]!=='0050')continue;const date=cells.find(x=>/^20\d\d\/\d{2}\/\d{2}$/.test(x)),amount=numeric(cells[4]);if(date&&amount>=0)rows.push({date:date.replaceAll('/','-'),amount});}if(!rows.length)throw Error('0050配息來源無法核對');return rows;}
const stored=JSON.parse(await fs.readFile(file,'utf8')),map=new Map(stored.rows.map(r=>[r.date,r]));
try{
 const dividends=new Map(parseDividends(await get('https://www.twse.com.tw/en/ETFortune-institute/dividendList?startDate=&stkNo=0050','text')).map(x=>[x.date,x.amount]));
 let month=process.env.ETF_BACKFILL_MONTH??(stored.rows[0].date>'2026-02-02'?'202602':stored.rows.at(-1).date.replaceAll('-','').slice(0,6)),end=today.replaceAll('-','').slice(0,6);
 while(month<=end){
  const [p0,p2,index]=await Promise.all([stock(month,'0050'),stock(month,'00631L'),get(`https://www.twse.com.tw/indicesReport/TAI50I?date=${month}01&response=json`)]);
  if([p0,p2,index].some(x=>x.stat!=='OK'||!Array.isArray(x.data))){if(month===end&&new Date(today+'T00:00:00Z').getUTCDay()%6===0)break;throw Error('官方收盤資料未齊：'+month);}
  mergeMarketMonth(map,p0,p2,index,dividends,{today,closeReady});
  const y=+month.slice(0,4),m=+month.slice(4);month=m===12?`${y+1}01`:`${y}${String(m+1).padStart(2,'0')}`;
 }
 const rows=[...map.values()].sort((a,b)=>a.date.localeCompare(b.date)),stamp=new Date().toISOString();await fs.writeFile(file,JSON.stringify({...stored,rows,updatedAt:stamp,checkedAt:stamp,error:null}));console.log('Official shared closing date: '+rows.at(-1).date);
}catch(e){await fs.writeFile(file,JSON.stringify({...stored,checkedAt:new Date().toISOString(),error:'公開行情更新失敗：'+e.message+'；沿用已核對收盤，提醒暫停。'}));console.error(e.message);process.exitCode=1;}

// The existing workflow already publishes market.json. Keep the two refresh statuses independent.
try {
 const {refreshCandles}=await import('./candles.mjs');
 const market=JSON.parse(await fs.readFile(file,'utf8'));
 market.candles=await refreshCandles({prior:stored.candles,market,stock,today,closeReady});
 // Keep the date of the actual bar distinct from the time of this run.
 for(const [symbol,series] of Object.entries(market.candles)){
   const date=series.rows.at(-1)?.d;
   if(closeReady && date && date<today)console.warn('::warning::'+symbol+' latest is '+date+'; no '+today+' bar yet (holiday or pending publication).');
 }
 const temp=file+'.tmp';
 await fs.writeFile(temp,JSON.stringify(market));
 await fs.rename(temp,file);
 if(Object.values(market.candles).some(s=>!s.rows.length||s.failed.length||s.incomplete)) {
   console.error('Incomplete OHLCV; check per-symbol status. Preserved previously verified bars.');
   process.exitCode=1;
 }
} catch(err) {
 console.error('K-line refresh failed; previous bars retained:',err.message);
 process.exitCode=1;
}

// Verify whether this official daily snapshot is current and can serve a delayed browser refresh.
// Diagnostic only: its volume coverage can differ from the monthly file.
if(closeReady) {
 try {
  const response=await fetch('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL',{
    headers:{Origin:origin,Accept:'application/json'},signal:AbortSignal.timeout(9000)
  });
  const json=await response.json();
  const sample=json.find(r=>r.Code==='00631L');
  console.log('TWSE daily snapshot browser access: '+(response.headers.get('access-control-allow-origin')||'not advertised')+'; date='+sample?.Date+' close='+sample?.ClosingPrice+' volume='+sample?.TradeVolume);
 } catch {console.log('Daily snapshot availability unknown; keeping validated monthly series.');}
}
