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
function launch(){
  const app={innerHTML:'',textContent:''};
  const node={textContent:'',disabled:false,title:''};
  const context=vm.createContext({
    defaults,calculate,console,document:{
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

test('table names are independent of internal numbers; entry and current totals appear before secondary details',()=>{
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
  assert.ok(at('id="round-form"')<at('会期の合計成績'));
  assert.ok(at('会期の合計成績')<at('半荘記録・訂正'));
  assert.ok(at('id="live"')<at('class="score-input'));
  assert.match(app.innerHTML,/合計PT/);
  assert.equal(run('nextTableLabel()'),'B卓');
  run("setView('record')");
  assert.match(app.innerHTML,/合計PT/);
  assert.doesNotMatch(app.innerHTML,/<th class="num">半荘<\/th>/);
});
