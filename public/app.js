import {defaults,calculate} from '/scoring.mjs';

const app=document.querySelector('#app');
let recordDetailsOpen=false,showAllRecords=true,rankSort='points',rankYear=String(new Date().getFullYear()),statsMember=null,statsSessionId=null;
let state={groups:[],members:[],clubs:[],sessions:[],tables:[],rounds:[],chips:[],settings:{rankFrame:true,rankGroupSize:4}};
let view='record',clubId=null,sessionId=null,tableId=null,editId=null,scope='all',busy=false,lastDraftId=null,noticeTimer,entryMode=null;
// Selection preferences belong to this device, not to the shared score database.
const preferenceCache=new Map();
function preference(key){if(preferenceCache.has(key))return preferenceCache.get(key);try{return globalThis.localStorage?.getItem('otsuki:entry:'+key)??null;}catch{return null;}}
function remember(key,value){preferenceCache.set(key,String(value));try{globalThis.localStorage?.setItem('otsuki:entry:'+key,String(value));}catch{}}
const preferredMode=()=>preference('mode')==='raw'?'raw':'direct';
function preferredTable(sid){
  const available=state.tables.filter(t=>t.session_id===sid);
  return byId(available,preference('table:'+sid))??available.find(t=>!t.closed)??available[0]??null;
}
const rememberTable=()=>{if(view==='entry'&&sessionId&&tableId)remember('table:'+sessionId,tableId);};
const byId=(arr,id)=>arr.find(x=>x.id===Number(id));
const club=()=>byId(state.clubs,clubId);
const session=()=>byId(state.sessions,sessionId);
const gameTable=()=>byId(state.tables,tableId);
const memberName=id=>byId(state.members,id)?.name??'不明';
const memberNo=id=>byId(state.members,id)?.member_no??'----';
const memberLabel=m=>m.member_no+' '+m.name;
const latestFirst=(a,b)=>b.date.localeCompare(a.date)||b.number-a.number||b.id-a.id;
const sessions=()=>state.sessions.filter(s=>s.club_id===clubId).sort(latestFirst);
const preferredSession=ss=>ss.find(s=>!s.closed)??ss[0]??null;
const tables=()=>state.tables.filter(t=>t.session_id===sessionId);
const rounds=()=>state.rounds.filter(r=>r.table_id===tableId).sort((a,b)=>a.number-b.number);
const counted=r=>!r.voided&&(!r.review_reason||r.confirmed_at);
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
const statusText=s=>s.settled_at?'精算締め完了':s.closed?'スコア締め・精算待ち':'開催中';
const status=s=>`<span class="tag ${s.settled_at?'closed':s.closed?'settling':'opened'}">${statusText(s)}</span>`;
const gameTypeLabel=t=>({east:'東風戦','east-south':'東南戦',unspecified:'未指定'}[t.game_type]??'未指定');
const tableRate=(s,t)=>t?.rate_override??s.config.rate;
const groupRules=()=>byId(state.groups,club()?.group_id);
function tableLetter(number){
  let n=number,letters='';
  while(n>0){n--;letters=String.fromCharCode(65+n%26)+letters;n=Math.floor(n/26);}
  return letters||'A';
}
const labelOf=t=>t.label?.trim()||tableLetter(t.number)+'卓';
function nextTableLabel(){
  const used=new Set(tables().map(labelOf));
  for(let n=1;;n++){const label=tableLetter(n)+'卓';if(!used.has(label))return label;}
}
const configTags=c=>`<div class="tags"><span class="tag">${c.players}人麻雀</span><span class="tag">${c.mode==='raw'?nfmt(c.start)+'持ち / '+nfmt(c.return)+'返し':'最終ポイント入力'}</span><span class="tag">1,000点 = ${nfmt(c.rate)}円</span><span class="tag">${c.chips?'チップ '+nfmt(c.chipRate)+'円/枚':'チップなし'}</span>${c.mode==='raw'?'<span class="tag">ウマ '+c.uma.map(v=>signed(v,0)).join(' / ')+'</span>':''}</div>`;
async function api(path,method='GET',data){
  const res=await fetch(path,{method,headers:data?{'Content-Type':'application/json'}:undefined,body:data?JSON.stringify(data):undefined});
  const result=await res.json();
  if(!res.ok)throw new Error(result.error||'通信エラー');
  return result;
}
function normalize(){
  if(!club())clubId=preferredSession([...state.sessions].sort(latestFirst))?.club_id??state.clubs[0]?.id??null;
  const ss=sessions();
  if(view==='record'){
    const next=preferredSession(ss)?.id??null;
    if(next!==sessionId){recordDetailsOpen=false;showAllRecords=true;}
    sessionId=next;
  }
  else if(view==='ranking'){
    if(!ss.some(s=>s.id===statsSessionId))statsSessionId=preferredSession(ss)?.id??null;
    sessionId=statsSessionId;
  }else if(view==='entry')sessionId=ss.find(s=>!s.closed)?.id??null;
  else if(!ss.some(s=>s.id===sessionId))sessionId=preferredSession(ss)?.id??null;
  if(!tables().some(t=>t.id===tableId))tableId=view==='entry'?preferredTable(sessionId)?.id??null:tables()[0]?.id??null;
  rememberTable();
  if(!rounds().some(r=>r.id===editId))editId=null;
}
async function refresh(){state=await api('/api/state');normalize();document.querySelector('#environment').textContent=state.environment==='preview'?'PREVIEW':state.environment==='local'?'LOCAL':'';render();}
function toast(message){clearTimeout(noticeTimer);document.querySelector('#notice').textContent=message;noticeTimer=setTimeout(()=>document.querySelector('#notice').textContent='',4000);}
function chooseClub(id){clubId=Number(id);sessionId=null;tableId=null;editId=null;lastDraftId=null;entryMode=null;showAllRecords=true;normalize();render();}
function chooseSession(id){if(view!=='ranking')return;showAllRecords=true;scope='session';statsSessionId=Number(id);tableId=null;editId=null;lastDraftId=null;entryMode=null;normalize();render();}
function chooseTable(id){tableId=Number(id);rememberTable();editId=null;lastDraftId=null;entryMode=null;render();}
function setView(v){
  if(v==='record'){
    showAllRecords=true;recordDetailsOpen=false;
    if(!sessions().some(s=>!s.closed)&&openSessions().length)clubId=[...openSessions()].sort(latestFirst)[0].club_id;
  }
  if(v==='entry'){
    const current=sessions().find(s=>!s.closed)??openSessions()[0];
    if(!current){toast('開催中の会期がありません。設定から開始してください。');return;}
    clubId=current.club_id;sessionId=current.id;tableId=preferredTable(current.id)?.id??null;
  }
  view=v;editId=null;lastDraftId=null;entryMode=null;normalize();render();
  if(v==='record')refresh().catch(()=>{});
}
const options=(arr,value,label)=>arr.map(x=>`<option value="${x.id}"${selected(x.id,value)}>${esc(label(x))}</option>`).join('');
function clubPicker(){const cs=view==='entry'?state.clubs.filter(c=>openSessions().some(s=>s.club_id===c.id)):state.clubs;return cs.length&&(view!=='record'||cs.length>1)?`<label>会<select id="club-picker">${options(cs,clubId,c=>c.name)}</select></label>`:'';}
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
function tableOptionsForm(t={}){
  return `<div class="fields"><label>対局形式<select name="gameType"><option value="unspecified"${!t.game_type||t.game_type==='unspecified'?' selected':''}>未指定</option><option value="east"${t.game_type==='east'?' selected':''}>東風戦</option><option value="east-south"${t.game_type==='east-south'?' selected':''}>東南戦</option></select></label><label>卓の点数レート（1,000点あたり・円）<input name="rateOverride" type="number" min="0" max="100000" step="1" value="${t.rate_override??''}" placeholder="会期標準"></label></div><p class="muted">卓の全員が合意した場合だけ変更。空欄なら会期の標準レートです。</p>`;
}
function tableOptionsData(d){const raw=d.get('rateOverride');return {gameType:d.get('gameType')??'unspecified',rateOverride:raw==null||raw===''?null:Number(raw)};}
function viewRules(){
  const g=groupRules();if(!g?.rules_text)return '';
  return `<details class="gap"><summary>会則：${esc(g.rules_title||'会のルール')}</summary><p class="muted">記録システムではチップレートは会期共通。卓の点数レートと対局形式のみ個別設定できます。</p><div class="rules-text">${esc(g.rules_text)}</div></details>`;
}
function deleteBtn(kind,id,name,version=''){
  return `<button type="button" class="danger compact" data-delete="${kind}" data-delete-id="${id}" data-delete-name="${esc(name)}" data-delete-version="${version}">削除</button>`;
}
const errSlot=()=>'<p class="form-error" role="alert"></p>';
function renderManage(){
  return `${head('設定','会・開催回・ユーザーグループ・標準ルールを管理します。')}
  <section class="panel gap"><h2>全体設定</h2><form class="stack" data-form="global"><div class="fields"><label class="check"><input name="rankFrame" type="checkbox"${checked(state.settings.rankFrame)}>ランキングに赤枠を表示</label><label>赤枠の人数<input name="rankGroupSize" type="number" min="2" max="20" value="${state.settings.rankGroupSize}" required></label></div>${errSlot()}<div><button class="secondary">全体設定を保存</button></div></form></section>
  <div class="manage-grid gap"><section class="panel column"><h2>ユーザーグループ</h2>
    ${state.groups.length?state.groups.map(g=>`<div class="group-box"><div class="panel-head"><h3>${esc(g.name)}</h3>${state.clubs.some(c=>c.group_id===g.id&&state.sessions.some(s=>s.club_id===c.id&&s.settled_at))?'':deleteBtn('groups',g.id,g.name)}</div><div class="member-list">${state.members.filter(m=>m.group_id===g.id).map(m=>`<div class="member-row"><span class="member-number">${esc(m.member_no)}</span><strong>${esc(m.name)} ${m.inactive?'<span class="tag closed">無効</span>':''}</strong><div class="row"><button class="secondary compact" data-member-state="${m.id}" data-inactive="${m.inactive?'false':'true'}">${m.inactive?'有効化':'無効化'}</button>${deleteBtn('members',m.id,memberLabel(m))}</div></div>`).join('')||'<p class="muted">メンバー未登録</p>'}</div>
      <form data-form="member" data-id="${g.id}" class="stack gap"><label>メンバーを追加<input name="name" maxlength="80" placeholder="例：Aさん" required></label><label>会員番号（空欄で自動採番）<input name="memberNo" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="0033"></label>${errSlot()}<button class="secondary">追加</button></form><details class="gap"><summary>名簿を一括登録</summary><form class="stack" data-form="roster-import" data-id="${g.id}"><label>名簿JSONファイル<input type="file" name="file" accept=".json,application/json" required></label><p class="muted">会員番号と氏名を照合し、確認後に登録します。</p>${errSlot()}<button class="secondary">内容を確認して取込</button></form></details>
    <details class="gap"><summary>会則を編集</summary><form data-form="group-rules" data-id="${g.id}" class="stack"><label>グループ名<input name="name" maxlength="80" value="${esc(g.name)}" required></label><label>会則名<input name="rulesTitle" maxlength="100" value="${esc(g.rules_title||'')}"></label><label>会則本文<textarea name="rulesText" rows="14" maxlength="20000">${esc(g.rules_text||'')}</textarea></label>${errSlot()}<button class="secondary">会則を保存</button><button class="secondary" type="button" data-apply-rules="${g.id}">2025/6/28版の会則を設定</button></form></details></div>`).join(''):'<p class="muted">最初にユーザーグループを作成してください。</p>'}
    <form data-form="group" class="stack"><label>新規グループ名<input name="name" maxlength="80" placeholder="例：麻雀仲間" required></label>${errSlot()}<button class="primary">グループを作成</button></form>
  </section>
  <section class="panel column"><h2>会の設定</h2>
    ${state.clubs.map(c=>`<details><summary>${esc(c.name)}</summary><p class="muted">グループ：${esc(byId(state.groups,c.group_id)?.name)}</p>${configTags(c.config)}<form class="stack gap" data-form="club-edit" data-id="${c.id}"><label>会の名前<input name="name" maxlength="80" value="${esc(c.name)}" required></label>${settings(c.config)}${errSlot()}<button class="secondary">標準ルールを保存</button><p class="muted">作成済みの開催回には反映されません。</p></form><div class="gap">${state.sessions.some(s=>s.club_id===c.id&&s.settled_at)?'':deleteBtn('clubs',c.id,c.name)}</div></details>`).join('')}
    ${state.groups.length?`<details${state.clubs.length?'':' open'}><summary>新しい会を作成</summary><form class="stack" data-form="club"><label>会の名前<input name="name" maxlength="80" placeholder="例：土曜麻雀会" required></label><label>ユーザーグループ<select name="groupId">${options(state.groups,0,g=>g.name)}</select></label>${settings(defaults())}${errSlot()}<button class="primary">会を作成</button></form></details>`:'<p class="muted">ユーザーグループを作成すると会を登録できます。</p>'}
  </section></div>
  <section class="panel gap"><h2>開催回の設定</h2>
  ${club()?`<h3>${esc(club().name)}</h3>
    ${sessions().map(s=>`<details class="gap"><summary>${esc(titleOf(s))} · ${esc(s.date)} ${status(s)}</summary>
    ${configTags(s.config)}
    <div class="row gap">${s.settled_at?'':s.closed?`<button class="secondary" data-session-reopen="${s.id}">スコア締め解除</button>`:`<button class="danger" data-session-close="${s.id}" ${state.tables.some(t=>t.session_id===s.id&&!t.closed)?'disabled':''}>スコア締め</button>`}${s.settled_at?'':deleteBtn('sessions',s.id,titleOf(s))}</div>
    ${state.tables.filter(t=>t.session_id===s.id).map(t=>`<div class="row spread gap"><span>${esc(labelOf(t))} · ${t.closed?'締め済':'受付中'}</span><div class="row">${!s.closed&&t.closed?`<button class="secondary compact" data-table-reopen="${t.id}">卓を再開</button>`:''}${s.closed||t.closed?'':deleteBtn('tables',t.id,labelOf(t))}</div></div>${!s.closed&&!t.closed?`<details class="gap"><summary>卓の設定</summary><form class="stack" data-form="table-edit" data-id="${t.id}"><label>卓名<input name="label" maxlength="80" value="${esc(labelOf(t))}"></label>${tableOptionsForm(t)}${errSlot()}<button class="secondary">卓の設定を保存</button></form></details>`:''}`).join('')}
    ${!s.closed?`<form class="stack gap" data-form="session-edit" data-id="${s.id}"><label>開催日<input name="date" type="date" value="${esc(s.date)}" required></label><label>開催名（任意）<input name="title" maxlength="80" value="${esc(s.title)}"></label>${settings(s.config)}${errSlot()}<button class="secondary">開催情報を保存</button><p class="muted">半荘登録後はルールを変更できません。</p></form>`:s.settled_at?'<p class="muted gap">精算締め済み。修正・再開・削除はできません。</p>':'<p class="muted gap">スコア締め解除で記録を訂正できます。</p>'}${historicalConfirmForm(s)}${s.closed&&!s.settled_at&&s.id!==preferredSession(sessions())?.id?settlementPanel(s,true):''}</details>`).join('')}
    ${sessions().some(s=>!s.closed)?'<p class="alert gap">開催中の会期があります。最後の卓を締めるとスコア締めになります。</p>':`<details class="gap" open><summary>＋ 新しい会期を開始</summary><form class="stack" data-form="session"><label>開催日<input type="date" name="date" value="${today()}" required></label><label>開催名（任意）<input name="title" maxlength="80" placeholder="例：忘年麻雀"></label>${settings(club().config)}${errSlot()}<button class="primary">会期を開始</button></form></details>`}`:'<p class="muted">会を作成してください。</p>'}</section>
  ${club()?`<section class="panel gap"><h2>過去成績の移行</h2><form class="stack" data-form="history-import"><p class="muted">対象：${esc(club().name)}。名簿取込後、変換済みの過去成績JSONを選びます。要確認半荘は原本の数値で保存し、訂正まで集計対象外です。</p><label>成績JSONファイル<input type="file" name="file" accept=".json,application/json" required></label>${errSlot()}<button class="secondary">内容を確認して取込</button></form></section>`:''}`;
}
function historicalConfirmForm(s){
  const ts=new Set(state.tables.filter(t=>t.session_id===s.id).map(t=>t.id));
  const pending=state.rounds.filter(r=>ts.has(r.table_id)&&!r.voided&&r.source_ref&&r.review_reason&&!r.confirmed_at);
  if(!s.closed||s.settled_at||!pending.length)return '';
  const total=pending.flatMap(r=>r.entries).reduce((a,e)=>a+Math.round(e.score*1000),0);
  return `<details class="gap"><summary>要確認原本の累計PTを確定（${pending.length}件）</summary><form class="stack" data-form="history-confirm" data-id="${s.id}"><p class="alert">原本の参加者別累計が正しいと確認できた場合のみ確定します。半荘ごとの順位・平均PT・半荘数は推定せず、累計PTと換算額だけに反映します。</p><p class="muted">対象記録の合計PT：${nfmt(total/1000)}</p><label>正しい開催日<input type="date" name="date" value="${esc(s.date)}" required></label>${pending.map(r=>`<p class="muted">${esc(r.source_ref)} · ${esc(r.review_reason)}</p>`).join('')}${errSlot()}<button class="secondary" ${total?'disabled':''}>原本確定</button></form></details>`;
}
function sessionPicker(){
  const ss=scope==='year'?sessions().filter(s=>s.date.startsWith(rankYear+'-')):sessions();
  return `<details class="panel"><summary>開催回一覧（${ss.length}回）</summary><div class="session-list">${ss.map(s=>`<button class="session-item ${scope==='session'&&s.id===sessionId?'selected':''}" data-session="${s.id}">${esc(titleOf(s))}<span>${esc(s.date)} · ${statusText(s)}</span></button>`).join('')}</div></details>`;
}
function tableTabs(){
  return `<div class="table-tabs">${tables().map(t=>`<button class="table-tab ${t.id===tableId&&(view==='entry'||!showAllRecords)?'active':''}" data-table="${t.id}">${esc(labelOf(t))}${t.closed?' · 締め済':''}</button>`).join('')}</div>`;
}
function currentScoreTable(rows,c){
  const chipColumn=c.chips?'<col class="col-chips">':'';
  const chipHeader=c.chips?'<th class="num" scope="col">チップ<br><small>枚</small></th>':'';
  return rows.length?`<table class="current-score-table${c.chips?' with-chips':''}"><colgroup><col class="col-rank"><col><col class="col-pt">${chipColumn}<col class="col-money"></colgroup><thead><tr><th scope="col">順位</th><th scope="col">参加者</th><th class="num" scope="col">合計PT</th>${chipHeader}<th class="num" scope="col">合計額</th></tr></thead><tbody>${rows.map((r,i)=>`<tr class="${rankClass(i,rows.length)}"><td>${i+1}</td><td class="name">${esc(memberName(r.memberId))}</td><td class="num score-value">${num(r.points)}</td>${c.chips?`<td class="num chip-value">${num(r.chips,0)}</td>`:''}<td class="num">${num(r.value,3,'円')}</td></tr>`).join('')}</tbody></table>${c.chips?`<p class="summary-note">合計額＝点数分＋チップ（1枚 ${nfmt(c.chipRate,0)}円）。</p>`:''}`:'<p class="muted">集計対象の半荘がありません。</p>';
}
function sessionSummary(s){
  const activeRounds=state.rounds.filter(r=>counted(r)&&tables().some(t=>t.id===r.table_id));
  const rows=summarize(activeRounds,state.chips.filter(c=>c.session_id===s.id));
  return `<section class="panel current-session"><div class="panel-head"><div><p class="eyebrow">${esc(s.date)}${s.closed?' · 最終開催回':''}</p><h2>${esc(titleOf(s))} ${status(s)}</h2></div>${s.closed?'':'<button class="primary" data-view="entry">成績登録</button>'}</div>
    <p class="muted">卓 ${tables().filter(t=>!t.closed).length}/${tables().length}（未締め/全体） · ${activeRounds.length}半荘 · ${rows.length}人</p>
    ${state.rounds.some(r=>r.review_reason&&!r.confirmed_at&&tables().some(t=>t.id===r.table_id))?'<p class="alert gap">要確認の半荘は集計対象外です。</p>':''}
    <div class="gap">${currentScoreTable(rows,s.config)}</div>
  </section>`;
}
function roundRecords(heading=true){
  const t=gameTable();
  return `<div class="panel-head">${heading?'<h3>卓別・半荘の記録</h3>':''}${t?'<button class="secondary compact" data-export="rounds">CSV</button>':''}</div><div class="row"><button class="table-tab ${showAllRecords?'active':''}" data-all-tables>全卓</button>${tableTabs()}</div>
  ${showAllRecords?tables().map(t=>`<div class="gap"><h3>${esc(labelOf(t))} · ${t.closed?'締め済':'記録受付中'}</h3>${state.rounds.filter(r=>r.table_id===t.id).reverse().map(roundCard).join('')||'<p class="muted">まだ記録がありません。</p>'}</div>`).join('')||'<p class="muted">卓がありません。</p>':t?`<p class="muted">${esc(labelOf(t))}　${t.closed?'締め済':'記録受付中'}</p>${rounds().length?[...rounds()].reverse().map(roundCard).join(''):'<p class="muted">まだ記録がありません。</p>'}`:'<p class="muted">卓がありません。</p>'}`;
}
function settlementPanel(s,editable=true){
  if(!s?.closed||!s.settlement)return '';
  const ledger=s.settlement,rows=[...ledger.entries].sort((a,b)=>b.amountMilli-a.amountMilli||a.memberId-b.memberId);
  const paid=rows.filter(r=>r.paid).length,canEdit=editable&&!s.settled_at&&!ledger.blocked;
  const complete=paid===rows.length;
  return `<section class="panel settlement-panel"><div class="panel-head"><h2>精算${s.settled_at?'済み':''}</h2><strong>${paid} / ${rows.length}人</strong></div>
    ${s.settled_at?`<p class="good">精算締め完了 · ${esc(s.settled_at)} UTC</p>`:ledger.blocked?`<p class="alert">${esc(ledger.blocked)}</p>`:'<p class="muted">プラスは受取り、マイナスは支払い。実際の受渡しを確認して精算済みにします。</p>'}
    <div class="settlement-list">${rows.map(r=>`<article class="settlement-person"><div class="row spread"><strong>${esc(memberName(r.memberId))} <small class="muted">${memberNo(r.memberId)}</small></strong><strong>${num(r.amountMilli/1000,3,'円')}</strong><span class="tag ${r.paid?'opened':'settling'}">${r.paid?'精算済':'未精算'}</span></div>
    ${canEdit?`<form data-form="settlement" data-id="${s.id}" data-member="${r.memberId}" data-amount="${r.amountMilli}" data-version="${ledger.version}" data-paid-at="${esc(r.paidAt??'')}" class="settlement-form"><input name="note" maxlength="200" aria-label="${esc(memberName(r.memberId))}の精算メモ（任意）" placeholder="メモ（現金・PayPayなど）" value="${esc(r.note)}"><div class="row"><button class="${r.paid?'secondary':'primary'} compact" name="paid" value="true">${r.paid?'メモ更新':'精算済みにする'}</button>${r.paid?'<button class="secondary compact" name="paid" value="false">取消</button>':''}</div>${errSlot()}</form>`:r.note?`<p class="muted settlement-note">${esc(r.note)}</p>`:''}</article>`).join('')||'<p class="muted">参加者の記録なし</p>'}</div>
    ${canEdit?`<form data-form="settlement-close" data-id="${s.id}" data-version="${ledger.version}" class="stack gap"><p class="muted">${complete?'全員の精算を確認しました。締めると修正・再開・削除はできません。':'全員の精算完了後に締められます。'}</p>${errSlot()}<button class="primary wide" ${complete?'':'disabled'}>精算締め</button></form>`:''}</section>`;
}
function renderRecord(){
  const s=session();
  if(!s)return head('成績参照');
  return `${head('成績参照')}<div class="column">${sessionSummary(s)}${settlementPanel(s)}`+
    `<details class="panel current-details"${recordDetailsOpen?' open':''}><summary>卓別・半荘の記録</summary>${roundRecords(false)}</details></div>`;
}
function signedField(id,label,input,description){
  return `<div class="signed-field"><label for="${id}">${esc(label)}</label><div class="signed-control">${input}<button type="button" class="sign-toggle" data-toggle-sign aria-label="${esc(description)}の符号を反転" title="プラス・マイナス反転">±</button></div></div>`;
}
// A blank (including an inferred fourth score) stays blank, while zero stays zero.
function flipSign(input){
  if(!input||input.validity?.badInput||input.value.trim()==='')return false;
  const n=Number(input.value);
  if(!Number.isFinite(n)||n===0)return false;
  input.value=String(-n);
  return true;
}
function chipForm(s){
  const rs=state.rounds.filter(r=>counted(r)&&tables().some(t=>t.id===r.table_id));
  const ids=[...new Set(rs.flatMap(r=>r.entries.map(e=>e.memberId)))];
  const values=state.chips.filter(c=>c.session_id===s.id);
  if(!s.config.chips||!ids.length)return '';
  return `<p class="muted">会期全体の各参加者のチップ増減累計を入力します（任意）。更新時は累計を上書き。合計0枚。</p><div class="fields">${ids.map(id=>`${signedField('closing-chip-'+id,memberName(id),`<input id="closing-chip-${id}" name="closing-chip" data-member="${id}" type="number" inputmode="numeric" step="1" min="-10000" max="10000" value="${values.find(c=>c.member_id===id)?.chips??''}" placeholder="0">`,memberName(id)+'のチップ')}`).join('')}</div>`;
}
function entryHistory(s,t){
  const rs=rounds(),editable=!s.closed&&!t.closed;
  return `<section class="panel entry-history"><div class="panel-head"><h2>${esc(labelOf(t))}の半荘履歴</h2><span class="muted">${rs.length}件</span></div>
    ${rs.length?rs.map(r=>`<details class="entry-round ${r.voided?'voided':''}"><summary class="entry-round-line">
      <span class="entry-round-number" aria-label="第${r.number}半荘" title="第${r.number}半荘">#${r.number}${r.voided?'<small>取消</small>':r.review_reason?'<small>要確認</small>':''}</span>
      <span class="entry-round-points" data-players="${r.entries.length}">${r.entries.map(e=>`<span class="entry-player"><span class="entry-player-name" title="${esc(memberName(e.memberId))}">${esc(memberName(e.memberId))}</span><strong>${num(e.points)}</strong></span>`).join('')}</span>
      <span class="entry-round-more" aria-hidden="true">⋯</span></summary>
      <p class="entry-round-full-names">${r.entries.map(e=>`<span>${esc(memberName(e.memberId))} ${num(e.points)}</span>`).join('')}</p>
      <div class="round-actions">${editable&&!r.voided?`<button class="secondary" data-edit="${r.id}">訂正</button>`:''}<button class="secondary" data-history="${r.id}">変更履歴</button>${editable?(r.voided?`<button class="secondary" data-restore="${r.id}">復元</button>`:`<button class="danger" data-void="${r.id}">取消</button>`)+deleteBtn('rounds',r.id,'第'+r.number+'半荘',r.version):''}</div>
    </details>`).join(''):'<p class="muted">まだ半荘がありません。</p>'}
    <details class="entry-history-tools"><summary>卓の記録管理</summary><div class="row"><button class="secondary compact" data-export="rounds">CSV</button>${editable?deleteBtn('tables',t.id,labelOf(t)):''}</div></details>
  </section>`;
}
function renderEntry(){
  const s=session(),t=gameTable();
  if(!s||s.closed)return head('成績登録')+empty('開催中の会期がありません','設定から会期を開始してください。','manage','設定へ');
  return `${head('成績登録')}<div class="column">
  <section class="panel entry-main"><div class="panel-head"><div><p class="eyebrow">${esc(s.date)} · ${esc(titleOf(s))}</p><h2>半荘入力</h2></div><button class="secondary compact" data-view="record">成績参照</button></div>
  <div class="entry-tabs"><div class="table-tabs">${tables().map(t=>`<button class="table-tab ${t.id===tableId?'active':''}" data-table="${t.id}">${esc(labelOf(t))}${t.closed?' · 締め済':''}</button>`).join('')}</div></div>
  ${t&&!t.closed?`<div class="entry-table-heading"><strong>${esc(labelOf(t))}</strong><details class="rename-table"><summary>卓名変更</summary><form class="stack" data-form="table-rename" data-id="${t.id}"><label>卓名<input name="label" maxlength="80" value="${esc(labelOf(t))}" required></label>${errSlot()}<button class="secondary">名前を保存</button></form></details></div>${entryForm(s,t)}`:t?'<p class="alert">この卓は締め済みです。登録できません。</p>':''}
  ${!t?`<form class="stack" data-form="table"><label>卓名<input name="label" maxlength="80" value="${esc(nextTableLabel())}" required></label><details><summary>卓のルール（任意）</summary>${tableOptionsForm()}</details>${errSlot()}<button class="primary">卓を作成</button></form>`:''}
  </section>
  ${t?entryHistory(s,t):''}
  ${t?`<details class="panel"><summary>＋ 卓を追加</summary><form class="stack" data-form="table"><label>卓名<input name="label" maxlength="80" value="${esc(nextTableLabel())}" required></label><details><summary>卓のルール（任意）</summary>${tableOptionsForm()}</details>${errSlot()}<button class="secondary">卓を作成</button></form></details>`:''}

  ${s.config.chips?`<details class="panel"><summary>会期のチップまとめ入力</summary><form class="stack" data-form="session-chips">${chipForm(s)||'<p class="muted">半荘を登録すると入力できます。</p>'}${errSlot()}<button class="secondary">チップを保存</button></form></details>`:''}
  ${t&&!t.closed?`<details class="panel"><summary>${esc(labelOf(t))}を締める</summary><form class="stack" data-form="close"><p class="alert">最後の卓であればスコア締めとなります。チップを使用する場合は先に会期のチップを保存してください。</p>${errSlot()}<button class="danger">${esc(labelOf(t))}を締める</button></form></details>
  <details class="panel"><summary>卓のルール・設定</summary><div class="tags"><span class="tag">${gameTypeLabel(t)}</span><span class="tag">1,000点 = ${tableRate(s,t)}円</span></div><form class="stack gap" data-form="table-edit" data-id="${t.id}"><label>卓名<input name="label" maxlength="80" value="${esc(labelOf(t))}" required></label>${tableOptionsForm(t)}${errSlot()}<button class="secondary">卓の設定を保存</button></form><div class="gap">${configTags(s.config)}</div>${viewRules()}</details>`:''}
  </div>`;
}
function entryForm(s,t){
  const target=byId(rounds(),editId);
  const allowed=members().filter(m=>!m.inactive||target?.entries.some(e=>e.memberId===m.id));
  if(allowed.length<s.config.players) return `<p class="alert">${s.config.players}人以上の有効なメンバーが必要です。</p><button class="link" data-view="manage">メンバーを設定 →</button>`;
  const previous=[...rounds()].reverse().find(r=>!r.voided&&!r.review_reason);
  const source=target?.entries??previous?.entries??[];
  const count=s.config.players,mode=entryMode??target?.mode??preferredMode(),chips=false;
  const rows=Array.from({length:count},(_,i)=>`<div class="score-input ${chips?'chipped':''}"><span class="seat">${'ABCD'[i]}</span><label><span>参加者</span><select name="member" required><option value="">選択</option>${options(allowed,source[i]?.memberId,m=>memberLabel(m)+(m.inactive?'（無効・既存記録）':''))}</select></label>${signedField('round-score-'+i,mode==='raw'?'素点':'最終PT',`<input id="round-score-${i}" name="score" aria-label="${'ABCD'[i]}の点数" type="number" inputmode="numeric" step="1" min="-1000000" max="1000000" value="${target?target.entries[i]?.score??'':''}" placeholder="${mode==='raw'?'25000':'0'}"${count===4&&i===3?'':' required'}>`,'ABCD'[i]+'の点数')}${chips?`<label><span>チップ増減</span><input name="chip" type="number" inputmode="decimal" step="1" min="-10000" max="10000" value="${target?target.entries[i]?.chips??'':''}" placeholder="任意"></label>`:''}</div>`).join('');
  return `<form data-form="round" class="stack" id="round-form"><div class="panel-head"><h3>${target?`第${target.number}半荘の訂正`:`第${(rounds().at(-1)?.number??0)+1}半荘を入力`}</h3>${target?'<button class="secondary" type="button" data-cancel-edit>取消</button>':''}</div>
    <label>入力方式<select id="round-mode"><option value="raw"${mode==='raw'?' selected':''}>終了時の素点</option><option value="direct"${mode==='direct'?' selected':''}>最終ポイント</option></select></label>
    <p class="muted">${mode==='raw'?'五捨六入で整数PTに換算（端数はトップで調整）':'最終PTは整数のみ'}</p>
    <div class="live" id="live" role="status">点数合計</div>
    ${rows}
    ${errSlot()}
    <button class="primary wide" type="submit">${target?'訂正を保存':'半荘を保存'}</button></form>`;
}
// Only the fourth score can be inferred, and only when its field is blank.
function fourthScore(scores,config,mode){
  if(config.players!==4||scores.length!==4||scores[3]!==null)return null;
  const limit=mode==='raw'?1000000:1000;
  if(!scores.slice(0,3).every(n=>Number.isInteger(n)&&Math.abs(n)<=limit))return null;
  const target=mode==='raw'?config.start*4:0;
  return target-scores.slice(0,3).reduce((a,n)=>a+n,0);
}
function readRound(form,config,mode){
  const d=new FormData(form),ids=d.getAll('member'),fields=[...form.querySelectorAll('[name=score]')];
  const scores=d.getAll('score').map((v,i)=>fields[i]?.validity?.badInput?NaN:v===''?null:Number(v));
  const auto=fourthScore(scores,config,mode);
  if(auto!==null)scores[3]=auto;
  return {auto,entries:ids.map((id,i)=>({memberId:Number(id),score:scores[i],chips:0}))};
}
function resultTable(entries,config){
  return `<div class="table-scroll"><table class="mobile-rows result-table"><thead><tr><th>順位</th><th>参加者</th><th class="num">${config.mode==='raw'?'素点':'入力PT'}</th><th class="num">成績PT</th><th class="num">換算額</th></tr></thead><tbody>${[...entries].sort((a,b)=>a.rank-b.rank).map(e=>`<tr><td data-label="順位"><span class="rank ${e.rank===1?'first':''}">${e.rank}</span></td><td class="name" data-label="参加者"><small>${memberNo(e.memberId)}</small> ${esc(memberName(e.memberId))}</td><td class="num" data-label="${config.mode==='raw'?'素点':'入力PT'}">${nfmt(e.score)}</td><td class="num" data-label="成績PT">${num(e.points)}</td><td class="num" data-label="換算額">${num(e.totalValue,3,'円')}</td></tr>`).join('')}</tbody></table></div>`;
}
function reviewTable(r){
  return `<p class="alert">${r.confirmed_at?'原本確定・累計PTのみ反映（半荘別順位は集計対象外）：':'要確認・集計対象外：'}${esc(r.review_reason)} 原本の点数は変更していません。</p><div class="table-scroll"><table class="mobile-rows"><thead><tr><th>会員</th><th>原本PT</th></tr></thead><tbody>${r.entries.map(e=>`<tr><td data-label="会員">${esc(memberNo(e.memberId)+' '+memberName(e.memberId))}</td><td data-label="原本PT">${num(e.score)}</td></tr>`).join('')}</tbody></table></div>`;
}
function roundCard(r){
  const editable=view==='entry'&&!session().closed&&!gameTable().closed;
  return `<article class="round-card ${r.voided?'voided':''}"><div class="round-head"><b>第${r.number}半荘 ${r.source_ref?`<span class="tag">${esc(r.source_ref)}</span>`:''}${r.voided?'<span class="tag">取消済</span>':''}</b><div class="round-actions"><button class="secondary" data-history="${r.id}">履歴</button>${editable?(!r.voided?`<button class="secondary" data-edit="${r.id}">訂正</button><button class="danger" data-void="${r.id}">取消</button>${deleteBtn('rounds',r.id,'第'+r.number+'半荘',r.version)}`:`<button class="secondary" data-restore="${r.id}">復元</button>${deleteBtn('rounds',r.id,'第'+r.number+'半荘',r.version)}`):''}</div></div>${r.review_reason?reviewTable(r):resultTable(r.entries,{...session().config,mode:r.mode})}</article>`;
}
function updateLive(){
  const form=document.querySelector('#round-form'),out=document.querySelector('#live');
  if(!form||!out)return;
  const c={...session().config,rate:tableRate(session(),gameTable()),mode:document.querySelector('#round-mode').value};
  const {auto,entries}=readRound(form,c,c.mode),fourth=form.querySelectorAll('[name=score]')[3];
  if(fourth){fourth.placeholder=auto===null?(c.mode==='raw'?'25000':'0'):String(auto);fourth.classList.toggle('auto-score',auto!==null);}
  const total=entries.reduce((a,e)=>a+(e.score??0),0),target=c.mode==='raw'?c.start*c.players:0;
  const summary=`<div class="row spread"><span class="small">点数合計 <strong>${nfmt(total)} / ${nfmt(target)}</strong></span><span class="${Math.abs(total-target)<1e-6?'good':'muted'}">${Math.abs(total-target)<1e-6?'一致':'差 '+signed(total-target)}</span></div>${auto!==null?`<p class="auto-score-note">Dを自動計算：<strong>${signed(auto)}</strong></p>`:' '}`;
  if(entries.some(e=>e.memberId===0||e.score===null)){out.innerHTML=summary;return;}
  try{calculate(c,entries);out.innerHTML=summary;}
  catch(e){out.innerHTML=summary+`<p class="error">${esc(e.message)}</p>`;}
}
function scopedSessions(){return scope==='all'?sessions():scope==='year'?sessions().filter(s=>s.date.startsWith(rankYear+'-')):session()?[session()]:[];}
function applicableRounds(){
  const ss=scopedSessions();
  const ids=new Set(state.tables.filter(t=>ss.some(s=>s.id===t.session_id)).map(t=>t.id));
  return state.rounds.filter(r=>counted(r)&&ids.has(r.table_id));
}
function summarize(rs,adjustments=[]){
  const map=new Map();
  for(const r of rs)for(const e of r.entries){
    if(!map.has(e.memberId))map.set(e.memberId,{memberId:e.memberId,count:0,first:0,rank:0,points:0,rankedPoints:0,chips:0,value:0,places:[0,0,0,0]});
    const a=map.get(e.memberId);if(Number.isInteger(e.rank)){a.count++;a.first+=e.rank===1?1:0;a.rank+=e.rank;a.places[e.rank-1]++;a.rankedPoints+=e.points;}a.points+=e.points;a.chips+=e.chips;a.value+=e.totalValue;
  }
  for(const e of adjustments){
    if(!map.has(e.member_id))map.set(e.member_id,{memberId:e.member_id,count:0,first:0,rank:0,points:0,rankedPoints:0,chips:0,value:0,places:[0,0,0,0]});
    const a=map.get(e.member_id),c=byId(state.sessions,e.session_id).config;a.chips+=e.chips;a.value+=e.chips*c.chipRate;
  }
  return [...map.values()].sort((a,b)=>b.points-a.points||a.memberId-b.memberId);
}
function applicableChips(){const ids=new Set(scopedSessions().map(s=>s.id));return state.chips.filter(c=>ids.has(c.session_id));}
function rankClass(i,n){
  if(!state.settings.rankFrame)return '';
  const size=state.settings.rankGroupSize;
  return 'rank-frame'+(i%size===0?' frame-top':'')+(i%size===size-1||i===n-1?' frame-bottom':'');
}
function sortRanking(rows){
  const key={points:r=>r.points,avgPts:r=>r.count?r.rankedPoints/r.count:-Infinity,top:r=>r.count?r.first/r.count:-Infinity,average:r=>r.count?-r.rank/r.count:-Infinity,played:r=>r.count}[rankSort]??(r=>r.points);
  return [...rows].sort((a,b)=>key(b)-key(a)||b.points-a.points||a.memberId-b.memberId);
}
function summaryTable(rows,advanced=false){
  return rows.length?`<div class="table-scroll"><table class="mobile-rows ranking-table"><thead><tr><th>順位</th><th>参加者</th><th class="num">半荘数</th><th class="num">平均順位</th><th class="num">トップ率</th><th class="num">成績PT</th><th class="num">チップ</th><th class="num">換算額</th></tr></thead><tbody>${rows.map((r,i)=>`<tr class="${rankClass(i,rows.length)}"><td class="rank-cell" data-label="順位">${i+1}</td><td class="name" data-label="参加者"><small>${memberNo(r.memberId)}</small> ${esc(memberName(r.memberId))}</td><td class="num" data-label="半荘数">${r.count}</td><td class="num" data-label="平均順位">${r.count?(r.rank/r.count).toFixed(2):'—'}</td><td class="num" data-label="トップ率">${r.count?(r.first/r.count*100).toFixed(1)+'%':'—'}</td><td class="num score-value" data-label="成績PT">${num(r.points)}</td><td class="num" data-label="チップ">${num(r.chips,0)}</td><td class="num" data-label="換算額">${num(r.value,3,'円')}</td></tr>`).join('')}</tbody></table></div><p class="summary-note">${advanced?'選択した指標順。':'成績PT順。'} 換算額は各開催回の設定を使用。取消済み・未確定の要確認記録は除外。原本確定分は累計PT・換算額のみ反映（個人半荘数・順位・平均PTは除外）。</p>`:'<p class="muted">集計対象の半荘がありません。</p>';
}
function memberStats(rows){
  if(!rows.length)return '';
  const r=rows.find(r=>r.memberId===statsMember)??rows[0];statsMember=r.memberId;
  const ss=scopedSessions(),history=ss.map(s=>{
    const ts=new Set(state.tables.filter(t=>t.session_id===s.id).map(t=>t.id));
    const result=summarize(state.rounds.filter(r=>counted(r)&&ts.has(r.table_id)),state.chips.filter(c=>c.session_id===s.id)).find(x=>x.memberId===r.memberId);
    return result?{...result,s}:null;
  }).filter(Boolean).reverse();
  return `<section class="panel"><h2>個人成績</h2><label>会員<select id="stats-member">${options(rows.map(x=>({id:x.memberId,name:memberName(x.memberId),member_no:memberNo(x.memberId)})),r.memberId,memberLabel)}</select></label>
    <div class="metrics"><div class="metric"><span>成績PT</span><strong>${signed(r.points)}</strong></div><div class="metric"><span>平均PT</span><strong>${r.count?signed(r.rankedPoints/r.count,2):'—'}</strong></div><div class="metric"><span>半荘数</span><strong>${r.count}</strong></div></div>
    <h3>順位の分布</h3>${r.places.map((n,i)=>`<div class="distribution"><span>${i+1}位</span><progress value="${n}" max="${r.count||1}"></progress><span>${n}回 / ${r.count?(n/r.count*100).toFixed(1):0}%</span></div>`).join('')}
    <h3 class="gap">開催回別成績</h3><div class="history-list">${history.map(h=>`<div class="history-item"><span>${esc(h.s.date)} · 第${h.s.number}回</span><span>${h.count}半荘</span><strong>${num(h.points)}</strong></div>`).join('')}</div>
  </section>`;
}
function renderRanking(){
  if(!club())return head('STATS')+empty('会が未登録です','設定から会と参加者を登録してください。');
  const years=[...new Set(sessions().map(s=>s.date.slice(0,4)))].sort().reverse();
  if(years.length&&!years.includes(rankYear))rankYear=years[0];
  const rs=applicableRounds(),rows=sortRanking(summarize(rs,applicableChips()));
  return `${head('STATS')}<div class="column"><section class="panel"><div class="fields"><label>集計対象<select id="scope"><option value="session"${scope==='session'?' selected':''}>開催回別</option><option value="year"${scope==='year'?' selected':''}>年間</option><option value="all"${scope==='all'?' selected':''}>会の全期間</option></select></label>${scope==='session'? `<label>開催回<select id="rank-session">${options(sessions(),sessionId,s=>titleOf(s)+'　'+s.date)}</select></label>`:scope==='year'?`<label>対象年<select id="rank-year">${years.map(y=>`<option value="${y}"${y===rankYear?' selected':''}>${y}年</option>`).join('')}</select></label>`:''}
  <label>ランキング指標<select id="rank-sort">${[['points','累計PT'],['avgPts','平均PT'],['top','トップ率'],['average','平均順位'],['played','半荘数']].map(([k,n])=>`<option value="${k}"${rankSort===k?' selected':''}>${n}</option>`).join('')}</select></label></div><div class="metrics"><div class="metric"><span>半荘</span><strong>${rs.length}</strong></div><div class="metric"><span>参加者</span><strong>${rows.length}</strong></div><div class="metric"><span>成績PT合計</span><strong>${nfmt(rows.reduce((a,r)=>a+r.points,0))}</strong></div></div></section>
  ${scope==='session'?'':sessionPicker()}<section class="panel"><div class="panel-head"><h2>ランキング</h2><button class="secondary compact" data-export="summary">CSV</button></div>${summaryTable(rows,true)}</section>${scope==='session'&&session()?`<section class="panel">${configTags(session().config)}${viewRules()}<div class="gap">${roundRecords()}</div></section>${settlementPanel(session(),false)}`: ''}${memberStats(rows)}</div>`;
}
function render(){
  if(view==='entry'&&(!session()||session().closed)){view='record';normalize();}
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
    if(kind==='member')result=await api('/api/members','POST',{name:d.get('name'),groupId:id,memberNo:d.get('memberNo')||undefined});
    if(kind==='roster-import'||kind==='history-import'){
      const file=d.get('file');
      if(!file||!file.size||file.size>1000000)throw new Error('1MB以下のJSONファイルを選択してください。');
      const payload=JSON.parse(await file.text()),isRoster=kind==='roster-import';
      const endpoint='/api/import/'+(isRoster?'roster':'history');
      const data=isRoster?{groupId:id,members:payload.members}:{clubId,sessions:payload.sessions,heldSessions:payload.heldSessions??[],renumberExisting:true};
      const review=await api(endpoint,'POST',{...data,dryRun:true});
      const message=isRoster?`追加 ${review.added}名、登録済み ${review.matched}名、番号更新 ${review.renumbered}名`:`追加 ${review.added}会期、${review.roundCount}半荘（要確認 ${review.reviewCount}）、登録済み ${review.skipped}会期、既存の開催回番号変更 ${review.renumbered}件`;
      if(prompt(message+'。実行するには「取込」と入力してください。')!=='取込'){toast('取込を中止しました');return;}
      result=await api(endpoint,'POST',{...data,confirm:'取込'});
    }
    if(kind==='club'){
      result=await api('/api/clubs','POST',{name:d.get('name'),groupId:Number(d.get('groupId')),config:readConfig(f)});clubId=result.id;sessionId=null;tableId=null;
    }
    if(kind==='club-edit')result=await api('/api/clubs/'+id,'PUT',{name:d.get('name'),config:readConfig(f)});
    if(kind==='session'){
      result=await api('/api/sessions','POST',{clubId,date:d.get('date'),title:d.get('title'),config:readConfig(f)});sessionId=result.id;tableId=null;
    }
    if(kind==='session-edit')result=await api('/api/sessions/'+id,'PUT',{date:d.get('date'),title:d.get('title'),config:readConfig(f)});
    if(kind==='table'){result=await api('/api/tables','POST',{sessionId,label:d.get('label'),...tableOptionsData(d)});tableId=result.id;}
    if(kind==='table-rename')result=await api('/api/tables/'+id+'/rename','POST',{label:d.get('label')});
    if(kind==='table-edit')result=await api('/api/tables/'+id,'PUT',{label:d.get('label'),...tableOptionsData(d)});
    if(kind==='group-rules')result=await api('/api/groups/'+id,'PUT',{name:d.get('name'),rulesTitle:d.get('rulesTitle'),rulesText:d.get('rulesText')});
    if(kind==='round'){
      const mode=document.querySelector('#round-mode').value,c={...session().config,rate:tableRate(session(),gameTable()),mode};
      const {entries}=readRound(f,c,mode);calculate(c,entries);
      if(editId){const r=byId(rounds(),editId);result=await api('/api/rounds/'+r.id,'PUT',{entries,mode,version:r.version});}
      else{lastDraftId??=requestId();result=await api('/api/rounds','POST',{tableId,entries,mode,requestId:lastDraftId});}
      editId=null;entryMode=null;
    }
    if(kind==='history-confirm'){
      const s=byId(state.sessions,id),ts=new Set(state.tables.filter(t=>t.session_id===id).map(t=>t.id));
      const records=state.rounds.filter(r=>ts.has(r.table_id)&&!r.voided&&r.source_ref&&r.review_reason&&!r.confirmed_at);
      if(prompt('原本の各参加者累計を確認しましたか？確定するには「原本確定」と入力してください。')!=='原本確定')return;
      result=await api('/api/sessions/'+id+'/confirm-history','POST',{confirm:'原本確定',date:d.get('date'),rounds:records.map(r=>({id:r.id,version:r.version}))});
    }
    if(kind==='settlement'){
      const paid=e.submitter?.value!=='false';
      if(!paid&&!confirm('この参加者の精算済みを取り消しますか？'))return;
      result=await api('/api/sessions/'+id+'/settlement','POST',{memberId:Number(f.dataset.member),amountMilli:Number(f.dataset.amount),version:Number(f.dataset.version),previousPaidAt:f.dataset.paidAt||null,paid,note:d.get('note')??''});
    }
    if(kind==='settlement-close'){
      if(prompt('精算締め後は修正・再開・削除できません。確定するには「精算締め」と入力してください。')!=='精算締め')return;
      result=await api('/api/sessions/'+id+'/settlement-close','POST',{version:Number(f.dataset.version),confirm:'精算締め'});
    }
    if(kind==='session-chips'||kind==='close'){
      const chips=[...f.querySelectorAll('[name=closing-chip]')].filter(el=>el.value!=='').map(el=>({memberId:Number(el.dataset.member),chips:Number(el.value)}));
      if(kind==='session-chips')result=await api('/api/sessions/'+sessionId+'/chips','POST',{chips});
      if(kind==='close'){
        if(!confirm(tables().filter(t=>!t.closed).length===1?'最後の卓を締め、スコア締めにしますか？':'この卓を締めますか？'))return;
        result=await api('/api/tables/'+tableId+'/close','POST',{});
        if(result.sessionClosed){view='record';}else tableId=tables().find(t=>!t.closed&&t.id!==tableId)?.id??tableId;
      }
    }
    await refresh();lastDraftId=null;toast(result?.settlementClosed?'精算締めが完了しました':result?.sessionClosed?'スコア締めが完了しました':'保存しました');
  }catch(error){err.textContent=error.message;toast(error.message);}
  finally{busy=false;buttons.forEach(b=>b.disabled=false);}
});
document.addEventListener('change',e=>{
  const el=e.target;
  if(el.id==='club-picker')chooseClub(el.value);
  if(el.id==='rank-session'){chooseSession(el.value);}
  if(el.id==='scope'){scope=el.value;render();}
  if(el.id==='rank-year'){rankYear=el.value;render();}
  if(el.id==='rank-sort'){rankSort=el.value;render();}
  if(el.id==='stats-member'){statsMember=Number(el.value);render();}
  if(el.id==='round-mode'){
    const form=document.querySelector('#round-form'),d=new FormData(form),ids=d.getAll('member'),chips=d.getAll('chip');
    entryMode=el.value;remember('mode',el.value);render();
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
document.addEventListener('toggle',e=>{if(e.target.classList?.contains('current-details'))recordDetailsOpen=e.target.open;},true);
document.addEventListener('input',e=>{if(e.target.closest('#round-form'))updateLive();});
function csv(rows){
  const cell=v=>{let s=String(v??'');if(typeof v==='string'&&/^[=+\-@\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  const blob=new Blob(['\uFEFF'+rows.map(r=>r.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8;'});
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='otsuki-'+today()+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function exportRounds(){
  const rows=[['会','開催回','開催日','卓','半荘','状態','入力方式','会員番号','参加者','入力点','順位','成績PT','点数換算額（円）']];
  const subset=(view==='record'||view==='ranking')&&showAllRecords?state.rounds.filter(r=>tables().some(t=>t.id===r.table_id)):rounds();
  for(const r of subset)for(const e of r.entries)rows.push([club().name,session().number,session().date,labelOf(byId(state.tables,r.table_id)),r.number,r.voided?'取消':r.confirmed_at?'原本確定・累計PTのみ':r.review_reason?'要確認':'有効',r.mode==='raw'?'素点':'最終PT',memberNo(e.memberId),memberName(e.memberId),e.score,e.rank,e.points,e.totalValue]);
  csv(rows);
}
function exportSummary(isSession=false){
  csv([['会員番号','参加者','半荘数','平均順位','トップ率','成績PT','チップ増減','換算額（円）'],...summarize(isSession?state.rounds.filter(r=>counted(r)&&tables().some(t=>t.id===r.table_id)):applicableRounds(),isSession?state.chips.filter(c=>c.session_id===sessionId):applicableChips()).map(r=>[memberNo(r.memberId),memberName(r.memberId),r.count,r.count?(r.rank/r.count).toFixed(3):'',r.count?(r.first/r.count*100).toFixed(2)+'%':'',r.points,r.chips,r.value])]);
}
async function showHistory(id){
  const rs=await api('/api/rounds/'+id+'/history'),r=byId(state.rounds,id);
  const labels={create:'登録',edit:'訂正',void:'取消',restore:'復元',import:'移行'};
  document.querySelector('#history-content').innerHTML=`<h2>第${r.number}半荘の変更履歴</h2>${rs.map(h=>`<div class="round-card"><h3>v${h.version} · ${labels[h.action]} <span class="muted">${esc(h.created_at)} UTC</span></h3><div class="table-scroll"><table><thead><tr><th>参加者</th><th class="num">入力点</th></tr></thead><tbody>${h.payload.entries.map(e=>`<tr><td>${esc(memberName(e.memberId))}</td><td class="num">${nfmt(e.score)}</td></tr>`).join('')}</tbody></table></div></div>`).join('')}`;
  document.querySelector('#history-dialog').showModal();
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b||busy)return;
  if(b.hasAttribute('data-toggle-sign')){
    const input=b.closest('.signed-control')?.querySelector('input');
    if(flipSign(input)&&input.name==='score')updateLive();
    return;
  }
  if(b.dataset.view)setView(b.dataset.view);
  if(b.dataset.session)chooseSession(b.dataset.session);
  if(b.dataset.table){if(view==='record')recordDetailsOpen=true;showAllRecords=false;chooseTable(b.dataset.table);}
  if(b.hasAttribute('data-all-tables')){if(view==='record')recordDetailsOpen=true;showAllRecords=true;render();}
  if(b.dataset.edit){editId=Number(b.dataset.edit);entryMode=null;render();document.querySelector('#round-form')?.scrollIntoView({block:'start'});}
  if(b.hasAttribute('data-cancel-edit')){editId=null;entryMode=null;render();}
  if(b.dataset.export==='rounds')exportRounds();
  if(b.dataset.export==='summary')exportSummary();
  if(b.dataset.export==='session')exportSummary(true);
  try{
    if(b.id==='refresh'){await refresh();toast('最新の記録に更新しました');}
    if(b.dataset.memberState){
      busy=true;b.disabled=true;
      await api('/api/members/'+b.dataset.memberState,'PUT',{inactive:b.dataset.inactive==='true'});
      await refresh();toast('会員の状態を変更しました');return;
    }
    if(b.dataset.applyRules){
      if(!confirm('登録済みの会則を2025/6/28版で置き換えますか？'))return;
      busy=true;b.disabled=true;await api('/api/groups/'+b.dataset.applyRules,'PUT',{applyHouseRules:true});await refresh();toast('会則を設定しました');return;
    }
    if(b.dataset.delete){
      const kind=b.dataset.delete,id=Number(b.dataset.deleteId),name=b.dataset.deleteName;
      const descendants={groups:'会・会期・卓・成績・会員もすべて',clubs:'会期・卓・成績もすべて',sessions:'卓・成績・チップもすべて',tables:'この卓の成績もすべて',members:'成績に紐づいていない会員のみ',rounds:'対象の半荘のみ'}[kind];
      if(prompt(name+' を削除します。'+descendants+'削除対象です。実行するには「削除」と入力してください。')!=='削除'){toast('削除を中止しました');return;}
      busy=true;b.disabled=true;
      await api('/api/'+kind+'/'+id,'DELETE',{confirm:'削除',version:Number(b.dataset.deleteVersion)});
      editId=null;lastDraftId=null;await refresh();toast('削除しました');return;
    }
    if(b.dataset.history)await showHistory(Number(b.dataset.history));
    const life=b.dataset.sessionClose?['sessions',b.dataset.sessionClose,'close','スコア締めしますか？']:b.dataset.sessionReopen?['sessions',b.dataset.sessionReopen,'reopen','スコア締めを解除しますか？全卓を再開し、精算済みチェックとメモを操作履歴に残してリセットします。すでに受渡し済みの金額は再確認してください。']:b.dataset.tableReopen?['tables',b.dataset.tableReopen,'reopen','この卓を再開しますか？']:null;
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
setInterval(()=>{if(view==='record'&&!busy&&(!session()?.closed||session()?.settled_at)&&document.visibilityState==='visible'&&!document.querySelector('dialog[open]'))refresh().catch(()=>{});},15000);
refresh().catch(e=>{app.textContent='読み込みに失敗しました。更新してください。 '+e.message;});
