import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {defaults,calculate} from '../scoring.mjs';

// Execute the actual frontend rendering functions with a small DOM stand-in.
// Real API/scoring data can be used without booting a browser or writing the DB.
const script=readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
  .replace(/^import[^\n]*\n/,'')
  .replace(/refresh\(\)\.catch\(e=>\{app.textContent=.*?\}\);\s*$/,'');
function launch(storage=new Map()){
  const app={innerHTML:'',textContent:''};
  const node={textContent:'',disabled:false,title:''};
  const context=vm.createContext({
    defaults,calculate,console,
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},
    FormData:class{constructor(form){this.form=form;}getAll(name){return this.form.values[name]??[];}},
    document:{
      querySelector:s=>s==='#app'?app:s==='#round-form'||s==='#live'?null:node,
      querySelectorAll:()=>[],addEventListener:()=>{},
    },setInterval:()=>{},setTimeout:()=>{},clearTimeout:()=>{},
    fetch:()=>new Promise(()=>{})
  });
  vm.runInContext(script,context);
  const run=x=>vm.runInContext(x,context);
  return {app,run,load:data=>{context.fixture=data;run('state=fixture;normalize();render();');}};
}
const session=(id,number,date,closed)=>({id,number,club_id:1,date,closed,title:'会期'+number,config:defaults()});
const fixture=(ss)=>({groups:[],members:[1,2,3,4].map(n=>({id:n,group_id:1,name:'選手'+n,member_no:String(n).padStart(4,'0')})),clubs:[{id:1,group_id:1,name:'会'}],sessions:ss,tables:ss.map(s=>({id:s.id,session_id:s.id,number:1,label:'卓'+s.number,closed:s.closed})),rounds:ss.map(s=>({id:s.id,table_id:s.id,number:1,mode:'direct',entries:calculate({...defaults(),mode:'direct'},[30,10,-10,-30].map((score,i)=>({memberId:i+1,score})))})),chips:[],settings:{rankFrame:true,rankGroupSize:4}});

test('current results follow open session first, then most recent, then no session',()=>{
  const {app,run,load}=launch();
  const early=session(11,1,'2025-01-01',false),latest=session(22,2,'2026-01-01',true);
  load(fixture([early,latest]));
  assert.equal(run('sessionId'),11);
  assert.match(app.innerHTML,/第1回 · 会期1/);
  assert.doesNotMatch(app.innerHTML,/第2回|開催回一覧|data-session=/);
  assert.match(app.innerHTML,/current-score-table/);
  assert.match(app.innerHTML,/<details class="panel current-details">/);
  load(fixture([{...early,closed:true},latest]));
  assert.equal(run('sessionId'),22);
  assert.match(app.innerHTML,/最終開催回/);
  assert.doesNotMatch(app.innerHTML,/会期1/);
  load(fixture([]));
  assert.equal(run('sessionId'),null);
  assert.doesNotMatch(app.innerHTML,/class="panel|開催記録がありません|会期を開始/);
});

test('STATS keeps historical selection and details separate from current results',()=>{
  const {app,run,load}=launch();
  load(fixture([session(11,1,'2025-01-01',true),session(22,2,'2026-01-01',false)]));
  run("setView('ranking')");
  assert.match(app.innerHTML,/開催回一覧（2回）/);
  assert.match(app.innerHTML,/data-session="11"/);
  run('chooseSession(11)');
  assert.match(app.innerHTML,/rank-session/);
  assert.match(app.innerHTML,/第1半荘/);
  assert.match(app.innerHTML,/卓1/);
  assert.doesNotMatch(app.innerHTML,/卓2/);
  run("setView('record')");
  assert.equal(run('sessionId'),22);
  assert.doesNotMatch(app.innerHTML,/会期1|卓1/);
  run("setView('ranking')");
  assert.equal(run('sessionId'),11);
  assert.match(app.innerHTML,/卓1/);
});

test('latest closed session offers settlement, final close and inactive candidates are read-only/filtered',()=>{
  const {app,run,load}=launch();
  const old=session(11,1,'2025-01-01',true),latest=session(22,2,'2026-01-01',true);
  const ledger={version:0,blocked:'',entries:[{memberId:1,amountMilli:1500000,paid:true,note:'PayPay',paidAt:'2026-01-01'},{memberId:2,amountMilli:-1500000,paid:false,note:'',paidAt:null}]};
  const data=fixture([{...old,settlement:ledger},{...latest,settlement:ledger}]);
  data.members[0].inactive=1;
  load(data);
  assert.match(app.innerHTML,/精算済みにする/);
  assert.match(app.innerHTML,/PayPay/);
  assert.match(app.innerHTML,/disabled>精算締め/);
  load({...data,sessions:[{...old,settlement:ledger},{...latest,settlement:ledger,settled_at:'2026-12-01'}]});
  assert.match(app.innerHTML,/精算締め完了/);
  assert.doesNotMatch(app.innerHTML,/data-form="settlement"/);
  const active={...latest,closed:false};
  const live=fixture([active]);live.members[0].inactive=1;
  live.members.push({id:5,group_id:1,member_no:'0005',name:'選手5'});
  load(live);run("setView('entry')");
  assert.doesNotMatch(app.innerHTML,/<option value="1"[^>]*>0001 選手1/);
  assert.match(app.innerHTML,/<option value="5"[^>]*>0005 選手5/);
  run("setView('record')");assert.match(app.innerHTML,/選手1/);
});

test('source-confirmed irregular rows contribute cumulative scores but not invented per-round ranks',()=>{
  const {run,load}=launch();
  const data=fixture([session(11,1,'2026-10-21',true)]);
  data.rounds.push({id:100,table_id:11,number:2,mode:'direct',review_reason:'不整合',confirmed_at:'2026-12-19',entries:[{memberId:1,rank:null,points:7,chips:0,totalValue:350}]});
  load(data);run("setView('ranking')");
  assert.equal(run('applicableRounds().length'),2);
  assert.equal(run('summarize(applicableRounds())[0].points'),37);
  assert.equal(run('summarize(applicableRounds())[0].rankedPoints'),30);
  assert.equal(run('summarize(applicableRounds())[0].count'),1);
  assert.equal(run('summarize(applicableRounds())[0].first'),1);
});

test('table names are independent of internal numbers; entry and table history appear before secondary details',()=>{
  const {app,run,load}=launch();
  const data=fixture([session(11,1,'2026-12-19',false)]);
  data.tables[0].number=4;data.tables[0].label='A卓';
  data.tables.push({id:88,session_id:11,number:5,label:'東卓',closed:false});
  load(data);run("setView('entry')");
  assert.match(app.innerHTML,/>A卓<\/button>/);
  assert.match(app.innerHTML,/>東卓<\/button>/);
  assert.doesNotMatch(app.innerHTML,/4卓|5卓/);
  assert.match(app.innerHTML,/data-form="table-rename"/);
  const at=x=>app.innerHTML.indexOf(x);
  assert.ok(at('id="round-form"')<at('A卓の半荘履歴'));
  assert.ok(at('A卓の半荘履歴')<at('＋ 卓を追加'));
  assert.ok(at('id="live"')<at('class="score-input'));
  assert.doesNotMatch(app.innerHTML,/合計PT|会期の合計成績|合計額/);
  assert.match(app.innerHTML,/entry-round-points/);
  assert.equal(run('nextTableLabel()'),'B卓');
  run("setView('record')");
  assert.match(app.innerHTML,/合計PT/);
  assert.doesNotMatch(app.innerHTML,/<th class="num">半荘<\/th>/);
});

test('entry displays only selected-table final points chronologically; last mode and table survive navigation and reload',()=>{
  const storage=new Map();
  let ui=launch(storage);
  const data=fixture([session(11,1,'2026-12-19',false)]);
  data.tables.push({id:88,session_id:11,number:2,label:'南卓',closed:false});
  const pts=values=>calculate({...defaults(),mode:'direct'},values.map((score,i)=>({memberId:i+1,score})));
  data.rounds.push({id:101,table_id:88,number:2,mode:'direct',entries:pts([81,9,-30,-60])},{id:102,table_id:88,number:1,mode:'direct',entries:pts([72,8,-20,-60])});
  ui.load(data);ui.run("setView('entry')");
  assert.match(ui.app.innerHTML,/<option value="direct" selected>最終ポイント/);
  assert.match(ui.app.innerHTML,/第1半荘/);
  assert.doesNotMatch(ui.app.innerHTML,/data-edit="101"|data-edit="102"/);
  ui.run('chooseTable(88)');
  const html=ui.app.innerHTML;
  assert.match(html,/南卓の半荘履歴/);
  assert.equal((html.match(/<summary class="entry-round-line">/g)||[]).length,2);
  assert.equal((html.match(/<details class="entry-round /g)||[]).length,2);
  assert.match(html,/<span class="entry-round-number" aria-label="第1半荘"/);
  assert.match(html,/<span class="entry-round-points" data-players="4">/);
  assert.match(html,/<\/summary>\s*<p class="entry-round-full-names">/);
  assert.match(html,/data-history="102"/);
  assert.match(html,/data-void="102"/);
  assert.match(html,/data-delete="rounds"/);
  assert.ok(html.indexOf('data-edit="102"')<html.indexOf('data-edit="101"'));
  assert.doesNotMatch(html,/data-edit="11"|合計額|合計PT/);
  assert.match(html,/\+72/);assert.match(html,/\+81/);
  ui.run("remember('mode','raw');setView('record');chooseTable(11);setView('ranking');setView('entry')");
  assert.equal(ui.run('tableId'),88);
  assert.match(ui.app.innerHTML,/<option value="raw" selected>終了時の素点/);
  ui=launch(storage);ui.load(data);ui.run("setView('entry')");
  assert.equal(ui.run('tableId'),88);
  assert.match(ui.app.innerHTML,/<option value="raw" selected>終了時の素点/);
  // Editing a points round must retain the originally recorded input mode.
  ui.run('editId=102;render()');
  assert.match(ui.app.innerHTML,/<option value="direct" selected>最終ポイント/);
  // A remembered table from another session/deleted table is not selected.
  ui.load({...data,tables:data.tables.slice(0,1),rounds:data.rounds.slice(0,1)});
  assert.equal(ui.run('tableId'),11);
});

test('only a blank D score is filled, with a matching total; manual D and three-player scores never change',()=>{
  const {run}=launch();
  assert.equal(run("fourthScore([30,10,-15,null],defaults(),'direct')"),-25);
  assert.equal(run("fourthScore([40000,30000,20000,null],defaults(),'raw')"),10000);
  assert.equal(run("fourthScore([30,10,-40,null],defaults(),'direct')"),0);
  assert.equal(run("fourthScore([30,10,-15,0],defaults(),'direct')"),null);
  assert.equal(run("fourthScore([30,10,-15,-26],defaults(),'direct')"),null);
  assert.equal(run("fourthScore([30,null,-15,null],defaults(),'direct')"),null);
  assert.equal(run("fourthScore([30.1,10,-15,null],defaults(),'direct')"),null);
  assert.equal(run("fourthScore([30,10,-15,NaN],defaults(),'direct')"),null);
  assert.equal(run("fourthScore([30,10,null],defaults(3),'direct')"),null);
  const form=(scores,bad=false)=>`({values:{member:['1','2','3','4'],score:${JSON.stringify(scores)}},querySelectorAll:()=>[0,1,2,3].map(i=>({validity:{badInput:i===3&&${bad}}}))})`;
  const actual=(scores,bad=false)=>JSON.parse(run(`JSON.stringify(readRound(${form(scores,bad)},defaults(),'direct'))`));
  assert.deepEqual(actual(['30','10','-15','']).entries.map(e=>e.score),[30,10,-15,-25]);
  assert.deepEqual(actual(['30','10','-15','0']).entries.map(e=>e.score),[30,10,-15,0]);
  assert.equal(actual(['30','10','-15',''],true).auto,null);
  // While D stays blank, changed A/B/C values produce the newly calculated D.
  assert.equal(actual(['31','10','-15','']).entries[3].score,-26);
});

test('sign toggle is available on all score and chip inputs; blank, zero and invalid inputs are unchanged',()=>{
  const {app,run,load}=launch();
  const data=fixture([session(11,1,'2026-12-19',false)]);
  load(data);run("setView('entry')");
  assert.equal((app.innerHTML.match(/aria-label="[ABCD]の点数の符号を反転"/g)||[]).length,4);
  assert.equal((app.innerHTML.match(/data-toggle-sign/g)||[]).length,8);
  assert.match(app.innerHTML,/<button type="button" class="sign-toggle" data-toggle-sign/);
  const flip=(v,bad=false)=>JSON.parse(run(`(()=>{const i={value:${JSON.stringify(v)},validity:{badInput:${bad}}};return JSON.stringify([flipSign(i),i.value]);})()`));
  assert.deepEqual(flip('25'),[true,'-25']);
  assert.deepEqual(flip('-25'),[true,'25']);
  assert.deepEqual(flip('25000'),[true,'-25000']);
  assert.deepEqual(flip('0'),[false,'0']);
  assert.deepEqual(flip(''),[false,'']);
  assert.deepEqual(flip('12',true),[false,'12']);
  assert.deepEqual(flip('abc'),[false,'abc']);
  run("remember('mode','raw');render()");
  assert.equal((app.innerHTML.match(/aria-label="[ABCD]の点数の符号を反転"/g)||[]).length,4);
});

test('current results display net session chips and inclusive yen totals exactly once',()=>{
  const {app,run,load}=launch();
  const old=session(11,1,'2026-10-21',true),live=session(22,2,'2026-12-19',false);
  const data=fixture([old,live]);
  data.chips=[
    {session_id:11,member_id:1,chips:50},{session_id:11,member_id:2,chips:-50},
    {session_id:22,member_id:1,chips:4},{session_id:22,member_id:2,chips:-4}];
  load(data);
  assert.match(app.innerHTML,/チップ<br><small>枚<\/small>/);
  assert.match(app.innerHTML,/1枚 200円/);
  const rows=run('summarize(state.rounds.filter(r=>r.table_id===22),state.chips.filter(c=>c.session_id===22))');
  assert.equal(rows[0].chips,4);
  assert.equal(rows[0].value,2300); // 30PT × 50 + 4 × 200
  assert.equal(rows[1].chips,-4);
  assert.equal(rows[1].value,-300); // 10PT × 50 - 4 × 200
  assert.equal(rows[2].chips,0);
  assert.equal(rows.reduce((total,r)=>total+r.value,0),0);
  assert.match(app.innerHTML,/class="num chip-value"><span class="positive">\+4<\/span>/);
  assert.match(app.innerHTML,/class="num chip-value"><span class="negative">-4<\/span>/);
  assert.match(app.innerHTML,/\+2,300円/);
  assert.match(app.innerHTML,/-300円/);
  // Other sessions keep their own configured rate.
  data.sessions[1].config={...defaults(),chipRate:100};
  load(data);
  assert.match(app.innerHTML,/1枚 100円/);
  assert.match(app.innerHTML,/\+1,900円/);
  data.sessions[1].config={...defaults(),chips:false,chipRate:0};
  data.chips=data.chips.filter(c=>c.session_id===11);
  load(data);
  assert.doesNotMatch(app.innerHTML,/col-chips|chip-value|1枚 100円/);
});
