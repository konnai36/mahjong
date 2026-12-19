export const defaults = (players = 4) => ({
  players, rate: 50, chips: players === 4, chipRate: players === 4 ? 200 : 0,
  start: players === 3 ? 35000 : 25000,
  return: players === 3 ? 40000 : 30000,
  uma: players === 3 ? [20, 0, -20] : [30, 10, -10, -30],
  mode: 'raw'
});
export function invariant(ok, message, status=400) {
  if (!ok) throw Object.assign(new Error(message), {status});
}
function int(v,min,max,label) {
  invariant(Number.isInteger(v) && v>=min && v<=max, label+'が範囲外です。');
  return v;
}
export function configOf(c) {
  invariant(c && typeof c==='object' && [3,4].includes(c.players), '人数は3人または4人です。');
  invariant(typeof c.chips==='boolean', 'チップ設定を指定してください。');
  invariant(['raw','direct'].includes(c.mode), '入力方式が不正です。');
  const players=c.players;
  invariant(Array.isArray(c.uma) && c.uma.length===players &&
    c.uma.every(x=>Number.isInteger(x)&&Math.abs(x)<=1000) &&
    c.uma.reduce((a,b)=>a+b,0)===0, 'ウマの合計を0にしてください。');
  return {players, rate:int(c.rate,0,100000,'レート'), chips:c.chips,
    chipRate:int(c.chipRate,0,100000,'チップレート'),
    start:int(c.start,1000,100000,'持ち点'), return:int(c.return,1000,100000,'返し点'),
    uma:c.uma.slice(), mode:c.mode};
}
// raw: end-of-game scores in actual points. direct: already-adjusted integer PT. Legacy rounds retain fractional PT.
// Higher scores rank first; ties use the entered seat order. Top player receives the entire oka.
export function calculate(config, entries, {legacy=false}={}) {
  const c=configOf(config);
  invariant(Array.isArray(entries) && entries.length===c.players,'人数分の点数を入力してください。');
  const clean=entries.map((e,seat)=>{
    invariant(e && Number.isInteger(e.memberId) && e.memberId>0,'参加者を選択してください。');
    const value=e.score;
    invariant(typeof value==='number' && Number.isFinite(value),'点数を入力してください。');
    let raw;
    if(c.mode==='raw') raw=int(value,-1000000,1000000,'素点');
    else {
      if(!legacy)invariant(Number.isInteger(value),'最終ポイントは整数で入力してください。');
      raw=Math.round(value*1000);
      invariant(Math.abs(value*1000-raw)<1e-7 && Math.abs(raw)<=1000000,legacy?'最終ポイントは小数第3位まで、絶対値1000以下です。':'最終ポイントは-1000〜1000の整数です。');
    }
    const chips=c.chips?int(e.chips??0,-10000,10000,'チップ増減'):0;
    return {memberId:e.memberId,score:value,raw,chips,seat};
  });
  invariant(new Set(clean.map(e=>e.memberId)).size===c.players,'同じ参加者を複数選択できません。');
  const sum=clean.reduce((a,e)=>a+e.raw,0);
  const target=c.mode==='raw'?c.players*c.start:0;
  invariant(sum===target,`点数合計が一致しません（現在 ${c.mode==='raw'?sum:sum/1000} / 必要 ${c.mode==='raw'?target:0}）。`);
  invariant(clean.reduce((a,e)=>a+e.chips,0)===0,'チップ増減の合計は0枚にしてください。');
  const sorted=[...clean].sort((a,b)=>b.raw-a.raw||a.seat-b.seat);
  sorted.forEach((e,i)=>{
    e.rank=i+1;
    e.adjustedRaw=c.mode==='raw' ? e.raw-c.return+c.uma[i]*1000+(i===0?c.players*(c.return-c.start):0) : e.raw;
  });
  // 五捨六入: 0〜500点は切り下げ、600〜999点は切り上げ（100点刻み）。
  // Round the non-top players relative to the return score, then give the top
  // the oka and any rounding remainder so final integer PT always sum to zero.
  if(!legacy&&c.mode==='raw'){
    for(const e of sorted.slice(1))e.adjustedRaw=Math.floor((e.adjustedRaw+400)/1000)*1000;
    sorted[0].adjustedRaw=-sorted.slice(1).reduce((sum,e)=>sum+e.adjustedRaw,0);
  }
  sorted.forEach(e=>{
    e.points=e.adjustedRaw/1000;
    e.scoreValue=e.adjustedRaw*c.rate/1000;
    e.chipValue=e.chips*c.chipRate;
    e.totalValue=e.scoreValue+e.chipValue;
  });
  return clean.map(({raw,...e})=>e);
}
