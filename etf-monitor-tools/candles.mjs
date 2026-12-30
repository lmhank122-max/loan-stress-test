// TWSE STOCK_DAY. Use only completed sessions, after the three ETFs' 2026 splits.
// Keep dated OHLCV separate from valuation rows: never invent a bar from a close.
const symbols = ['00631L','0050','00685L'];
const number = x => Number(String(x).replaceAll(',',''));
const ym = d => d.slice(0,7).replace('-','');
const first = '2026-07-07';
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));

export function parseMonth(json, symbol, month, today, closeReady) {
  if (json?.stat !== 'OK' || !json.title?.split(/\s+/).includes(symbol) ||
      !Array.isArray(json.fields) || !Array.isArray(json.data)) throw Error('unavailable');
  const columns = ['日期','開盤價','最高價','最低價','收盤價','成交股數'].map(k=>json.fields.indexOf(k));
  if (columns.includes(-1)) throw Error('unexpected columns');
  const rows = [];
  for (const source of json.data) {
    const [date,...values] = columns.map(i=>source[i]);
    const m = /^(\d{3})\/(\d\d)\/(\d\d)$/.exec(date);
    if (!m) throw Error('invalid ROC date');
    const d = String(+m[1]+1911)+'-'+m[2]+'-'+m[3];
    if (ym(d)!==month || new Date(d).toISOString().slice(0,10)!==d) throw Error('wrong month');
    if (d<first || d>today || (d===today && !closeReady)) continue;
    const [o,h,l,c,v] = values.map(number);
    if (![o,h,l,c,v].every(Number.isFinite) || !Number.isSafeInteger(v) || v<=0 ||
        l<=0 || l>Math.min(o,c) || h<Math.max(o,c) || (rows.length && rows.at(-1).d>=d))
      throw Error('invalid or duplicate bar');
    rows.push({d,o,h,l,c,v});
  }
  return rows;
}

export async function refreshCandles({prior,market,stock,today,closeReady,delay=1100}) {
  const start = new Date(today.slice(0,7)+'-01T00:00:00Z');
  start.setUTCMonth(start.getUTCMonth()-5);
  const from = [first,start.toISOString().slice(0,10)].sort().at(-1);
  const calendar = market.rows.filter(r=>r.date>=from && (r.date<today || (closeReady && r.date===today)));
  const refs = new Map(calendar.map(r=>[r.date,r]));
  const months = [...new Set([ym(today), ...calendar.map(r=>ym(r.date))])].sort().reverse();
  const output = {};
  for (const symbol of symbols) {
    const old = prior?.[symbol]?.rows || [];
    const bars = new Map(old.map(r=>[r.d,r]));
    const failed = [];
    for (const month of months) {
      const expected = calendar.filter(r=>ym(r.date)===month);
      if (month!==ym(today) && expected.length && expected.every(r=>bars.has(r.date))) continue;
      try {
        if (delay) await wait(delay);
        const json = await stock(month,symbol);
        if (json?.stat?.includes('沒有符合') && !expected.length) continue;
        const batch = parseMonth(json,symbol,month,today,closeReady);
        const dates = new Set(batch.map(r=>r.d));
        for (const row of batch) {
          const ref = refs.get(row.d)?.['price'+symbol];
          if (ref!=null && Math.abs(row.c-ref)>0.0001) throw Error('inconsistent close');
        }
        // A partial response must never erase previous trading days.
        for (const row of batch) bars.set(row.d,row);
        if (expected.some(r=>!dates.has(r.date)) || old.some(r=>ym(r.d)===month && !dates.has(r.d)))
          throw Error('incomplete month');
      } catch (err) {
        console.warn('K-line '+symbol+' '+month+': '+err.message);
        failed.push(month);
      }
    }
    const sorted = [...bars.values()].sort((a,b)=>a.d.localeCompare(b.d));
    const recent = sorted.filter(r=>r.d>=from);
    const rows = recent.length>=65 ? recent : sorted;
    const incomplete = calendar.some(r=>!bars.has(r.date));
    output[symbol] = {rows,checkedAt:new Date().toISOString(),failed,incomplete};
    console.log('OHLCV '+symbol+' bars='+rows.length+' through '+(rows.at(-1)?.d??'none')+' missing months='+failed.join(','));
  }
  return output;
}
