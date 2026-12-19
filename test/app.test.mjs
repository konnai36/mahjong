import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {defaults,calculate} from '../scoring.mjs';
import {createApp} from '../server.mjs';

const es=(scores,ids=[1,2,3,4])=>scores.map((score,i)=>({memberId:ids[i],score}));
test('4人: 25,000持ち30,000返し、10-30ウマ・オカ・換算',()=>{
  const rows=calculate(defaults(),es([40000,30000,20000,10000]));
  assert.deepEqual(rows.map(r=>r.points),[60,10,-20,-50]);
  assert.equal(rows.reduce((s,e)=>s+e.points,0),0);
  assert.deepEqual(rows.map(r=>r.totalValue),[3000,500,-1000,-2500]);
});
test('3人・同点入力順・直接ポイントと検証',()=>{
  assert.deepEqual(calculate(defaults(3),es([45000,35000,25000],[1,2,3])).map(e=>e.points),[40,-5,-35]);
  assert.deepEqual(calculate(defaults(),es([25000,25000,25000,25000])).map(e=>e.rank),[1,2,3,4]);
  assert.deepEqual(calculate({...defaults(),mode:'direct'},es([20.5,5.1,-10,-15.6]),{legacy:true}).map(e=>e.points),[20.5,5.1,-10,-15.6]);
  assert.throws(()=>calculate({...defaults(),mode:'direct'},es([20.5,5.1,-10,-15.6])),/整数/);
  assert.throws(()=>calculate(defaults(),es([25000,25000,25000,24900])),/合計/);
  assert.throws(()=>calculate(defaults(),es([25000,25000,25000,25000],[1,1,3,4])),/複数/);
});

test('HTTP/SQLite: 会、開催回、卓、種別混在、訂正、チップ、閉鎖・再開、永続化',async t=>{
  const root=mkdtempSync(join(tmpdir(),'mahjong-test-')),dbPath=join(root,'db.sqlite');
  let server=createApp({dbPath,environment:'preview'});
  const listen=()=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  await listen();
  t.after(async()=>{if(server.listening)await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});});
  async function req(path,method='GET',data,status=method==='POST'?201:200,headers={}){
    const response=await fetch('http://127.0.0.1:'+server.address().port+path,{method,headers:{...(data?{'Content-Type':'application/json'}:{}),...headers},body:data?JSON.stringify(data):undefined});
    const payload=await response.json();
    assert.equal(response.status,status,JSON.stringify(payload));return payload;
  }
  assert.equal((await req('/health')).environment,'preview');
  const g=(await req('/api/groups','POST',{name:'麻雀仲間'})).id;
  const ids=[];
  for(const name of ['A','B','C','D','E'])ids.push((await req('/api/members','POST',{groupId:g,name})).id);
  const c=(await req('/api/clubs','POST',{groupId:g,name:'テスト会',config:{...defaults(),chips:true,chipRate:100}})).id;
  const s=(await req('/api/sessions','POST',{clubId:c,date:'2026-12-19'})).id;
  await req('/api/sessions','POST',{clubId:c,date:'2026-12-20'},409);
  const ta=(await req('/api/tables','POST',{sessionId:s})).id,tb=(await req('/api/tables','POST',{sessionId:s})).id;
  const raw={tableId:ta,mode:'raw',entries:es([40000,30000,20000,10000],ids.slice(0,4)),requestId:'test-round-001'};
  const round=await req('/api/rounds','POST',raw);
  assert.equal(round.number,1);
  assert.equal((await req('/api/rounds','POST',raw)).duplicate,true);
  const direct={tableId:ta,mode:'direct',entries:es([45,5,-10,-40],ids.slice(0,4)),requestId:'test-round-002'};
  assert.equal((await req('/api/rounds','POST',direct)).number,2);
  assert.equal((await req('/api/rounds','POST',{...raw,tableId:tb,requestId:'test-round-003'})).number,1);
  await req('/api/rounds','POST',{...raw,requestId:'test-invalid-1',entries:es([40000,30000,20000,9000],ids.slice(0,4))},400);
  await req('/api/rounds/'+round.id,'PUT',{mode:'raw',version:1,entries:es([41000,29000,20000,10000],ids.slice(0,4))});
  await req('/api/rounds/'+round.id,'PUT',{mode:'raw',version:1,entries:raw.entries},409);
  await req('/api/rounds/'+round.id+'/void','POST',{version:2});
  await req('/api/rounds/'+round.id+'/restore','POST',{version:3});
  assert.equal((await req('/api/rounds/'+round.id+'/history')).length,4);
  await req('/api/sessions/'+s+'/chips','POST',{chips:[{memberId:ids[0],chips:3},{memberId:ids[1],chips:-3}]});
  await req('/api/sessions/'+s+'/chips','POST',{chips:[{memberId:ids[0],chips:2}]},400);
  await req('/api/clubs/'+c,'PUT',{name:'テスト会',config:{...defaults(),rate:100}});
  let snapshot=await req('/api/state');
  assert.equal(snapshot.sessions[0].config.rate,50);
  assert.equal(snapshot.chips.length,2);
  assert.equal((await req('/api/tables/'+ta+'/close','POST',{})).sessionClosed,false);
  await req('/api/rounds','POST',{...raw,requestId:'test-round-004'},409);
  assert.equal((await req('/api/tables/'+tb+'/close','POST',{})).sessionClosed,true);
  await req('/api/tables','POST',{sessionId:s},409);
  await req('/api/sessions/'+s+'/chips','POST',{chips:[]},409);
  await req('/api/rounds/'+round.id,'PUT',{mode:'raw',version:4,entries:raw.entries},409);
  await req('/api/sessions/'+s+'/reopen','POST',{});
  await req('/api/rounds/'+round.id,'PUT',{mode:'raw',version:4,entries:raw.entries});
  await req('/api/settings','PUT',{rankFrame:false,rankGroupSize:6});
  await req('/api/sessions/'+s+'/close','POST',{},409);
  await req('/api/tables/'+ta+'/close','POST',{});
  await req('/api/tables/'+tb+'/close','POST',{});
  const s2=(await req('/api/sessions','POST',{clubId:c,date:'2026-12-20'})).id;
  await req('/api/sessions/'+s+'/reopen','POST',{},409);
  await req('/api/groups','POST',{name:'無効'},403,{Origin:'https://evil.invalid'});
  await new Promise(r=>server.close(r));
  server=createApp({dbPath,environment:'production'});await listen();
  snapshot=await req('/api/state');
  assert.equal(snapshot.rounds.length,3);assert.equal(snapshot.chips.length,2);
  assert.equal(snapshot.settings.rankGroupSize,6);assert.equal(snapshot.settings.rankFrame,false);
  assert.equal(snapshot.sessions.find(x=>x.id===s2).config.rate,100);
  assert.equal(snapshot.sessions.find(x=>x.id===s).closed,1);
});

test('v0.2: member numbers, import transaction, deletion guard, rules, table settings',async t=>{
  const {openStore}=await import('../store.mjs');
  const s=openStore(':memory:');t.after(()=>s.close());
  const act=(method,path,b)=>s.mutate(method,path,b);
  const groupId=act('POST','/api/groups',{name:'麻雀2026'}).id;
  assert.match(s.state().groups[0].rules_text,/４人打ちルール/);
  const old=act('POST','/api/members',{groupId,name:'Player A'});
  assert.equal(old.memberNo,'0033');
  const roster=[{memberNo:'0001',name:'Player A'},{memberNo:'0002',name:'Player B'},{memberNo:'0003',name:'Player C'},{memberNo:'0004',name:'Player D'}];
  const dry=act('POST','/api/import/roster',{groupId,members:roster,dryRun:true});
  assert.equal(dry.renumbered,1);assert.equal(s.state().members.length,1);
  assert.throws(()=>act('POST','/api/import/roster',{groupId,members:roster}),/取込/);
  assert.equal(act('POST','/api/import/roster',{groupId,members:roster,confirm:'取込'}).added,3);
  assert.equal(s.state().members[0].id,old.id);
  assert.equal(s.state().members[0].member_no,'0001');
  assert.throws(()=>act('POST','/api/members',{groupId,name:'Other',memberNo:'0001'}),/使用済/);
  const clubId=act('POST','/api/clubs',{groupId,name:'Test',config:defaults()}).id;
  const sessionId=act('POST','/api/sessions',{clubId,date:'2026-12-19'}).id;
  const tableId=act('POST','/api/tables',{sessionId,gameType:'east',rateOverride:100}).id;
  const ids=s.state().members.map(m=>m.id);
  let round=act('POST','/api/rounds',{tableId,mode:'direct',entries:es([30,10,-10,-30],ids),requestId:'test-v2-round-1'});
  assert.equal(s.state().rounds[0].entries[0].totalValue,3000);
  assert.throws(()=>act('PUT','/api/tables/'+tableId,{gameType:'east-south',rateOverride:50}),/半荘登録後/);
  assert.throws(()=>act('DELETE','/api/rounds/'+round.id,{confirm:'wrong',version:1}),/削除/);
  assert.throws(()=>act('DELETE','/api/members/'+ids[0],{confirm:'削除'}),/使用されている/);
  act('DELETE','/api/rounds/'+round.id,{confirm:'削除',version:1});
  assert.equal(s.state().rounds.length,0);
  round=act('POST','/api/rounds',{tableId,mode:'direct',entries:es([30,10,-10,-30],ids),requestId:'test-v2-round-2'});
  assert.equal(round.number,1);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM deletion_log').get().n,1);
  act('DELETE','/api/sessions/'+sessionId,{confirm:'削除'});
  assert.equal(s.state().rounds.length,0);assert.equal(s.state().tables.length,0);
  const history=[{sourceKey:'fixture-day',number:1,date:'2025-01-25',title:'Historical test',config:{...defaults(),mode:'direct'},
    tables:[{label:'Former table',rounds:[{sourceRef:'Historical!D8',entries:roster.map((m,i)=>({memberNo:m.memberNo,points:[30,10,-10,-30][i]}))}]}],
    chips:[{memberNo:'0001',chips:1},{memberNo:'0002',chips:-1}]}];
  assert.equal(act('POST','/api/import/history',{clubId,sessions:history,dryRun:true}).roundCount,1);
  assert.equal(s.state().sessions.length,0);
  assert.equal(act('POST','/api/import/history',{clubId,sessions:history,confirm:'取込'}).roundCount,1);
  assert.equal(act('POST','/api/import/history',{clubId,sessions:history,confirm:'取込'}).skipped,1);
  assert.equal(s.state().sessions[0].closed,1);
  assert.equal(s.state().rounds[0].source_ref,'Historical!D8');
  assert.equal(s.state().chips.length,2);
  act('DELETE','/api/groups/'+groupId,{confirm:'削除'});
  assert.equal(s.state().groups.length,0);assert.equal(s.state().members.length,0);assert.equal(s.state().sessions.length,0);
});

test('v1 existing DB is backed up and internal members remain stable during migration',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {openStore}=await import('../store.mjs');
  const {readdirSync}=await import('node:fs');
  const root=mkdtempSync(join(tmpdir(),'otsuki-v1-')),dbPath=join(root,'mahjong.db');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const old=new DatabaseSync(dbPath);
  old.exec("CREATE TABLE user_groups(id INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE); CREATE TABLE members(id INTEGER PRIMARY KEY,group_id INTEGER NOT NULL REFERENCES user_groups(id),name TEXT NOT NULL,UNIQUE(group_id,name)); INSERT INTO user_groups VALUES(1,'麻雀２０２６'); INSERT INTO members VALUES(7,1,'Player A'); PRAGMA user_version=1;");
  old.close();
  const store=openStore(dbPath);
  assert.equal(store.state().members[0].id,7);
  assert.equal(store.state().members[0].member_no,'0033');
  assert.match(store.state().groups[0].rules_text,/４人打ちルール/);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version,6);
  store.close();
  const backup=readdirSync(root).find(n=>n.includes('.pre-v2-'));
  assert.ok(backup,'migration backup exists');
  const check=new DatabaseSync(join(root,backup));assert.equal(check.prepare('SELECT id FROM members').get().id,7);check.close();
});

test('complete history preserves anomalous source rounds for review and later sessions',async t=>{
  const {openStore}=await import('../store.mjs');
  const s=openStore(':memory:');t.after(()=>s.close());
  const post=(path,b)=>s.mutate('POST',path,b);
  const groupId=post('/api/groups',{name:'麻雀２０２６'}).id;
  const roster=Array.from({length:5},(_,i)=>({memberNo:String(i+1).padStart(4,'0'),name:'Player '+(i+1)}));
  post('/api/import/roster',{groupId,members:roster,confirm:'取込'});
  const clubId=post('/api/clubs',{groupId,name:'Historical',config:defaults()}).id;
  const current=post('/api/sessions',{clubId,date:'2026-12-19'}).id;
  const entry=(scores)=>scores.map((points,i)=>({memberNo:roster[i].memberNo,points}));
  const session={sourceKey:'complete-fixture',number:1,date:'2025-01-25',title:'Historical',config:{...defaults(),mode:'direct'},tables:[{rounds:[
    {sourceRef:'A1',entries:entry([30,10,-10,-30])},
    {sourceRef:'A2',entries:entry([25,15,5,-20,-65])},
    {sourceRef:'A3',entries:entry([30,10,-10])}
  ]}],chips:[]};
  const data={clubId,sessions:[],heldSessions:[{session,issues:[{kind:'round',sourceRef:'A2'},{kind:'round',sourceRef:'A3'}]}],renumberExisting:true};
  // A file can contain only held sessions (when importing remaining history).
  data.sessions=[{...session,sourceKey:'other',number:2,date:'2025-02-25',tables:[{rounds:[session.tables[0].rounds[0]]}]}];
  const dry=post('/api/import/history',{...data,dryRun:true});
  assert.equal(dry.reviewCount,2);assert.equal(dry.renumbered,1);
  assert.equal(s.state().sessions.length,1);
  const result=post('/api/import/history',{...data,confirm:'取込'});
  assert.equal(result.roundCount,4);assert.equal(s.state().sessions.find(x=>x.id===current).number,3);
  let review=s.state().rounds.find(r=>r.source_ref==='A2');
  assert.equal(review.entries.length,5);assert.equal(review.entries[4].score,-65);assert.ok(review.review_reason);
  assert.equal(post('/api/import/history',{...data,confirm:'取込'}).skipped,2);
  post('/api/sessions/'+current+'/close',{});
  const old=s.state().sessions.find(x=>x.number===1);
  post('/api/sessions/'+old.id+'/reopen',{});
  s.mutate('PUT','/api/rounds/'+review.id,{mode:'direct',version:1,entries:es([30,10,-10,-30],s.state().members.slice(0,4).map(m=>m.id))});
  review=s.state().rounds.find(r=>r.id===review.id);assert.equal(review.review_reason,'');
  assert.equal(s.history(review.id).at(-1).payload.entries.length,5);
});

test('settlement lifecycle, precise amounts, inactive participants and immutable final close',async t=>{
  const {openStore}=await import('../store.mjs');
  const s=openStore(':memory:');t.after(()=>s.close());
  const act=(method,path,b={})=>s.mutate(method,'/api/'+path,b);
  const gid=act('POST','groups',{name:'Test'}).id;
  const ids=['A','B','C','D','E'].map(name=>act('POST','members',{groupId:gid,name}).id);
  const cid=act('POST','clubs',{groupId:gid,name:'Club',config:defaults()}).id;
  const sid=act('POST','sessions',{clubId:cid,date:'2026-12-19'}).id;
  const tid=act('POST','tables',{sessionId:sid,rateOverride:50}).id;
  const raw={tableId:tid,mode:'direct',entries:es([30,10,-10,-30],ids.slice(0,4)),requestId:'settlement-round-1'};
  const rid=act('POST','rounds',raw).id;
  act('PUT','members/'+ids[0],{inactive:true});
  assert.equal(s.state().members[0].inactive,1);
  assert.throws(()=>act('POST','rounds',{...raw,requestId:'settlement-round-new'}),/インアクティブ/);
  // Existing participant can be retained in historical corrections.
  act('PUT','rounds/'+rid,{mode:'direct',version:1,entries:raw.entries});
  assert.throws(()=>act('POST','sessions/'+sid+'/settlement-close',{version:0,confirm:'精算締め'}),/全卓/);
  act('POST','sessions/'+sid+'/chips',{chips:[{memberId:ids[0],chips:2},{memberId:ids[1],chips:-2}]});
  assert.equal(act('POST','tables/'+tid+'/close').sessionClosed,true);
  let ledger=s.state().sessions[0].settlement;
  assert.deepEqual(ledger.entries.map(e=>e.amountMilli),[1900000,100000,-500000,-1500000]);
  assert.equal(ledger.entries[0].paid,false);
  const payment=(e,extra={})=>act('POST','sessions/'+sid+'/settlement',{memberId:e.memberId,amountMilli:e.amountMilli,version:ledger.version,previousPaidAt:e.paidAt,paid:true,...extra});
  assert.throws(()=>act('POST','sessions/'+sid+'/settlement-close',{version:0,confirm:'精算締め'}),/全参加者/);
  assert.throws(()=>payment(ledger.entries[0],{amountMilli:1}),/精算額/);
  payment(ledger.entries[0],{note:'PayPay'});
  assert.throws(()=>payment(ledger.entries[0]),/他の端末/);
  assert.equal(s.state().sessions[0].settlement.entries[0].note,'PayPay');
  act('POST','sessions/'+sid+'/reopen');
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM settlements').get().n,0);
  assert.match(s.db.prepare("SELECT payload FROM operations WHERE action='session-reopen'").get().payload,/PayPay/);
  act('POST','tables/'+tid+'/close');
  assert.throws(()=>payment(ledger.entries[0]),/状態が変わりました/);
  ledger=s.state().sessions[0].settlement;
  assert.equal(ledger.version,1);
  for(const e of ledger.entries)payment(e,{note:e.memberId===ids[0]?'現金':''});
  ledger=s.state().sessions[0].settlement;
  assert.ok(ledger.entries.every(e=>e.paid));
  payment(ledger.entries[0],{paid:false});
  assert.throws(()=>act('POST','sessions/'+sid+'/settlement-close',{version:1,confirm:'精算締め'}),/全参加者/);
  ledger=s.state().sessions[0].settlement;payment(ledger.entries[0]);
  assert.throws(()=>act('POST','sessions/'+sid+'/settlement-close',{version:1,confirm:'wrong'}),/確認欄/);
  act('POST','sessions/'+sid+'/settlement-close',{version:1,confirm:'精算締め'});
  assert.ok(s.state().sessions[0].settled_at);
  for(const [method,path,b] of [
    ['POST','sessions/'+sid+'/reopen',{}],['POST','sessions/'+sid+'/settlement',{version:1}],['POST','sessions/'+sid+'/chips',{chips:[]}],
    ['PUT','sessions/'+sid,{config:defaults(),date:'2026-12-20'}],['POST','tables',{sessionId:sid}],['POST','tables/'+tid+'/reopen',{}],
    ['PUT','rounds/'+rid,{version:2,mode:'direct',entries:raw.entries}],['DELETE','rounds/'+rid,{confirm:'削除',version:2}],
    ['DELETE','tables/'+tid,{confirm:'削除'}],['DELETE','sessions/'+sid,{confirm:'削除'}],['DELETE','clubs/'+cid,{confirm:'削除'}],['DELETE','groups/'+gid,{confirm:'削除'}]
  ])assert.throws(()=>act(method,path,b),e=>e.status===409);
  assert.equal(s.state().rounds.length,1);assert.equal(s.state().members.length,5);
  act('PUT','members/'+ids[0],{inactive:false});
  assert.equal(s.state().members[0].inactive,0);
});

test('historical cumulative confirmation preserves source/ranks and validates zero sum, version and correct date',async t=>{
  const {openStore}=await import('../store.mjs');const s=openStore(':memory:');t.after(()=>s.close());
  const post=(path,b)=>s.mutate('POST','/api/'+path,b);
  const gid=post('groups',{name:'Source'}).id;
  const roster=Array.from({length:4},(_,i)=>({memberNo:String(i+1).padStart(4,'0'),name:'Member '+i}));
  post('import/roster',{groupId:gid,members:roster,confirm:'取込'});
  const cid=post('clubs',{groupId:gid,name:'Historical',config:defaults()}).id;
  const entries=xs=>xs.map((points,i)=>({memberNo:roster[i].memberNo,points}));
  const session={sourceKey:'balanced-fixture',number:1,date:'2026-10-17',config:{...defaults(),mode:'direct'},tables:[{rounds:[
    {sourceRef:'A1',entries:entries([30,10,-10,-30])},
    {sourceRef:'A2',entries:entries([20,-10,-5,-10])},
    {sourceRef:'A3',entries:entries([-30,20,10,5])}
  ]}]};
  post('import/history',{clubId:cid,sessions:[],heldSessions:[{session,issues:[{kind:'round',sourceRef:'A2'},{kind:'round',sourceRef:'A3'}]}],confirm:'取込'});
  let snapshot=s.state(),sid=snapshot.sessions[0].id;
  const versions=snapshot.rounds.filter(r=>r.review_reason).map(r=>({id:r.id,version:r.version}));
  assert.ok(snapshot.sessions[0].settlement.blocked);
  const body={rounds:versions,date:'2026-10-21',confirm:'原本確定'};
  assert.throws(()=>post('sessions/'+sid+'/confirm-history',{...body,rounds:versions.slice(0,1)}),/変更/);
  assert.throws(()=>post('sessions/'+sid+'/confirm-history',{...body,confirm:'wrong'}),/確認欄/);
  assert.equal(post('sessions/'+sid+'/confirm-history',body).confirmed,2);
  snapshot=s.state();
  assert.equal(snapshot.sessions[0].date,'2026-10-21');
  assert.equal(snapshot.sessions[0].closed,1);assert.equal(snapshot.sessions[0].settled_at,null);
  assert.equal(snapshot.sessions[0].settlement.blocked,'');
  assert.deepEqual(snapshot.sessions[0].settlement.entries.map(e=>e.amountMilli),[1000000,1000000,-250000,-1750000]);
  assert.ok(snapshot.rounds.filter(r=>r.review_reason).every(r=>r.confirmed_at&&r.entries.every(e=>e.rank===null)));
  assert.deepEqual(snapshot.rounds[1].entries.map(e=>e.score),[20,-10,-5,-10]);
  assert.throws(()=>post('sessions/'+sid+'/confirm-history',body),/ありません/);
});

test('rename a registered table without changing number, results, or table rules',async t=>{
  const {openStore}=await import('../store.mjs');const s=openStore(':memory:');t.after(()=>s.close());
  const post=(path,b)=>s.mutate('POST','/api/'+path,b);
  const gid=post('groups',{name:'Rename'}).id;
  const ids=['A','B','C','D'].map(name=>post('members',{groupId:gid,name}).id);
  const cid=post('clubs',{groupId:gid,name:'Club',config:defaults()}).id;
  const sid=post('sessions',{clubId:cid,date:'2026-12-19'}).id;
  const tid=post('tables',{sessionId:sid,label:'A卓',rateOverride:100,gameType:'east'}).id;
  const rid=post('rounds',{tableId:tid,mode:'direct',entries:es([30,10,-10,-30],ids),requestId:'rename-round-1'}).id;
  post('tables/'+tid+'/rename',{label:'東卓'});
  const data=s.state();
  assert.equal(data.tables[0].label,'東卓');
  assert.equal(data.tables[0].number,1);
  assert.equal(data.tables[0].rate_override,100);
  assert.equal(data.tables[0].game_type,'east');
  assert.equal(data.rounds[0].id,rid);
  assert.equal(data.rounds[0].entries[0].totalValue,3000);
  assert.throws(()=>post('tables/'+tid+'/rename',{label:''}),e=>e.status===400);
  post('tables/'+tid+'/close',{});
  assert.throws(()=>post('tables/'+tid+'/rename',{label:'閉鎖後'}),e=>e.status===409);
});

test('v6 五捨六入・整数PT・トップの端数調整・順位・旧計算の維持',()=>{
  const raw=es([40000,25600,25500,8900]);
  const current=calculate(defaults(),raw);
  assert.deepEqual(current.map(e=>e.points),[60,6,-15,-51]);
  assert.equal(current.reduce((a,e)=>a+e.points,0),0);
  assert.deepEqual(current.map(e=>e.rank),[1,2,3,4]);
  assert.deepEqual(calculate(defaults(),raw,{legacy:true}).map(e=>e.points),[60,5.6,-14.5,-51.1]);
  assert.deepEqual(calculate(defaults(),es([41900,25500,25600,7000])).map(e=>e.points),[62,-15,6,-53]);
  const neg=calculate(defaults(),es([60000,25500,15000,-500]));
  assert.equal(neg.reduce((a,e)=>a+e.points,0),0);
  assert.ok(neg.every(e=>Number.isInteger(e.points)));
  const three=calculate(defaults(3),es([55500,25500,24000],[1,2,3]));
  assert.equal(three.reduce((a,e)=>a+e.points,0),0);
  assert.ok(three.every(e=>Number.isInteger(e.points)));
});

test('v6 round deletion closes gaps separately by table; replay numbers and old scores remain stable',async t=>{
  const {openStore}=await import('../store.mjs');
  const {DatabaseSync}=await import('node:sqlite');
  const {readdirSync}=await import('node:fs');
  const root=mkdtempSync(join(tmpdir(),'otsuki-v6-')),dbPath=join(root,'db.sqlite');
  let s=openStore(dbPath);
  t.after(()=>{s.close();rmSync(root,{recursive:true,force:true});});
  const act=(method,path,b={})=>s.mutate(method,'/api/'+path,b);
  const gid=act('POST','groups',{name:'Test'}).id;
  const ids=['A','B','C','D'].map(name=>act('POST','members',{groupId:gid,name}).id);
  const cid=act('POST','clubs',{groupId:gid,name:'Club',config:defaults()}).id;
  const sid=act('POST','sessions',{clubId:cid,date:'2026-12-19'}).id;
  const tid=act('POST','tables',{sessionId:sid}).id;
  const tid2=act('POST','tables',{sessionId:sid}).id;
  const body=(i,tableId=tid)=>({tableId,mode:'raw',entries:es([40000,25600,25500,8900],ids),requestId:'v6-round-test-'+i});
  const a=act('POST','rounds',body(1)),b=act('POST','rounds',body(2)),c=act('POST','rounds',body(3)),d=act('POST','rounds',body(4,tid2));
  assert.deepEqual([a.number,b.number,c.number,d.number],[1,2,3,1]);
  // Simulate a v5 database containing these same unrounded raw scores.
  s.close();
  const old=new DatabaseSync(dbPath);
  old.exec('ALTER TABLE rounds DROP COLUMN scoring_version; PRAGMA user_version=5;');old.close();
  s=openStore(dbPath);
  assert.ok(readdirSync(root).some(n=>n.includes('.pre-v6-')));
  assert.deepEqual(s.state().rounds.find(r=>r.id===a.id).entries.map(e=>e.points),[60,5.6,-14.5,-51.1]);
  act('DELETE','rounds/'+b.id,{confirm:'削除',version:1});
  const nums=()=>s.state().rounds.filter(r=>r.table_id===tid).map(r=>r.number);
  assert.deepEqual(nums(),[1,2]);
  assert.equal(act('POST','rounds',body(3)).number,2);
  act('DELETE','rounds/'+a.id,{confirm:'削除',version:1});
  assert.deepEqual(nums(),[1]);
  assert.equal(act('POST','rounds',body(5)).number,2);
  assert.deepEqual(nums(),[1,2]);
  assert.equal(s.state().rounds.find(r=>r.id===d.id).number,1);
  assert.equal(s.db.prepare('SELECT number FROM rounds WHERE id=?').get(c.id).number,3);
  assert.throws(()=>act('POST','rounds',{...body(6),mode:'direct',entries:es([30.1,9.9,-10,-30],ids)}),/整数/);
  act('PUT','rounds/'+c.id,{mode:'raw',version:1,entries:body(3).entries});
  assert.deepEqual(s.state().rounds.find(r=>r.id===c.id).entries.map(e=>e.points),[60,6,-15,-51]);
  act('POST','tables/'+tid+'/close');
  act('POST','tables/'+tid2+'/close');
  const ledger=s.state().sessions[0].settlement;
  assert.equal(ledger.blocked,'');
  assert.deepEqual(ledger.entries.map(e=>e.amountMilli),[9000000,880000,-2225000,-7655000]);
});
