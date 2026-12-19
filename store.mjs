import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {configOf, calculate, invariant,defaults} from './scoring.mjs';
import {houseRulesTitle,houseRules} from './rules.mjs';

const isHouseGroup=name=>name.normalize('NFKC').trim()==='麻雀2026';

export function openStore(path) {
  const db=new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS user_groups(id INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS members(id INTEGER PRIMARY KEY,group_id INTEGER NOT NULL REFERENCES user_groups(id),name TEXT NOT NULL, UNIQUE(group_id,name));
    CREATE TABLE IF NOT EXISTS clubs(id INTEGER PRIMARY KEY,group_id INTEGER NOT NULL REFERENCES user_groups(id),name TEXT NOT NULL UNIQUE,config TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY,club_id INTEGER NOT NULL REFERENCES clubs(id),number INTEGER NOT NULL,date TEXT NOT NULL,title TEXT NOT NULL,config TEXT NOT NULL,closed INTEGER NOT NULL DEFAULT 0,closed_at TEXT, UNIQUE(club_id,number));
    CREATE TABLE IF NOT EXISTS game_tables(id INTEGER PRIMARY KEY,session_id INTEGER NOT NULL REFERENCES sessions(id),number INTEGER NOT NULL,label TEXT NOT NULL,closed INTEGER NOT NULL DEFAULT 0,closed_at TEXT, UNIQUE(session_id,number));
    CREATE TABLE IF NOT EXISTS rounds(id INTEGER PRIMARY KEY,table_id INTEGER NOT NULL REFERENCES game_tables(id),number INTEGER NOT NULL,mode TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,voided INTEGER NOT NULL DEFAULT 0,request_id TEXT UNIQUE,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(table_id,number));
    CREATE TABLE IF NOT EXISTS results(round_id INTEGER NOT NULL REFERENCES rounds(id),seat INTEGER NOT NULL,member_id INTEGER NOT NULL REFERENCES members(id),score REAL NOT NULL,PRIMARY KEY(round_id,seat), UNIQUE(round_id,member_id));
    CREATE TABLE IF NOT EXISTS revisions(id INTEGER PRIMARY KEY,round_id INTEGER NOT NULL REFERENCES rounds(id),version INTEGER NOT NULL,action TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(round_id,version));
    CREATE TABLE IF NOT EXISTS chip_adjustments(session_id INTEGER NOT NULL REFERENCES sessions(id),member_id INTEGER NOT NULL REFERENCES members(id),chips INTEGER NOT NULL,PRIMARY KEY(session_id,member_id));
    CREATE TABLE IF NOT EXISTS operations(id INTEGER PRIMARY KEY,session_id INTEGER NOT NULL REFERENCES sessions(id),table_id INTEGER REFERENCES game_tables(id),action TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS app_settings(id INTEGER PRIMARY KEY CHECK(id=1),rank_frame INTEGER NOT NULL DEFAULT 1,rank_group_size INTEGER NOT NULL DEFAULT 4);
    INSERT OR IGNORE INTO app_settings(id) VALUES(1);

    CREATE TABLE IF NOT EXISTS sequence_counters(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS member_numbers(number TEXT PRIMARY KEY,name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS deletion_log(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,target_id INTEGER NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS historical_imports(club_id INTEGER NOT NULL REFERENCES clubs(id),source_key TEXT NOT NULL,session_id INTEGER NOT NULL REFERENCES sessions(id),digest TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(club_id,source_key));
    CREATE TABLE IF NOT EXISTS historical_round_sources(round_id INTEGER PRIMARY KEY REFERENCES rounds(id),source_ref TEXT NOT NULL);

  `);
  const all=(sql,...p)=>db.prepare(sql).all(...p);
  const get=(sql,...p)=>db.prepare(sql).get(...p);
  const run=(sql,...p)=>db.prepare(sql).run(...p);
  const idOf=(r)=>Number(r.lastInsertRowid);
  function tx(fn){ db.exec('BEGIN IMMEDIATE'); try {const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;} }
  const columns=all('PRAGMA table_info(members)');
  if(!columns.some(c=>c.name==='member_no')){
    const oldMembers=all('SELECT id,name FROM members ORDER BY id');
    const existingVersion=get('PRAGMA user_version').user_version;
    if(path!==':memory:'&&existingVersion===1){
      const backup=path+'.pre-v2-'+new Date().toISOString().replace(/[:.]/g,'-')+'.bak';
      db.prepare('VACUUM INTO ?').run(backup);
      console.log('Pre-v2 SQLite backup created:',backup);
    }
    tx(()=>{
      invariant(oldMembers.length<=9967,'会員番号の上限を超えています。');
      db.exec('ALTER TABLE members ADD COLUMN member_no TEXT');
      for(const [i,m] of oldMembers.entries()){
        const no=String(i+33).padStart(4,'0');
        run('UPDATE members SET member_no=? WHERE id=?',no,m.id);
        run('INSERT INTO member_numbers(number,name) VALUES(?,?)',no,m.name);
      }
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS member_no_unique ON members(member_no);
        CREATE TRIGGER IF NOT EXISTS member_no_insert BEFORE INSERT ON members WHEN NEW.member_no IS NULL OR NEW.member_no NOT GLOB '[0-9][0-9][0-9][0-9]' OR NEW.member_no='0000' BEGIN SELECT RAISE(ABORT,'invalid member number'); END;
        CREATE TRIGGER IF NOT EXISTS member_no_update BEFORE UPDATE OF member_no ON members WHEN NEW.member_no IS NULL OR NEW.member_no NOT GLOB '[0-9][0-9][0-9][0-9]' OR NEW.member_no='0000' BEGIN SELECT RAISE(ABORT,'invalid member number'); END;
        PRAGMA user_version=2;`);
    });
  }
  if(path!==':memory:'&&get('PRAGMA user_version').user_version>=3&&!all('PRAGMA table_info(historical_round_sources)').some(c=>c.name==='review_reason')){
    const backup=path+'.pre-history-review-'+new Date().toISOString().replace(/[:.]/g,'-')+'.bak';
    db.prepare('VACUUM INTO ?').run(backup);
    console.log('Pre-history SQLite backup created:',backup);
  }
  tx(()=>{
    if(!all('PRAGMA table_info(user_groups)').some(c=>c.name==='rules_text')){
      db.exec("ALTER TABLE user_groups ADD COLUMN rules_text TEXT NOT NULL DEFAULT ''; ALTER TABLE user_groups ADD COLUMN rules_title TEXT NOT NULL DEFAULT '';");

    }
    // Version 3 also recognizes full-width digits in existing groups.
    // Only seed once and leave existing user-edited rules and session data unchanged.
    if(get('PRAGMA user_version').user_version<3){
      for(const g of all('SELECT * FROM user_groups').filter(g=>isHouseGroup(g.name))){
        if(!g.rules_title&&!g.rules_text)run('UPDATE user_groups SET rules_title=?,rules_text=? WHERE id=?',houseRulesTitle,houseRules,g.id);
        for(const club of all('SELECT id,config FROM clubs WHERE group_id=?',g.id)){
          const c=configOf(JSON.parse(club.config)),oldDefault={...defaults(),chips:false,chipRate:0};
          if(JSON.stringify(c)===JSON.stringify(configOf(oldDefault)))run('UPDATE clubs SET config=? WHERE id=?',JSON.stringify(defaults()),club.id);
        }
      }
      db.exec('PRAGMA user_version=3');
    }
    if(!all('PRAGMA table_info(historical_round_sources)').some(c=>c.name==='review_reason'))db.exec("ALTER TABLE historical_round_sources ADD COLUMN review_reason TEXT NOT NULL DEFAULT '';");
    if(!all('PRAGMA table_info(game_tables)').some(c=>c.name==='rate_override')){
      db.exec("ALTER TABLE game_tables ADD COLUMN rate_override INTEGER; ALTER TABLE game_tables ADD COLUMN game_type TEXT NOT NULL DEFAULT 'unspecified';");
    }
  });
  // v4 settlement: never infer payment from an existing score close or historical import.
  if(get('PRAGMA user_version').user_version<4){
    if(path!==':memory:'){
      const backup=path+'.pre-v4-'+new Date().toISOString().replace(/[:.]/g,'-')+'.bak';
      db.prepare('VACUUM INTO ?').run(backup);
      console.log('Pre-v4 SQLite backup created:',backup);
    }
    tx(()=>{
      db.exec(`ALTER TABLE members ADD COLUMN inactive INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE sessions ADD COLUMN settled_at TEXT;
        ALTER TABLE sessions ADD COLUMN settlement_version INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE settlements(session_id INTEGER NOT NULL REFERENCES sessions(id),member_id INTEGER NOT NULL REFERENCES members(id),amount_milli INTEGER NOT NULL,note TEXT NOT NULL DEFAULT '',paid_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(session_id,member_id));
        PRAGMA user_version=4;`);
    });
  }
  // v5: source-level confirmation of historical totals, without inventing per-game ranks.
  if(get('PRAGMA user_version').user_version<5){
    if(path!==':memory:'){
      const backup=path+'.pre-v5-'+new Date().toISOString().replace(/[:.]/g,'-')+'.bak';
      db.prepare('VACUUM INTO ?').run(backup);
      console.log('Pre-v5 SQLite backup created:',backup);
    }
    tx(()=>db.exec('ALTER TABLE historical_round_sources ADD COLUMN confirmed_at TEXT; PRAGMA user_version=5;'));
  }
  // v6: preserve all existing scoring and settlement amounts; new/edited rounds use integer PT.
  if(get('PRAGMA user_version').user_version<6){
    if(path!==':memory:'){
      const backup=path+'.pre-v6-'+new Date().toISOString().replace(/[:.]/g,'-')+'.bak';
      db.prepare('VACUUM INTO ?').run(backup);
      console.log('Pre-v6 SQLite backup created:',backup);
    }
    tx(()=>db.exec('ALTER TABLE rounds ADD COLUMN scoring_version INTEGER NOT NULL DEFAULT 1; PRAGMA user_version=6;'));
  }
  // Numbers 0001–0032 are reserved for the supplied historical roster.
  // Internal identifiers and audit sequence numbers are never reused after deletion.
  function seq(key,floor=0){
    const old=get('SELECT value FROM sequence_counters WHERE key=?',key);
    const value=Math.max(old?.value??0,floor)+1;
    run('INSERT INTO sequence_counters(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,value);
    return value;
  }
  function addRow(table,cols,values){
    const id=seq('id:'+table,get('SELECT COALESCE(MAX(id),0) AS n FROM '+table).n);
    run('INSERT INTO '+table+'(id,'+cols.join(',')+') VALUES('+Array(cols.length+1).fill('?').join(',')+')',id,...values);
    return id;
  }
  function numberOf(value){
    invariant(typeof value==='string'&&/^\d{4}$/.test(value)&&value!=='0000','会員番号は0001〜9999の4桁です。');
    return value;
  }
  function autoMemberNo(){
    const n=Math.max(32,get('SELECT COALESCE(MAX(CAST(number AS INTEGER)),0) AS n FROM member_numbers').n)+1;
    invariant(n<=9999,'会員番号が上限に達しました。',409);
    return String(n).padStart(4,'0');
  }
  function claimNo(no,name){
    const allocated=get('SELECT name FROM member_numbers WHERE number=?',no);
    invariant(!allocated||allocated.name===name,'会員番号 '+no+' は別の会員に割当済みです。',409);
    run('INSERT OR IGNORE INTO member_numbers(number,name) VALUES(?,?)',no,name);
  }
  function createMember(groupId,name,no){
    exists('user_groups',groupId);
    const number=no?numberOf(no):autoMemberNo();
    invariant(!get('SELECT 1 FROM members WHERE member_no=?',number),'会員番号 '+number+' は使用済みです。',409);
    claimNo(number,name);
    return {id:addRow('members',['group_id','name','member_no'],[groupId,name,number]),memberNo:number};
  }
  function importRoster(b){
    const group=exists('user_groups',b.groupId);
    invariant(Array.isArray(b.members)&&b.members.length>0&&b.members.length<=9999,'名簿の件数が不正です。');
    const seen=new Set(),names=new Set();let added=0,matched=0,renumbered=0;
    for(const entry of b.members){
      invariant(entry&&typeof entry==='object','名簿行が不正です。');
      const no=numberOf(entry.memberNo),name=named(entry.name);
      invariant(!seen.has(no)&&!names.has(name),'取込ファイル内に会員番号または氏名の重複があります。');seen.add(no);names.add(name);
      const existing=get('SELECT * FROM members WHERE member_no=?',no);
      invariant(!existing||(existing.group_id===group.id&&existing.name===name),'会員番号 '+no+' の登録内容が競合しています。',409);
      if(existing){matched++;continue;}
      const same=get('SELECT * FROM members WHERE group_id=? AND name=?',group.id,name);
      if(same){
        invariant(Number(same.member_no)>32&&Number(no)<=32,'同名会員の会員番号が競合しています。',409);
        // Keep internal ID so test scores remain connected to the same person.
        claimNo(no,name);run('UPDATE members SET member_no=? WHERE id=?',no,same.id);renumbered++;
      }else{createMember(group.id,name,no);added++;}
    }
    return {added,matched,renumbered};
  }
  function named(s,max=80,empty=false){
    invariant(typeof s==='string','名称を入力してください。');
    const v=s.trim();
    invariant((empty||v.length>0)&&v.length<=max,'名称は'+max+'文字以内です。');
    return v;
  }
  function positive(v){invariant(Number.isSafeInteger(v)&&v>0,'指定が不正です。');return v;}
  function exists(table,id){positive(id);const item=get('SELECT * FROM '+table+' WHERE id=?',id);invariant(item,'対象が見つかりません。',404);return item;}
  const dateOf=(d)=>{
    invariant(typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d),'日付を入力してください。');
    const date=new Date(d+'T00:00:00Z');
    invariant(!Number.isNaN(date.valueOf())&&date.toISOString().slice(0,10)===d,'日付が不正です。');
    return d;
  };
  const parse=(r)=>({...r,config:JSON.parse(r.config)});
  function tableConfig(session,table){return {...session.config,rate:table.rate_override??session.config.rate};}
  function tableOptions(b){const rate=b.rateOverride??null;invariant(rate===null||(Number.isInteger(rate)&&rate>=0&&rate<=100000),'卓の点数レートは0〜100000円です。');const gameType=b.gameType??'unspecified';invariant(['unspecified','east','east-south'].includes(gameType),'対局形式が不正です。');return {rate,gameType};}
  function nextNumber(table,field,id){return seq('number:'+table+':'+id,get('SELECT COALESCE(MAX(number),0) AS n FROM '+table+' WHERE '+field+'=?',id).n);}
  function displayRoundNumber(tableId,number){return get("SELECT COUNT(*) AS n FROM rounds WHERE table_id=? AND number<=?",tableId,number).n;}
  function sessionForTable(tableId){
    const table=exists('game_tables',tableId);
    const session=parse(exists('sessions',table.session_id));
    const club=exists('clubs',session.club_id);
    return {table,session,club};
  }
  function checkedEntries(tableId,entries,mode,existingIds=[]){
    const {session,club,table}=sessionForTable(tableId);
    invariant(!session.closed&&!table.closed,'会期または卓は終了しています。',409);
    invariant(Array.isArray(entries)&&entries.every(e=>e&&(!('chips' in e)||e.chips===0)), 'チップは会期の個人別入力で登録してください。');
    const result=calculate({...tableConfig(session,table),mode},entries);
    for(const e of result){
      const member=exists('members',e.memberId);
      invariant(member.group_id===club.group_id,'会と異なるグループの参加者です。');
      invariant(!member.inactive||existingIds.includes(e.memberId),'インアクティブの会員は新規参加者に選択できません。',409);
    }
    return result;
  }
  const rawEntries=(id)=>all('SELECT member_id AS memberId,score FROM results WHERE round_id=? ORDER BY seat',id);
  function saveEntries(id,entries){
    run('DELETE FROM results WHERE round_id=?',id);
    for(const [seat,e] of entries.entries()) run('INSERT INTO results(round_id,seat,member_id,score) VALUES(?,?,?,?)',id,seat,e.memberId,e.score);
  }
  function revision(id,version,action){
    const round=exists('rounds',id);
    run('INSERT INTO revisions(round_id,version,action,payload) VALUES(?,?,?,?)',id,version,action,JSON.stringify({voided:!!round.voided,mode:round.mode,scoringVersion:round.scoring_version,entries:rawEntries(id)}));
  }
  function settlementLedger(session){
    const scores=new Map();
    function add(id,milli){scores.set(id,(scores.get(id)??0)+milli);}
    const rs=all(`SELECT r.id,r.mode,r.scoring_version,t.rate_override,h.review_reason,h.confirmed_at FROM rounds r JOIN game_tables t ON t.id=r.table_id
      LEFT JOIN historical_round_sources h ON h.round_id=r.id WHERE t.session_id=? AND r.voided=0`,session.id);
    const reviewCount=rs.filter(r=>r.review_reason&&!r.confirmed_at).length;
    for(const r of rs.filter(r=>!r.review_reason)){
      const c={...session.config,rate:r.rate_override??session.config.rate,mode:r.mode};
      for(const e of calculate(c,rawEntries(r.id),{legacy:r.scoring_version===1}))add(e.memberId,e.adjustedRaw*c.rate);
    }
    for(const r of rs.filter(r=>r.review_reason&&r.confirmed_at)){
      for(const e of rawEntries(r.id))add(e.memberId,Math.round(e.score*1000)*(r.rate_override??session.config.rate));
    }
    const chips=all('SELECT * FROM chip_adjustments WHERE session_id=?',session.id);
    const orphanChips=chips.some(e=>!scores.has(e.member_id));
    for(const e of chips)add(e.member_id,e.chips*session.config.chipRate*1000);
    const paid=new Map(all('SELECT * FROM settlements WHERE session_id=?',session.id).map(p=>[p.member_id,p]));
    const entries=[...scores].map(([memberId,amountMilli])=>({
      memberId,amountMilli,paid:paid.get(memberId)?.amount_milli===amountMilli,
      note:paid.get(memberId)?.note??'',paidAt:paid.get(memberId)?.paid_at??null
    }));
    const balanced=[...scores.values()].reduce((a,b)=>a+b,0)===0;
    const blocked=reviewCount?'要確認の半荘を訂正してから精算してください。':orphanChips?'参加者が変更されています。チップを確認してください。':!balanced?'精算額の合計が0ではありません。':'';
    return {entries,blocked,version:session.settlement_version};
  }
  function assertNotSettled(s){invariant(!s.settled_at,'精算締め済みの会期は変更・削除・再開できません。',409);}
  function scoreClosedLedger(id,b){
    const session=parse(exists('sessions',id));
    assertNotSettled(session);
    invariant(session.closed&&!get('SELECT 1 FROM game_tables WHERE session_id=? AND closed=0',id),'全卓をスコア締めしてから精算してください。',409);
    invariant(b.version===session.settlement_version,'スコア締めの状態が変わりました。再表示してください。',409);
    const ledger=settlementLedger(session);
    invariant(!ledger.blocked,ledger.blocked,409);
    return ledger;
  }
  const state=()=>{
    // One consistent read snapshot, even if another process opens the database.
    db.exec('BEGIN');
    try {
      const groups=all('SELECT * FROM user_groups ORDER BY id');
      const members=all('SELECT * FROM members ORDER BY member_no');
      const clubs=all('SELECT * FROM clubs ORDER BY id').map(parse);
      const sessions=all('SELECT * FROM sessions ORDER BY date DESC,number DESC').map(r=>{const s=parse(r);return {...s,settlement:s.closed?settlementLedger(s):null};});
      const tables=all('SELECT * FROM game_tables ORDER BY number');
      const configByTable=new Map(tables.map(t=>[t.id,tableConfig(sessions.find(s=>s.id===t.session_id),t)]));
      const rounds=all('SELECT r.id,r.table_id,ROW_NUMBER() OVER(PARTITION BY r.table_id ORDER BY r.number) AS number,r.scoring_version,r.mode,r.version,r.voided,r.created_at,r.updated_at,h.source_ref,h.review_reason,h.confirmed_at FROM rounds r LEFT JOIN historical_round_sources h ON h.round_id=r.id ORDER BY r.number').map(r=>({...r,voided:!!r.voided,entries:r.review_reason?rawEntries(r.id).map(e=>({...e,rank:null,points:e.score,chips:0,totalValue:r.confirmed_at?Math.round(e.score*1000)*configByTable.get(r.table_id).rate/1000:null})):calculate({...configByTable.get(r.table_id),mode:r.mode},rawEntries(r.id),{legacy:r.scoring_version===1})}));
      const chips=all('SELECT * FROM chip_adjustments ORDER BY member_id'),settings=get('SELECT rank_frame AS rankFrame,rank_group_size AS rankGroupSize FROM app_settings WHERE id=1');
      db.exec('COMMIT');
      return {groups,members,clubs,sessions,tables,rounds,chips,settings:{rankFrame:!!settings.rankFrame,rankGroupSize:settings.rankGroupSize}};
    }catch(e){db.exec('ROLLBACK');throw e;}
  };
  function assertOpen(tableId){
    const {table,session}=sessionForTable(tableId);
    invariant(!session.closed&&!table.closed,'会期または卓は終了しています。',409);
    return {table,session};
  }
  function adjustChips(session,entries){
    invariant(Array.isArray(entries),'チップ入力が不正です。');
    invariant(!entries.length||session.config.chips,'チップなしの会期です。');
    const participants=all('SELECT DISTINCT res.member_id AS id FROM results res JOIN rounds r ON r.id=res.round_id JOIN game_tables t ON t.id=r.table_id WHERE t.session_id=? AND r.voided=0',session.id);
    const valid=new Set(participants.map(p=>p.id));
    const seen=new Set();
    let total=0;
    for(const e of entries){
      invariant(e&&valid.has(e.memberId)&&!seen.has(e.memberId)&&Number.isInteger(e.chips)&&Math.abs(e.chips)<=10000,'チップの参加者または枚数が不正です。');
      total+=e.chips;seen.add(e.memberId);
    }
    invariant(total===0,'チップ増減の合計は0枚にしてください。');
    const old=all('SELECT member_id AS memberId,chips FROM chip_adjustments WHERE session_id=?',session.id);
    run('DELETE FROM chip_adjustments WHERE session_id=?',session.id);
    for(const e of entries)if(e.chips)run('INSERT INTO chip_adjustments(session_id,member_id,chips) VALUES(?,?,?)',session.id,e.memberId,e.chips);
    run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',session.id,'chips',JSON.stringify({old,entries}));
  }
  function deleteRecord(kind,id,b){
    invariant(b.confirm==='削除','確認欄に「削除」と入力してください。');
    const tableNames={groups:'user_groups',members:'members',clubs:'clubs',sessions:'sessions',tables:'game_tables',rounds:'rounds'};
    const entity=tableNames[kind],target=exists(entity,id);
    const snapshot={};
    function preserveId(table){
      const max=get('SELECT COALESCE(MAX(id),0) AS n FROM '+table).n;
      run('INSERT INTO sequence_counters(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=MAX(value,excluded.value)','id:'+table,max);
    }
    function preserveNumber(table,field,parent){
      const n=get('SELECT COALESCE(MAX(number),0) AS n FROM '+table+' WHERE '+field+'=?',parent).n;
      run('INSERT INTO sequence_counters(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=MAX(value,excluded.value)','number:'+table+':'+parent,n);
    }
    function archive(table,row){(snapshot[table]??=[]).push(row);}
    function dropRound(r){
      archive('rounds',r);preserveId('rounds');preserveNumber('rounds','table_id',r.table_id);
      for(const t of ['results','revisions','historical_round_sources']){
        for(const item of all('SELECT * FROM '+t+' WHERE round_id=?',r.id))archive(t,item);
        run('DELETE FROM '+t+' WHERE round_id=?',r.id);
      }
      run('DELETE FROM rounds WHERE id=?',r.id);
    }
    function dropTable(t){
      assertNotSettled(exists('sessions',t.session_id));
      archive('game_tables',t);preserveId('game_tables');preserveNumber('game_tables','session_id',t.session_id);
      for(const r of all('SELECT * FROM rounds WHERE table_id=?',t.id))dropRound(r);
      for(const o of all('SELECT * FROM operations WHERE table_id=?',t.id))archive('operations',o);
      run('DELETE FROM operations WHERE table_id=?',t.id);
      run('DELETE FROM game_tables WHERE id=?',t.id);
    }
    function dropSession(s){
      assertNotSettled(s);
      archive('sessions',s);preserveId('sessions');preserveNumber('sessions','club_id',s.club_id);
      for(const t of all('SELECT * FROM game_tables WHERE session_id=?',s.id))dropTable(t);
      for(const kind of ['settlements','chip_adjustments','operations','historical_imports']){
        for(const o of all('SELECT * FROM '+kind+' WHERE session_id=?',s.id))archive(kind,o);
        run('DELETE FROM '+kind+' WHERE session_id=?',s.id);
      }
      run('DELETE FROM sessions WHERE id=?',s.id);
    }
    function dropClub(c){
      archive('clubs',c);preserveId('clubs');
      for(const s of all('SELECT * FROM sessions WHERE club_id=?',c.id))dropSession(s);
      run('DELETE FROM clubs WHERE id=?',c.id);
    }
    function dropMember(m){
      invariant(!get('SELECT 1 FROM results WHERE member_id=? LIMIT 1',m.id)&&!get('SELECT 1 FROM chip_adjustments WHERE member_id=? LIMIT 1',m.id),'成績に使用されている会員は削除できません。先に関連する成績を削除してください。',409);
      archive('members',m);preserveId('members');
      run('DELETE FROM members WHERE id=?',m.id);
    }
    if(kind==='groups'){
      archive('user_groups',target);preserveId('user_groups');
      for(const c of all('SELECT * FROM clubs WHERE group_id=?',id))dropClub(c);
      for(const m of all('SELECT * FROM members WHERE group_id=?',id))dropMember(m);
      run('DELETE FROM user_groups WHERE id=?',id);
    }else if(kind==='members')dropMember(target);
    else if(kind==='clubs')dropClub(target);
    else if(kind==='sessions')dropSession(target);
    else if(kind==='tables'){
      dropTable(target);
      // Removing a table must not prevent an open session from accepting a new table.
      // If remaining tables are all closed, end the session; deleting all tables keeps the current state.
      const remaining=all('SELECT closed FROM game_tables WHERE session_id=?',target.session_id);
      if(remaining.length&&remaining.every(t=>t.closed))run('UPDATE sessions SET closed=1,closed_at=CURRENT_TIMESTAMP WHERE id=? AND closed=0',target.session_id);
    }else if(kind==='rounds'){assertOpen(target.table_id);invariant(b.version===target.version,'他の端末で変更されています。最新の記録を確認してください。',409);dropRound(target);}
    // Keep an internal audit snapshot; no data is returned to other users through the API.
    run('INSERT INTO deletion_log(kind,target_id,payload) VALUES(?,?,?)',kind,id,JSON.stringify(snapshot));
    return {id,deleted:true};
  }
  function importHistorical(b){
    const club=exists('clubs',b.clubId);
    invariant(Array.isArray(b.sessions)&&b.sessions.length<=1000,'会期データが不正です。');
    const byNo=new Map(all('SELECT id,member_no FROM members WHERE group_id=?',club.group_id).map(m=>[m.member_no,m.id]));
    let added=0,skipped=0,roundCount=0,reviewCount=0,renumbered=0;
    const held=b.heldSessions??[];
    invariant(Array.isArray(held)&&held.length<=1000,'要確認の会期データが不正です。');
    const items=[...b.sessions.map(session=>({session,issues:[]})),...held];
    invariant(items.length>0&&items.length<=1000,'会期データが不正です。');
    const numbers=new Set();
    for(const x of items){
      invariant(x&&x.session&&Array.isArray(x.issues),'移行データが不正です。');
      invariant(!numbers.has(positive(x.session.number)),'移行元会期番号の重複です。');
      numbers.add(x.session.number);
    }
    const lastDate=items.map(x=>dateOf(x.session.date)).sort().at(-1);
    let next=Math.max(...numbers,get('SELECT COALESCE(MAX(number),0) AS n FROM sessions WHERE club_id=?',club.id).n,get('SELECT value FROM sequence_counters WHERE key=?','number:sessions:'+club.id)?.value??0);
    // Keep existing sessions and their IDs. Only move a later session's conflicting display number.
    if(b.renumberExisting===true)for(const row of all('SELECT * FROM sessions WHERE club_id=?',club.id)){
      if(numbers.has(row.number)&&row.date>lastDate){
        assertNotSettled(row);
        const newNumber=++next;run('UPDATE sessions SET number=? WHERE id=?',newNumber,row.id);
        run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',row.id,'historical-renumber',JSON.stringify({old:row.number,new:newNumber}));renumbered++;
      }
    }
    for(const {session:item,issues} of items){
      invariant(item&&typeof item.sourceKey==='string'&&item.sourceKey.length<=120,'移行元識別子が不正です。');
      const digest=createHash('sha256').update(JSON.stringify(item)).digest('hex');
      const old=get('SELECT digest FROM historical_imports WHERE club_id=? AND source_key=?',club.id,item.sourceKey);
      if(old){invariant(old.digest===digest,'同じ移行元に異なるデータがあります。',409);skipped++;continue;}
      const date=dateOf(item.date),n=positive(item.number),config=configOf(item.config);
      invariant(config.mode==='direct','過去成績は最終ポイント方式で取り込んでください。');
      invariant(!get('SELECT 1 FROM sessions WHERE club_id=? AND (number=? OR date=?)',club.id,n,date),'既存の会期番号または開催日と重複しています: '+date,409);
      invariant(Array.isArray(item.tables)&&item.tables.length>0&&item.tables.length<=30,'卓データが不正です。');
      const sid=addRow('sessions',['club_id','number','date','title','config','closed','closed_at'],[club.id,n,date,named(item.title??'',80,true),JSON.stringify(config),0,null]);
      const attendees=new Set();
      for(const [i,t] of item.tables.entries()){
        invariant(t&&Array.isArray(t.rounds)&&t.rounds.length>0&&t.rounds.length<=300,'半荘データが不正です。');
        const tid=addRow('game_tables',['session_id','number','label'],[sid,i+1,named(t.label??'',80,true)]);
        for(const [j,r] of t.rounds.entries()){
          invariant(r&&Array.isArray(r.entries)&&typeof r.sourceRef==='string'&&r.sourceRef.length<=200,'半荘の移行元情報が不正です。');
          const entries=r.entries.map(e=>{const memberId=byNo.get(numberOf(e.memberNo));invariant(memberId,'会員番号 '+e.memberNo+' が会に紐づくグループにありません。',409);attendees.add(memberId);return {memberId,score:e.points};});
          let reviewReason='';
          try{calculate(config,entries,{legacy:true});}catch(err){
            invariant(issues.some(i=>i.kind==='round'&&i.sourceRef===r.sourceRef),'未確認の不整合: '+r.sourceRef+' '+err.message);
            invariant(entries.length>0&&entries.length<=32&&new Set(entries.map(e=>e.memberId)).size===entries.length&&entries.every(e=>typeof e.score==='number'&&Number.isFinite(e.score)&&Math.abs(e.score)<=1000000),'原本の点数を保存できません。');
            reviewReason=err.message;reviewCount++;
          }
          const rid=addRow('rounds',['table_id','number','mode','request_id'],[tid,j+1,'direct',null]);
          saveEntries(rid,entries);revision(rid,1,'import');run('INSERT INTO historical_round_sources(round_id,source_ref,review_reason) VALUES(?,?,?)',rid,r.sourceRef,reviewReason);roundCount++;
        }
        run('UPDATE game_tables SET closed=1,closed_at=CURRENT_TIMESTAMP WHERE id=?',tid);
      }
      const chips=(item.chips??[]).map(e=>{const memberId=byNo.get(numberOf(e.memberNo));invariant(memberId,'チップの会員番号が未登録です。');return {memberId,chips:e.chips};});
      adjustChips(parse(exists('sessions',sid)),chips);
      run('UPDATE sessions SET closed=1,closed_at=CURRENT_TIMESTAMP WHERE id=?',sid);
      run('INSERT INTO historical_imports(club_id,source_key,session_id,digest) VALUES(?,?,?,?)',club.id,item.sourceKey,sid,digest);added++;
    }
    return {added,skipped,roundCount,reviewCount,renumbered};
  }
  function mutate(method,path,b){
    invariant(b&&typeof b==='object'&&!Array.isArray(b),'データが不正です。');
    return tx(()=>{
      if(method==='POST'&&['/api/import/roster','/api/import/history'].includes(path)){
        const fn=path.endsWith('/roster')?importRoster:importHistorical;
        invariant(b.dryRun===true||b.confirm==='取込','確認欄に「取込」と入力してください。');
        if(b.dryRun===true){
          db.exec('SAVEPOINT import_check');const summary=fn(b);db.exec('ROLLBACK TO import_check; RELEASE import_check');return {...summary,dryRun:true};
        }
        return fn(b);
      }
      if(method==='PUT'&&path==='/api/settings'){
        invariant(typeof b.rankFrame==='boolean'&&Number.isInteger(b.rankGroupSize)&&b.rankGroupSize>=2&&b.rankGroupSize<=20,'順位の区切り人数は2〜20人です。');
        run('UPDATE app_settings SET rank_frame=?,rank_group_size=? WHERE id=1',b.rankFrame?1:0,b.rankGroupSize);return {ok:true};
      }
      const match=path.match(/^\/api\/(groups|members|clubs|sessions|tables|rounds)(?:\/(\d+))?(?:\/(void|restore|close|chips|reopen|settlement|settlement-close|confirm-history|rename))?$/);
      invariant(match,'対象が見つかりません。',404);
      const [,kind,idStr,action]=match,id=idStr?Number(idStr):null;
      if(method==='DELETE'&&id&&!action)return deleteRecord(kind,id,b);
      if(method==='POST'&&!id){
        if(kind==='groups'){const name=named(b.name);return {id:addRow('user_groups',['name','rules_title','rules_text'],[name,isHouseGroup(name)?houseRulesTitle:'',isHouseGroup(name)?houseRules:''])};}
        if(kind==='members') return createMember(b.groupId,named(b.name),b.memberNo);
        if(kind==='clubs') {exists('user_groups',b.groupId);return {id:addRow('clubs',['group_id','name','config'],[b.groupId,named(b.name),JSON.stringify(configOf(b.config))])};}
        if(kind==='sessions'){
          const club=exists('clubs',b.clubId),config=configOf(b.config??JSON.parse(club.config));
          invariant(!get('SELECT 1 FROM sessions WHERE club_id=? AND closed=0',club.id),'この会には開催中の会期があります。先に終了してください。',409);
          const n=nextNumber('sessions','club_id',club.id);
          return {id:addRow('sessions',['club_id','number','date','title','config'],[club.id,n,dateOf(b.date),named(b.title??'',80,true),JSON.stringify(config)]),number:n};
        }
        if(kind==='tables'){
          const session=exists('sessions',b.sessionId),n=nextNumber('game_tables','session_id',session.id);
          invariant(!session.closed,'会期は終了しています。',409);
          const opt=tableOptions(b);return {id:addRow('game_tables',['session_id','number','label','rate_override','game_type'],[session.id,n,named(b.label??'',80,true),opt.rate,opt.gameType]),number:n};
        }
        if(kind==='rounds'){
          const table=exists('game_tables',b.tableId);
          invariant(typeof b.requestId==='string'&&/^[a-zA-Z0-9-]{12,100}$/.test(b.requestId),'送信IDが不正です。');
          const previous=get('SELECT id,table_id,number,mode FROM rounds WHERE request_id=?',b.requestId);
          if(previous){
            const clean=Array.isArray(b.entries)?b.entries.map(e=>({memberId:e.memberId,score:e.score})):null;
            invariant(previous.table_id===table.id&&previous.mode===b.mode&&JSON.stringify(rawEntries(previous.id))===JSON.stringify(clean),'送信IDが重複しています。更新して確認してください。',409);
            return {id:previous.id,number:displayRoundNumber(table.id,previous.number),duplicate:true};
          }
          const entries=checkedEntries(table.id,b.entries,b.mode),n=nextNumber('rounds','table_id',table.id);
          const rid=addRow('rounds',['table_id','number','mode','request_id','scoring_version'],[table.id,n,b.mode,b.requestId,2]);
          saveEntries(rid,entries);revision(rid,1,'create');return {id:rid,number:displayRoundNumber(table.id,n)};
        }
      }
      if(method==='PUT'&&id&&!action&&kind==='members'){
        exists('members',id);
        invariant(typeof b.inactive==='boolean','会員の状態が不正です。');
        run('UPDATE members SET inactive=? WHERE id=?',b.inactive?1:0,id);return {id};
      }
      if(method==='PUT'&&id&&!action&&kind==='groups'){
        const group=exists('user_groups',id);
        if(b.applyHouseRules===true){run('UPDATE user_groups SET rules_title=?,rules_text=? WHERE id=?',houseRulesTitle,houseRules,id);return {id};}
        const title=named(b.rulesTitle??'',100,true);
        invariant(typeof b.rulesText==='string'&&b.rulesText.length<=20000,'会則は20000文字以内です。');
        run('UPDATE user_groups SET name=?,rules_title=?,rules_text=? WHERE id=?',named(b.name??group.name),title,b.rulesText,id);return {id};
      }
      if(method==='POST'&&kind==='tables'&&id&&action==='rename'){
        const {table,session}=assertOpen(id),label=named(b.label);
        run('UPDATE game_tables SET label=? WHERE id=?',label,id);
        run('INSERT INTO operations(session_id,table_id,action,payload) VALUES(?,?,?,?)',session.id,id,'table-rename',JSON.stringify({old:table.label,label}));
        return {id};
      }
      if(method==='PUT'&&id&&!action&&kind==='tables'){
        const {table,session}=sessionForTable(id);invariant(!session.closed&&!table.closed,'会期または卓は終了しています。',409);
        const opt=tableOptions(b),hasRounds=get('SELECT 1 FROM rounds WHERE table_id=? LIMIT 1',id);
        invariant(!hasRounds||(table.rate_override===opt.rate&&table.game_type===opt.gameType),'半荘登録後は卓のレート・対局形式を変更できません。',409);
        run('UPDATE game_tables SET label=?,rate_override=?,game_type=? WHERE id=?',named(b.label??'',80,true),opt.rate,opt.gameType,id);return {id};
      }
      if(method==='PUT'&&id&&!action&&kind==='clubs'){
        exists('clubs',id);
        run('UPDATE clubs SET name=?,config=? WHERE id=?',named(b.name),JSON.stringify(configOf(b.config)),id);return {id};
      }
      if(method==='PUT'&&id&&!action&&kind==='sessions'){
        const old=exists('sessions',id),config=JSON.stringify(configOf(b.config));
        invariant(!old.closed,'終了した会期は再開するまで変更できません。',409);
        const hasRounds=get('SELECT 1 FROM rounds r JOIN game_tables t ON r.table_id=t.id WHERE t.session_id=? LIMIT 1',id);
        invariant((!hasRounds&&!old.closed)||config===JSON.stringify(configOf(JSON.parse(old.config))),'記録済みの開催回のルールは変更できません。',409);
        run('UPDATE sessions SET date=?,title=?,config=? WHERE id=?',dateOf(b.date),named(b.title??'',80,true),config,id);return {id};
      }
      if(method==='POST'&&kind==='tables'&&id&&action==='close'){
        const {table,session}=assertOpen(id);
        run('UPDATE game_tables SET closed=1,closed_at=CURRENT_TIMESTAMP WHERE id=?',id);
        run('INSERT INTO operations(session_id,table_id,action,payload) VALUES(?,?,?,?)',session.id,id,'table-close','{}');
        const stillOpen=get('SELECT 1 FROM game_tables WHERE session_id=? AND closed=0 LIMIT 1',session.id);
        if(!stillOpen){
          run('UPDATE sessions SET closed=1,closed_at=CURRENT_TIMESTAMP WHERE id=?',session.id);
          run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',session.id,'session-close','{}');
        }
        return {id,sessionClosed:!stillOpen};
      }
      if(method==='POST'&&kind==='sessions'&&id&&action==='close'){
        const session=exists('sessions',id);
        invariant(!session.closed,'すでに終了しています。',409);
        invariant(!get('SELECT 1 FROM game_tables WHERE session_id=? AND closed=0',id),'先にすべての卓を個別に締めてください。',409);
        run('UPDATE sessions SET closed=1,closed_at=CURRENT_TIMESTAMP WHERE id=?',id);
        run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',id,'session-close-manual','{}');
        return {id,sessionClosed:true};
      }
      if(method==='POST'&&kind==='sessions'&&id&&action==='reopen'){
        const session=exists('sessions',id);
        assertNotSettled(session);
        invariant(!!session.closed,'すでに開催中です。',409);
        invariant(!get('SELECT 1 FROM sessions WHERE club_id=? AND closed=0',session.club_id),'同じ会に開催中の会期があります。',409);
        const previous=all('SELECT * FROM settlements WHERE session_id=?',id);
        run('DELETE FROM settlements WHERE session_id=?',id);
        run('UPDATE sessions SET closed=0,closed_at=NULL,settlement_version=settlement_version+1 WHERE id=?',id);
        run('UPDATE game_tables SET closed=0,closed_at=NULL WHERE session_id=?',id);
        run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',id,'session-reopen',JSON.stringify({previousSettlements:previous}));
        return {id};
      }
      if(method==='POST'&&kind==='tables'&&id&&action==='reopen'){
        const {table,session}=sessionForTable(id);
        invariant(!session.closed&&table.closed,'会期を再開してから操作してください。',409);
        run('UPDATE game_tables SET closed=0,closed_at=NULL WHERE id=?',id);
        run('INSERT INTO operations(session_id,table_id,action,payload) VALUES(?,?,?,?)',session.id,id,'table-reopen','{}');
        return {id};
      }
      if(method==='POST'&&kind==='sessions'&&id&&action==='confirm-history'){
        const session=parse(exists('sessions',id));
        assertNotSettled(session);
        invariant(session.closed&&get('SELECT 1 FROM historical_imports WHERE session_id=?',id),'スコア締め済みの移行会期のみ対象です。',409);
        invariant(!get('SELECT 1 FROM settlements WHERE session_id=?',id),'精算チェックが登録済みです。スコア締め解除で再確認してください。',409);
        invariant(b.confirm==='原本確定','確認欄に「原本確定」と入力してください。');
        const pending=all(`SELECT r.id,r.mode,r.version,h.source_ref,t.rate_override FROM rounds r JOIN game_tables t ON t.id=r.table_id JOIN historical_round_sources h ON h.round_id=r.id WHERE t.session_id=? AND r.voided=0 AND h.review_reason<>'' AND h.confirmed_at IS NULL ORDER BY r.id`,id);
        invariant(pending.length>0,'確定対象の要確認記録がありません。',409);
        invariant(Array.isArray(b.rounds)&&JSON.stringify(b.rounds.map(r=>[r.id,r.version]).sort((a,b)=>a[0]-b[0]))===JSON.stringify(pending.map(r=>[r.id,r.version])),'原本の記録が変更されています。再表示してください。',409);
        let milliPT=0,milliYen=0;
        for(const r of pending){
          invariant(r.mode==='direct','調整済みポイントの原本のみ対象です。');
          for(const e of rawEntries(r.id)){
            const milli=Math.round(e.score*1000);
            invariant(Number.isSafeInteger(milli)&&Math.abs(e.score*1000-milli)<1e-7,'原本PTの精度が不正です。');
            milliPT+=milli;milliYen+=milli*(r.rate_override??session.config.rate);
          }
        }
        invariant(milliPT===0&&milliYen===0,'要確認記録の累計PTまたは換算額の合計が0ではありません。',409);
        const date=dateOf(b.date??session.date);
        invariant(!get('SELECT 1 FROM sessions WHERE club_id=? AND date=? AND id<>?',session.club_id,date,id),'開催日が既存会期と重複しています。',409);
        for(const r of pending)run('UPDATE historical_round_sources SET confirmed_at=CURRENT_TIMESTAMP WHERE round_id=?',r.id);
        run('UPDATE sessions SET date=?,settlement_version=settlement_version+1 WHERE id=?',date,id);
        run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',id,'historical-confirm',JSON.stringify({previousDate:session.date,date,rounds:pending.map(r=>({id:r.id,sourceRef:r.source_ref,entries:rawEntries(r.id)}))}));
        return {id,confirmed:pending.length};
      }
      if(method==='POST'&&kind==='sessions'&&id&&action==='settlement'){
        const ledger=scoreClosedLedger(id,b);
        const memberId=positive(b.memberId),entry=ledger.entries.find(e=>e.memberId===memberId);
        invariant(entry,'この会期の参加者ではありません。',409);
        invariant(typeof b.paid==='boolean','精算状態が不正です。');
        // Require the amount the operator actually saw, even on an old tab.
        invariant(b.amountMilli===entry.amountMilli,'精算額が変わりました。再表示してください。',409);
        const note=b.note??'';
        invariant(typeof note==='string'&&note.length<=200,'精算メモは200文字以内です。');
        const previous=get('SELECT * FROM settlements WHERE session_id=? AND member_id=?',id,memberId);
        invariant((previous?.paid_at??null)===(b.previousPaidAt??null),'他の端末で精算状態が変わりました。再表示してください。',409);
        if(b.paid)run(`INSERT INTO settlements(session_id,member_id,amount_milli,note,paid_at) VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          ON CONFLICT(session_id,member_id) DO UPDATE SET amount_milli=excluded.amount_milli,note=excluded.note,paid_at=excluded.paid_at`,id,memberId,entry.amountMilli,note.trim());
        else run('DELETE FROM settlements WHERE session_id=? AND member_id=?',id,memberId);
        run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',id,'settlement-update',JSON.stringify({memberId,amountMilli:entry.amountMilli,paid:b.paid,note:note.trim(),previous}));
        return {id};
      }
      if(method==='POST'&&kind==='sessions'&&id&&action==='settlement-close'){
        const ledger=scoreClosedLedger(id,b);
        invariant(ledger.entries.every(e=>e.paid),'全参加者の精算を完了してから締めてください。',409);
        invariant(b.confirm==='精算締め','確認欄に「精算締め」と入力してください。');
        run('UPDATE sessions SET settled_at=CURRENT_TIMESTAMP WHERE id=?',id);
        run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',id,'settlement-close',JSON.stringify(ledger.entries));
        return {id,settlementClosed:true};
      }
      if(method==='POST'&&kind==='sessions'&&id&&action==='chips'){
        const session=parse(exists('sessions',id));
        invariant(!session.closed,'会期は終了しています。',409);
        adjustChips(session,b.chips);return {id};
      }
      if(kind==='rounds'&&id){
        const old=exists('rounds',id);assertOpen(old.table_id);
        invariant(old.version===b.version,'他の端末で変更されました。再表示してから操作してください。',409);
        const v=old.version+1;
        if(method==='PUT'&&!action){
          invariant(!old.voided,'取消済みの記録は復元してから訂正してください。',409);
          saveEntries(id,checkedEntries(old.table_id,b.entries,b.mode,rawEntries(id).map(e=>e.memberId)));
          run('UPDATE historical_round_sources SET review_reason=?,confirmed_at=NULL WHERE round_id=?','',id);
          run('UPDATE rounds SET mode=?,version=?,scoring_version=2,updated_at=CURRENT_TIMESTAMP WHERE id=?',b.mode,v,id);revision(id,v,'edit');return {id,version:v};
        }
        if(method==='POST'&&['void','restore'].includes(action)){
          const voided=action==='void'?1:0;
          invariant(old.voided!==voided,'すでに処理されています。',409);
          run('UPDATE rounds SET voided=?,version=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',voided,v,id);revision(id,v,action);return {id,version:v};
        }
      }
      invariant(false,'操作が見つかりません。',404);
    });
  }
  function history(id){exists('rounds',id);return all('SELECT version,action,payload,created_at FROM revisions WHERE round_id=? ORDER BY version DESC',id).map(r=>({...r,payload:JSON.parse(r.payload)}));}
  return {db,state,mutate,history,close:()=>db.close()};
}
