import {defaults,calculate} from '/scoring.mjs';

const app=document.querySelector('#app');
let showAllRecords=true;
let state={groups:[],members:[],clubs:[],sessions:[],tables:[],rounds:[],chips:[],settings:{rankFrame:true,rankGroupSize:4}};
let view='record',clubId=null,sessionId=null,tableId=null,editId=null,scope='all',busy=false,lastDraftId=null,noticeTimer,entryMode=null;
const byId=(arr,id)=>arr.find(x=>x.id===Number(id));
const club=()=>byId(state.clubs,clubId);
const session=()=>byId(state.sessions,sessionId);
const gameTable=()=>byId(state.tables,tableId);
const memberName=id=>byId(state.members,id)?.name??'不明';
const sessions=()=>state.sessions.filter(s=>s.club_id===clubId);
const tables=()=>state.tables.filter(t=>t.session_id===sessionId);
const rounds=()=>state.rounds.filter(r=>r.table_id===tableId);
const members=()=>state.members.filter(m=>m.group_id===club()?.group_id);
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const selected=(a,b)=>Number(a)===Number(b)?' selected':'';
const checked=v=>v?' checked':'';
const nfmt=(v,max=3)=>Number(v).toLocaleString('ja-JP',{maximumFractionDigits:max});
const signed=(v,max=3)=>v>0?'+'+nfmt(v,max):nfmt(v,max);
const num=(v,max=3,unit='')=>`<span class="${v>0?'positive':v<0?'negative':''}">${signed(v,max)}${unit}</span>`;
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const openSessions=()=>state.sessions.filter(s=>!s.closed);
const titleOf=s=>`第${s.number}回${s.title?' · '+s.title:''}`;
const status=s=>s.closed?'<span class="tag closed">終了</span>':'<span class="tag opened">開催中</span>';
const labelOf=t=>`${t.number}卓${t.label?' · '+t.label:''}`;
const configTags=c=>`<div class="tags"><span class="tag">${c.players}人麻雀</span><span class="tag">${c.mode==='raw'?nfmt(c.start)+'持ち / '+nfmt(c.return)+'返し':'最終ポイント入力'}</span><span class="tag">1,000点 = ${nfmt(c.rate)}円</span><span class="tag">${c.chips?'チップ '+nfmt(c.chipRate)+'円/枚':'チップなし'}</span>${c.mode==='raw'?'<span class="tag">ウマ '+c.uma.map(v=>signed(v,0)).join(' / ')+'</span>':''}</div>`;
async function api(path,method='GET',data){
  const res=await fetch(path,{method,headers:data?{'Content-Type':'application/json'}:undefined,body:data?JSON.stringify(data):undefined});
  const result=await res.json();
  if(!res.ok)throw new Error(result.error||'通信エラー');
  return result;
}
function normalize(){
  if(!club())clubId=state.clubs[0]?.id??null;
  if(!sessions().some(s=>s.id===sessionId))sessionId=sessions()[0]?.id??null;
  if(!tables().some(t=>t.id===tableId))tableId=tables()[0]?.id??null;
  if(!rounds().some(r=>r.id===editId))editId=null;
}
async function refresh(){state=await api('/api/state');normalize();document.querySelector('#environment').textContent=state.environment==='preview'?'PREVIEW':state.environment==='local'?'LOCAL':'';render();}
function toast(message){clearTimeout(noticeTimer);document.querySelector('#notice').textContent=message;noticeTimer=setTimeout(()=>document.querySelector('#notice').textContent='',4000);}
function chooseClub(id){clubId=Number(id);sessionId=view==='entry'?sessions().find(s=>!s.closed)?.id??null:null;tableId=null;editId=null;lastDraftId=null;entryMode=null;normalize();render();}
function chooseSession(id){showAllRecords=true;sessionId=Number(id);tableId=null;editId=null;lastDraftId=null;entryMode=null;normalize();render();}
function chooseTable(id){tableId=Number(id);editId=null;lastDraftId=null;entryMode=null;render();}
function setView(v){
  if(v==='record')showAllRecords=true;
  if(v==='entry'){
    const current=sessions().find(s=>!s.closed)??openSessions()[0];
    if(!current){toast('開催中の会期がありません。設定から開始してください。');return;}
    clubId=current.club_id;sessionId=current.id;tableId=state.tables.find(t=>t.session_id===current.id&&!t.closed)?.id??null;
  }
  view=v;editId=null;lastDraftId=null;entryMode=null;normalize();render();
}
const options=(arr,value,label)=>arr.map(x=>`<option value="${x.id}"${selected(x.id,value)}>${esc(label(x))}</option>`).join('');
function clubPicker(){const cs=view==='entry'?state.clubs.filter(c=>openSessions().some(s=>s.club_id===c.id)):state.clubs;return cs.length?`<label>会<select id="club-picker">${options(cs,clubId,c=>c.name)}</select></label>`:'';}
function head(title,subtitle=''){return `<div class="page-head"><div><h1>${title}</h1>${subtitle?`<p class="muted">${subtitle}</p>`:''}</div>${clubPicker()}</div>`;}
function empty(title,message,action='manage',button='会・メンバーを設定'){return `<div class="panel empty"><h2>${title}</h2><p>${message}</p><button class="primary" data-view="${action}">${button}</button></div>`;}
function settings(c){
  return `<div class="fields config">
    <label>人数<select name="players"><option value="4"${selected(c.players,4)}>4人</option><option value="3"${selected(c.players,3)}>3人</option></select></label>
    <label>標準の入力方式<select name="mode"><option value="raw"${c.mode==='raw'?' selected':''}>終了時の素点</option><option value="direct"${c.mode==='direct'?' selected':''}>最終ポイント</option></select></label>
    <label>1,000点あたり（円）<input name="rate" type="number" min="0" max="100000" step="1" value="${c.rate}" required></label>
    <label>持ち点<input name="start" type="number" min="1000" max="100000" step="100" value="${c.start}" required></label>
    <label>返し点<input name="return" type="number" min="1000" max="100000" step="100" value="${c.return}" required></label>
    <label class="check"><input name="chips" type="checkbox"${checked(c.chips)}>チップあり</label>
    <label>チップ1枚（円）<input name="chipRate" type="number" min="0" max="100000" value="${c.chipRate}" required></label>
    <div class="field-wide"><div class="fields uma-fields">${umaFields(c.uma)}</div><p class="muted">順位点（ウマ）の合計は0。素点入力時のみオカ・ウマを加算します。</p></div>
  </div>`;
}
function umaFields(uma){return uma.map((v,i)=>`<label>${i+1}位 ウマ<input name="uma" type="number" min="-1000" max="1000" step="1" value="${v}" required></label>`).join('');}
function readConfig(f){
  const d=new FormData(f);
  return {players:Number(d.get('players')),mode:d.get('mode'),rate:Number(d.get('rate')),start:Number(d.get('start')),return:Number(d.get('return')),chips:d.has('chips'),chipRate:Number(d.get('chipRate')),uma:d.getAll('uma').map(Number)};
}
const errSlot=()=>'<p class="form-error" role="alert"></p>';
function renderManage(){
  return `${head('設定','会・開催回・ユーザーグループ・標準ルールを管理します。')}
  <section class="panel gap"><h2>全体設定</h2><form class="stack" data-form="global"><div class="fields"><label class="check"><input name="rankFrame" type="checkbox"${checked(state.settings.rankFrame)}>ランキングに赤枠を表示</label><label>赤枠の人数<input name="rankGroupSize" type="number" min="2" max="20" value="${state.settings.rankGroupSize}" required></label></div>${errSlot()}<div><button class="secondary">全体設定を保存</button></div></form></section>
  <div class="manage-grid gap"><section class="panel column"><h2>ユーザーグループ</h2>
    ${state.groups.length?state.groups.map(g=>`<div class="group-box"><h3>${esc(g.name)}</h3><div class="row">${state.members.filter(m=>m.group_id===g.id).map(m=>`<span class="member-chip">${esc(m.name)}</span>`).join('')||'<p class="muted">メンバー未登録</p>'}</div>
      <form data-form="member" data-id="${g.id}" class="stack gap"><label>メンバーを追加<input name="name" maxlength="80" placeholder="例：Aさん" required></label>${errSlot()}<button class="secondary">追加</button></form></div>`).join(''):'<p class="muted">最初にユーザーグループを作成してください。</p>'}
    <form data-form="group" class="stack"><label>新規グループ名<input name="name" maxlength="80" placeholder="例：麻雀仲間" required></label>${errSlot()}<button class="primary">グループを作成</button></form>
  </section>
  <section class="panel column"><h2>会の設定</h2>
    ${state.clubs.map(c=>`<details><summary>${esc(c.name)}</summary><p class="muted">グループ：${esc(byId(state.groups,c.group_id)?.name)}</p>${configTags(c.config)}<form class="stack gap" data-form="club-edit" data-id="${c.id}"><label>会の名前<input name="name" maxlength="80" value="${esc(c.name)}" required></label>${settings(c.config)}${errSlot()}<button class="secondary">標準ルールを保存</button><p class="muted">作成済みの開催回には反映されません。</p></form></details>`).join('')}
    ${state.groups.length?`<details${state.clubs.length?'':' open'}><summary>新しい会を作成</summary><form class="stack" data-form="club"><label>会の名前<input name="name" maxlength="80" placeholder="例：土曜麻雀会" required></label><label>ユーザーグループ<select name="groupId">${options(state.groups,0,g=>g.name)}</select></label>${settings(defaults())}${errSlot()}<button class="primary">会を作成</button></form></details>`:'<p class="muted">ユーザーグループを作成すると会を登録できます。</p>'}
  </section></div>
  <section class="panel gap"><h2>開催回の設定</h2>
  ${club()?`<h3>${esc(club().name)}</h3>
    ${sessions().map(s=>`<details class="gap"><summary>${esc(titleOf(s))} · ${esc(s.date)} ${s.closed?'（終了）':'（開催中）'}</summary>
    ${configTags(s.config)}
    <div class="row gap">${s.closed?`<button class="primary" data-session-reopen="${s.id}">会期を再開</button>`:`<button class="danger" data-session-close="${s.id}">会期を終了</button>`}</div>
    ${!s.closed?state.tables.filter(t=>t.session_id===s.id&&t.closed).map(t=>`<div class="row spread gap"><span>${esc(labelOf(t))} · 締め済</span><button class="secondary" data-table-reopen="${t.id}">卓を再開</button></div>`).join(''):''}
    ${!s.closed?`<form class="stack gap" data-form="session-edit" data-id="${s.id}"><label>開催日<input name="date" type="date" value="${esc(s.date)}" required></label><label>開催名（任意）<input name="title" maxlength="80" value="${esc(s.title)}"></label>${settings(s.config)}${errSlot()}<button class="secondary">開催情報を保存</button><p class="muted">半荘登録後はルールを変更できません。</p></form>`:'<p class="muted gap">再開すると記録の訂正ができます。</p>'}</details>`).join('')}
    ${sessions().some(s=>!s.closed)?'<p class="alert gap">開催中の会期があります。最後の卓を締めると会期が終了します。</p>':`<details class="gap" open><summary>＋ 新しい会期を開始</summary><form class="stack" data-form="session"><label>開催日<input type="date" name="date" value="${today()}" required></label><label>開催名（任意）<input name="title" maxlength="80" placeholder="例：忘年麻雀"></label>${settings(club().config)}${errSlot()}<button class="primary">会期を開始</button></form></details>`}`:'<p class="muted">会を作成してください。</p>'}</section>`;
}
function sessionPicker(){
  return `<section class="panel"><div class="panel-head"><h2>開催回</h2><span class="muted">${sessions().length}回</span></div>
  <div class="session-list">${sessions().map(s=>`<button class="session-item ${s.id===sessionId?'selected':''}" data-session="${s.id}">${esc(titleOf(s))}<span>${esc(s.date)} · ${s.closed?'終了':'開催中'}</span></button>`).join('')||'<p class="muted">開催記録がありません。</p>'}</div></section>`;
}
function tableTabs(){
  return `<div class="table-tabs">${tables().map(t=>`<button class="table-tab ${t.id===tableId&&(view!=='record'||!showAllRecords)?'active':''}" data-table="${t.id}">${esc(labelOf(t))}${t.closed?' · 締め済':''}</button>`).join('')}</div>`;
}
function sessionSummary(s){
  const activeRounds=state.rounds.filter(r=>!r.voided&&tables().some(t=>t.id===r.table_id));
  const rows=summarize(activeRounds,state.chips.filter(c=>c.session_id===s.id));
  return `<section class="panel"><div class="panel-head"><div><p class="eyebrow">${esc(s.date)}</p><h2>${esc(titleOf(s))} ${status(s)}</h2></div>${s.closed?'':'<button class="primary" data-view="entry">成績登録</button>'}</div>${configTags(s.config)}
    <div class="metrics"><div class="metric"><span>卓（未締め / 全体）</span><strong>${tables().filter(t=>!t.closed).length} / ${tables().length}</strong></div><div class="metric"><span>半荘</span><strong>${activeRounds.length}</strong></div><div class="metric"><span>参加者</span><strong>${rows.length}</strong></div></div>
    <div class="panel-head"><h3>開催回の成績</h3><button class="secondary" data-export="session">CSV</button></div>${summaryTable(rows)}
  </section>`;
}
function renderRecord(){
  if(!club())return head('成績参照')+empty('最初の会を作りましょう','設定から会と参加者を登録してください。');
  const s=session(),t=gameTable();
  return `${head('成績参照')}<div class="layout"><aside class="column">${sessionPicker()}</aside><div class="column">
  ${s?sessionSummary(s)+`<section class="panel"><div class="panel-head"><h2>卓別・半荘の記録</h2>${t?'<button class="secondary" data-export="rounds">CSV</button>':''}</div><div class="row"><button class="table-tab ${showAllRecords?'active':''}" data-all-tables>全卓</button></div>${tableTabs()}
  ${showAllRecords?tables().map(t=>`<div class="gap"><h3>${esc(labelOf(t))} · ${t.closed?'締め済':'記録受付中'}</h3>${state.rounds.filter(r=>r.table_id===t.id).reverse().map(roundCard).join('')||'<p class="muted">まだ記録がありません。</p>'}</div>`).join('')||'<p class="muted">卓がありません。</p>':t?`<p class="muted">${esc(labelOf(t))}　${t.closed?'締め済':'記録受付中'}</p>${rounds().length?[...rounds()].reverse().map(roundCard).join(''):'<p class="muted">まだ記録がありません。</p>'}`:'<p class="muted">卓がありません。</p>'}</section>`:'<section class="panel empty"><h2>開催記録がありません</h2><p>設定から会期を開始してください。</p><button class="primary" data-view="manage">設定</button></section>'}
  </div></div>`;
}
function chipForm(s){
  const rs=state.rounds.filter(r=>!r.voided&&tables().some(t=>t.id===r.table_id));
  const ids=[...new Set(rs.flatMap(r=>r.entries.map(e=>e.memberId)))];
  const values=state.chips.filter(c=>c.session_id===s.id);
  if(!s.config.chips||!ids.length)return '';
  return `<p class="muted">会期全体の各参加者のチップ増減累計を入力します（任意）。更新時は累計を上書き。合計0枚。</p><div class="fields">${ids.map(id=>`<label>${esc(memberName(id))}<input name="closing-chip" data-member="${id}" type="number" inputmode="decimal" step="1" min="-10000" max="10000" value="${values.find(c=>c.member_id===id)?.chips??''}" placeholder="0"></label>`).join('')}</div>`;
}
function renderEntry(){
  const s=session(),t=gameTable();
  if(!s||s.closed)return head('成績登録')+empty('開催中の会期がありません','設定から会期を開始してください。','manage','設定へ');
  return `${head('成績登録')}<div class="column"><section class="panel"><div class="panel-head"><div><p class="eyebrow">${esc(s.date)}</p><h2>${esc(titleOf(s))} ${status(s)}</h2></div><button class="secondary" data-view="record">成績参照</button></div>${configTags(s.config)}</section>
  <section class="panel"><div class="panel-head"><h2>卓を選択</h2><span class="muted">未締め ${tables().filter(t=>!t.closed).length}卓</span></div>${tableTabs()}
  <details${!t?' open':''}><summary>＋ 卓を追加</summary><form class="stack" data-form="table"><label>卓名（任意）<input name="label" maxlength="80" placeholder="例：A卓"></label>${errSlot()}<button class="secondary">卓を作成</button></form></details>
  ${t&&!t.closed?`<hr class="line">${entryForm(s,t)}`:t?'<p class="alert gap">この卓は締め済みです。登録できません。</p>':''}
  </section>
  ${t?`<section class="panel"><div class="panel-head"><h2>${esc(labelOf(t))}の記録</h2><button class="secondary" data-export="rounds">CSV</button></div>${rounds().length?[...rounds()].reverse().map(roundCard).join(''):'<p class="muted">まだ記録がありません。</p>'}</section>`:''}
  ${s.config.chips?`<section class="panel"><h2>会期のチップまとめ入力</h2><form class="stack" data-form="session-chips">${chipForm(s)||'<p class="muted">半荘を登録すると入力できます。</p>'}${errSlot()}<button class="secondary">チップを保存</button></form></section>`:''}
  ${t&&!t.closed?`<section class="panel"><h2>卓を締める</h2><form class="stack" data-form="close"><p class="alert">締めるとこの卓への登録・訂正はできません。最後の卓であれば会期も終了します。チップを使用する場合は先に会期のチップを保存してください。</p>${errSlot()}<button class="danger">${esc(labelOf(t))}を締める</button></form></section>`:''}
  </div>`;
}
function entryForm(s,t){
  if(members().length<s.config.players) return `<p class="alert">${s.config.players}人以上のメンバーが必要です。</p><button class="link" data-view="manage">メンバーを追加 →</button>`;
  const target=byId(rounds(),editId);
  const previous=[...rounds()].reverse().find(r=>!r.voided);
  const source=target?.entries??previous?.entries??[];
  const count=s.config.players,mode=entryMode??target?.mode??s.config.mode,chips=false;
  const rows=Array.from({length:count},(_,i)=>`<div class="score-input ${chips?'chipped':''}"><span class="seat">${'ABCD'[i]}</span><label><span>参加者</span><select name="member" required><option value="">選択</option>${options(members(),source[i]?.memberId,m=>m.name)}</select></label><label><span>${mode==='raw'?'素点':'最終PT'}</span><input name="score" aria-label="${'ABCD'[i]}の点数" type="number" inputmode="decimal" step="${mode==='raw'?'1':'0.001'}" min="-1000000" max="1000000" value="${target?target.entries[i].score:''}" placeholder="${mode==='raw'?'25000':'0.0'}" required></label>${chips?`<label><span>チップ増減</span><input name="chip" type="number" inputmode="decimal" step="1" min="-10000" max="10000" value="${target?target.entries[i].chips:''}" placeholder="任意"></label>`:''}</div>`).join('');
  return `<form data-form="round" class="stack" id="round-form"><div class="panel-head"><h3>${target?`第${target.number}半荘の訂正`:`第${(rounds().at(-1)?.number??0)+1}半荘を入力`}</h3>${target?'<button class="secondary" type="button" data-cancel-edit>取消</button>':''}</div>
    <label>入力方式<select id="round-mode"><option value="raw"${mode==='raw'?' selected':''}>終了時の素点</option><option value="direct"${mode==='direct'?' selected':''}>最終ポイント</option></select></label>
    <p class="muted">${mode==='raw'?'終了時の素点を入力。合計 '+nfmt(s.config.start*count)+'点。 同点時は入力順で順位決定。':'オカ・ウマ調整済みのポイントを入力。合計0。'}</p>
    ${rows}
    <div class="live" id="live">入力すると自動計算結果が表示されます。</div>${errSlot()}
    <button class="primary wide" type="submit">${target?'訂正を保存':'半荘を保存'}</button></form>`;
}
function getEntries(form){
  const d=new FormData(form),ids=d.getAll('member'),scores=d.getAll('score'),chips=d.getAll('chip');
  return ids.map((id,i)=>({memberId:Number(id),score:scores[i]===''?null:Number(scores[i]),chips:chips.length?Number(chips[i]||0):0}));
}
function resultTable(entries,config){
  return `<div class="table-scroll"><table><thead><tr><th>順位</th><th>参加者</th><th class="num">${config.mode==='raw'?'素点':'入力PT'}</th><th class="num">成績PT</th><th class="num">換算額</th></tr></thead><tbody>${[...entries].sort((a,b)=>a.rank-b.rank).map(e=>`<tr><td><span class="rank ${e.rank===1?'first':''}">${e.rank}</span></td><td class="name">${esc(memberName(e.memberId))}</td><td class="num">${nfmt(e.score)}</td><td class="num">${num(e.points)}</td><td class="num">${num(e.totalValue,3,'円')}</td></tr>`).join('')}</tbody></table></div>`;
}
function roundCard(r){
  const editable=view==='entry'&&!session().closed&&!gameTable().closed;
  return `<article class="round-card ${r.voided?'voided':''}"><div class="round-head"><b>第${r.number}半荘 ${r.voided?'<span class="tag">取消済</span>':''}</b><div class="round-actions"><button class="secondary" data-history="${r.id}">履歴</button>${editable?(!r.voided?`<button class="secondary" data-edit="${r.id}">訂正</button><button class="danger" data-void="${r.id}">取消</button>`:`<button class="secondary" data-restore="${r.id}">復元</button>`):''}</div></div>${resultTable(r.entries,{...session().config,mode:r.mode})}</article>`;
}
function updateLive(){
  const form=document.querySelector('#round-form'),out=document.querySelector('#live');
  if(!form||!out)return;
  const entries=getEntries(form),c={...session().config,mode:document.querySelector('#round-mode').value};
  const total=entries.reduce((a,e)=>a+(e.score??0),0),target=c.mode==='raw'?c.start*c.players:0;
  const summary=`<div class="row spread"><span class="small">点数合計 <strong>${nfmt(total)} / ${nfmt(target)}</strong></span><span class="${Math.abs(total-target)<1e-6?'good':'muted'}">${Math.abs(total-target)<1e-6?'一致':'差 '+signed(total-target)}</span></div>`;
  if(entries.some(e=>e.memberId===0||e.score===null)){out.innerHTML=summary;return;}
  try{const result=calculate(c,entries);out.innerHTML=summary+resultTable(result,c);}
  catch(e){out.innerHTML=summary+`<p class="error">${esc(e.message)}</p>`;}
}
function applicableRounds(){
  const ss=scope==='all'?sessions():session()?[session()]:[];
  const ids=new Set(state.tables.filter(t=>ss.some(s=>s.id===t.session_id)).map(t=>t.id));
  return state.rounds.filter(r=>!r.voided&&ids.has(r.table_id));
}
function summarize(rs,adjustments=[]){
  const map=new Map();
  for(const r of rs)for(const e of r.entries){
    if(!map.has(e.memberId))map.set(e.memberId,{memberId:e.memberId,count:0,first:0,rank:0,points:0,chips:0,value:0});
    const a=map.get(e.memberId);a.count++;a.first+=e.rank===1?1:0;a.rank+=e.rank;a.points+=e.points;a.chips+=e.chips;a.value+=e.totalValue;
  }
  for(const e of adjustments){
    if(!map.has(e.member_id))map.set(e.member_id,{memberId:e.member_id,count:0,first:0,rank:0,points:0,chips:0,value:0});
    const a=map.get(e.member_id),c=byId(state.sessions,e.session_id).config;a.chips+=e.chips;a.value+=e.chips*c.chipRate;
  }
  return [...map.values()].sort((a,b)=>b.points-a.points||a.memberId-b.memberId);
}
function applicableChips(){const ids=new Set((scope==='all'?sessions():session()?[session()]:[]).map(s=>s.id));return state.chips.filter(c=>ids.has(c.session_id));}
function rankClass(i,n){
  if(!state.settings.rankFrame)return '';
  const size=state.settings.rankGroupSize;
  return 'rank-frame'+(i%size===0?' frame-top':'')+(i%size===size-1||i===n-1?' frame-bottom':'');
}
function summaryTable(rows){
  return rows.length?`<div class="table-scroll"><table><thead><tr><th>順位</th><th>参加者</th><th class="num">半荘数</th><th class="num">平均順位</th><th class="num">トップ率</th><th class="num">成績PT</th><th class="num">チップ増減</th><th class="num">換算額合計</th></tr></thead><tbody>${rows.map((r,i)=>`<tr class="${rankClass(i,rows.length)}"><td>${i+1}</td><td class="name">${esc(memberName(r.memberId))}</td><td class="num">${r.count}</td><td class="num">${r.count?(r.rank/r.count).toFixed(2):'—'}</td><td class="num">${r.count?(r.first/r.count*100).toFixed(1)+'%':'—'}</td><td class="num">${num(r.points)}</td><td class="num">${num(r.chips,0)}</td><td class="num">${num(r.value,3,'円')}</td></tr>`).join('')}</tbody></table></div><p class="summary-note">成績PT順。換算額は各開催回の設定を使用し、チップまとめ入力も合算。取消済み記録は除外。</p>`:'<p class="muted">集計対象の半荘がありません。</p>';
}
function renderRanking(){
  if(!club())return head('STATS')+empty('会が未登録です','設定から会と参加者を登録してください。');
  const rs=applicableRounds(),rows=summarize(rs,applicableChips());
  return `${head('STATS','開催回別・全期間の成績を集計します。')}<div class="column"><section class="panel"><div class="fields"><label>集計対象<select id="scope"><option value="session"${scope==='session'?' selected':''}>開催回別</option><option value="all"${scope==='all'?' selected':''}>会の全期間</option></select></label>${scope==='session'? `<label>開催回<select id="rank-session">${options(sessions(),sessionId,s=>titleOf(s)+'　'+s.date)}</select></label>`:''}</div><div class="metrics"><div class="metric"><span>半荘</span><strong>${rs.length}</strong></div><div class="metric"><span>参加者</span><strong>${rows.length}</strong></div><div class="metric"><span>成績PT合計</span><strong>${nfmt(rows.reduce((a,r)=>a+r.points,0))}</strong></div></div></section>
  <section class="panel"><div class="panel-head"><h2>総合成績</h2><button class="secondary" data-export="summary">CSVを出力</button></div>${summaryTable(rows)}</section></div>`;
}
function render(){
  if(view==='entry'&&(!session()||session().closed))view='record';
  document.querySelectorAll('.nav button').forEach(b=>{b.classList.toggle('active',b.dataset.view===view);b.setAttribute('aria-current',b.dataset.view===view?'page':'false');});
  const entryTab=document.querySelector('.nav button[data-view=entry]');entryTab.disabled=!openSessions().length;entryTab.title=entryTab.disabled?'開催中の会期がありません':'';
  app.innerHTML=view==='manage'?renderManage():view==='ranking'?renderRanking():view==='entry'?renderEntry():renderRecord();
  updateLive();
}
const requestId=()=>globalThis.crypto?.randomUUID?.()??Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2);
document.addEventListener('submit',async e=>{
  const f=e.target;if(!f.dataset.form)return;e.preventDefault();if(busy)return;
  busy=true;const buttons=f.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);const err=f.querySelector('.form-error');err.textContent='';
  const d=new FormData(f),kind=f.dataset.form,id=Number(f.dataset.id);
  try{
    let result;
    if(kind==='global')result=await api('/api/settings','PUT',{rankFrame:d.has('rankFrame'),rankGroupSize:Number(d.get('rankGroupSize'))});
    if(kind==='group')result=await api('/api/groups','POST',{name:d.get('name')});
    if(kind==='member')result=await api('/api/members','POST',{name:d.get('name'),groupId:id});
    if(kind==='club'){
      result=await api('/api/clubs','POST',{name:d.get('name'),groupId:Number(d.get('groupId')),config:readConfig(f)});clubId=result.id;sessionId=null;tableId=null;
    }
    if(kind==='club-edit')result=await api('/api/clubs/'+id,'PUT',{name:d.get('name'),config:readConfig(f)});
    if(kind==='session'){
      result=await api('/api/sessions','POST',{clubId,date:d.get('date'),title:d.get('title'),config:readConfig(f)});sessionId=result.id;tableId=null;
    }
    if(kind==='session-edit')result=await api('/api/sessions/'+id,'PUT',{date:d.get('date'),title:d.get('title'),config:readConfig(f)});
    if(kind==='table'){result=await api('/api/tables','POST',{sessionId,label:d.get('label')});tableId=result.id;}
    if(kind==='round'){
      const entries=getEntries(f),mode=document.querySelector('#round-mode').value;calculate({...session().config,mode},entries);
      if(editId){const r=byId(rounds(),editId);result=await api('/api/rounds/'+r.id,'PUT',{entries,mode,version:r.version});}
      else{lastDraftId??=requestId();result=await api('/api/rounds','POST',{tableId,entries,mode,requestId:lastDraftId});}
      editId=null;entryMode=null;
    }
    if(kind==='session-chips'||kind==='close'){
      const chips=[...f.querySelectorAll('[name=closing-chip]')].filter(el=>el.value!=='').map(el=>({memberId:Number(el.dataset.member),chips:Number(el.value)}));
      if(kind==='session-chips')result=await api('/api/sessions/'+sessionId+'/chips','POST',{chips});
      if(kind==='close'){
        if(!confirm(tables().filter(t=>!t.closed).length===1?'最後の卓を締め、会期を終了しますか？':'この卓を締めますか？'))return;
        result=await api('/api/tables/'+tableId+'/close','POST',{});
        if(result.sessionClosed){view='record';}else tableId=tables().find(t=>!t.closed&&t.id!==tableId)?.id??tableId;
      }
    }
    await refresh();lastDraftId=null;toast(result?.sessionClosed?'会期が終了しました':'保存しました');
  }catch(error){err.textContent=error.message;toast(error.message);}
  finally{busy=false;buttons.forEach(b=>b.disabled=false);}
});
document.addEventListener('change',e=>{
  const el=e.target;
  if(el.id==='club-picker')chooseClub(el.value);
  if(el.id==='rank-session'){chooseSession(el.value);}
  if(el.id==='scope'){scope=el.value;render();}
  if(el.id==='round-mode'){
    const form=document.querySelector('#round-form'),d=new FormData(form),ids=d.getAll('member'),chips=d.getAll('chip');
    entryMode=el.value;render();
    document.querySelectorAll('#round-form [name=member]').forEach((x,i)=>x.value=ids[i]);
    document.querySelectorAll('#round-form [name=score]').forEach(x=>x.value='');
    document.querySelectorAll('#round-form [name=chip]').forEach((x,i)=>x.value=chips[i]??'');
    updateLive();
  }
  if(el.name==='players'&&el.closest('.config')){
    const config=el.closest('.config'),initial=defaults(Number(el.value));
    config.querySelector('[name=start]').value=initial.start;config.querySelector('[name=return]').value=initial.return;
    config.querySelector('.uma-fields').innerHTML=umaFields(initial.uma);
  }
  if(el.closest('#round-form'))updateLive();
});
document.addEventListener('input',e=>{if(e.target.closest('#round-form'))updateLive();});
function csv(rows){
  const cell=v=>{let s=String(v??'');if(typeof v==='string'&&/^[=+\-@\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  const blob=new Blob(['\uFEFF'+rows.map(r=>r.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8;'});
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='mahjong-'+today()+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function exportRounds(){
  const rows=[['会','開催回','開催日','卓','半荘','状態','入力方式','参加者','入力点','順位','成績PT','点数換算額（円）']];
  const subset=view==='record'&&showAllRecords?state.rounds.filter(r=>tables().some(t=>t.id===r.table_id)):rounds();
  for(const r of subset)for(const e of r.entries)rows.push([club().name,session().number,session().date,byId(state.tables,r.table_id).number,r.number,r.voided?'取消':'有効',r.mode==='raw'?'素点':'最終PT',memberName(e.memberId),e.score,e.rank,e.points,e.totalValue]);
  csv(rows);
}
function exportSummary(isSession=false){
  csv([['参加者','半荘数','平均順位','トップ率','成績PT','チップ増減','換算額（円）'],...summarize(isSession?state.rounds.filter(r=>!r.voided&&tables().some(t=>t.id===r.table_id)):applicableRounds(),isSession?state.chips.filter(c=>c.session_id===sessionId):applicableChips()).map(r=>[memberName(r.memberId),r.count,(r.rank/r.count).toFixed(3),(r.first/r.count*100).toFixed(2)+'%',r.points,r.chips,r.value])]);
}
async function showHistory(id){
  const rs=await api('/api/rounds/'+id+'/history'),r=byId(state.rounds,id);
  const labels={create:'登録',edit:'訂正',void:'取消',restore:'復元'};
  document.querySelector('#history-content').innerHTML=`<h2>第${r.number}半荘の変更履歴</h2>${rs.map(h=>`<div class="round-card"><h3>v${h.version} · ${labels[h.action]} <span class="muted">${esc(h.created_at)} UTC</span></h3><div class="table-scroll"><table><thead><tr><th>参加者</th><th class="num">入力点</th></tr></thead><tbody>${h.payload.entries.map(e=>`<tr><td>${esc(memberName(e.memberId))}</td><td class="num">${nfmt(e.score)}</td></tr>`).join('')}</tbody></table></div></div>`).join('')}`;
  document.querySelector('#history-dialog').showModal();
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b||busy)return;
  if(b.dataset.view)setView(b.dataset.view);
  if(b.dataset.session)chooseSession(b.dataset.session);
  if(b.dataset.table){showAllRecords=false;chooseTable(b.dataset.table);}
  if(b.hasAttribute('data-all-tables')){showAllRecords=true;render();}
  if(b.dataset.edit){editId=Number(b.dataset.edit);entryMode=null;render();document.querySelector('#round-form')?.scrollIntoView({block:'start'});}
  if(b.hasAttribute('data-cancel-edit')){editId=null;entryMode=null;render();}
  if(b.dataset.export==='rounds')exportRounds();
  if(b.dataset.export==='summary')exportSummary();
  if(b.dataset.export==='session')exportSummary(true);
  try{
    if(b.id==='refresh'){await refresh();toast('最新の記録に更新しました');}
    if(b.dataset.history)await showHistory(Number(b.dataset.history));
    const life=b.dataset.sessionClose?['sessions',b.dataset.sessionClose,'close','すべての卓と会期を終了しますか？']:b.dataset.sessionReopen?['sessions',b.dataset.sessionReopen,'reopen','会期とすべての卓を再開しますか？']:b.dataset.tableReopen?['tables',b.dataset.tableReopen,'reopen','この卓を再開しますか？']:null;
    if(life){
      if(!confirm(life[3]))return;
      busy=true;b.disabled=true;
      await api('/api/'+life[0]+'/'+life[1]+'/'+life[2],'POST',{});
      await refresh();toast('状態を変更しました');
    }
    const action=b.dataset.void?'void':b.dataset.restore?'restore':null;
    if(action){
      const r=byId(rounds(),b.dataset.void??b.dataset.restore);
      if(!confirm(`第${r.number}半荘を${action==='void'?'取り消し':'復元'}しますか？ 履歴は残ります。`))return;
      busy=true;b.disabled=true;
      await api('/api/rounds/'+r.id+'/'+action,'POST',{version:r.version});editId=null;await refresh();toast('変更を保存しました');
    }
  }catch(error){toast(error.message);}finally{busy=false;b.disabled=false;}
});
setInterval(()=>{if(view==='record'&&!busy&&document.visibilityState==='visible'&&!document.querySelector('dialog[open]'))refresh().catch(()=>{});},15000);
refresh().catch(e=>{app.textContent='読み込みに失敗しました。更新してください。 '+e.message;});
