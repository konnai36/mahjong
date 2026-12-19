import {DatabaseSync} from 'node:sqlite';
import {configOf, calculate, invariant} from './scoring.mjs';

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
    PRAGMA user_version=1;
  `);
  const all=(sql,...p)=>db.prepare(sql).all(...p);
  const get=(sql,...p)=>db.prepare(sql).get(...p);
  const run=(sql,...p)=>db.prepare(sql).run(...p);
  const idOf=(r)=>Number(r.lastInsertRowid);
  function tx(fn){ db.exec('BEGIN IMMEDIATE'); try {const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;} }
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
  function nextNumber(table,field,id){return get('SELECT COALESCE(MAX(number),0)+1 AS n FROM '+table+' WHERE '+field+'=?',id).n;}
  function sessionForTable(tableId){
    const table=exists('game_tables',tableId);
    const session=parse(exists('sessions',table.session_id));
    const club=exists('clubs',session.club_id);
    return {table,session,club};
  }
  function checkedEntries(tableId,entries,mode){
    const {session,club,table}=sessionForTable(tableId);
    invariant(!session.closed&&!table.closed,'会期または卓は終了しています。',409);
    invariant(Array.isArray(entries)&&entries.every(e=>e&&(!('chips' in e)||e.chips===0)), 'チップは会期の個人別入力で登録してください。');
    const result=calculate({...session.config,mode},entries);
    for(const e of result) invariant(exists('members',e.memberId).group_id===club.group_id,'会と異なるグループの参加者です。');
    return result;
  }
  const rawEntries=(id)=>all('SELECT member_id AS memberId,score FROM results WHERE round_id=? ORDER BY seat',id);
  function saveEntries(id,entries){
    run('DELETE FROM results WHERE round_id=?',id);
    for(const [seat,e] of entries.entries()) run('INSERT INTO results(round_id,seat,member_id,score) VALUES(?,?,?,?)',id,seat,e.memberId,e.score);
  }
  function revision(id,version,action){
    const round=exists('rounds',id);
    run('INSERT INTO revisions(round_id,version,action,payload) VALUES(?,?,?,?)',id,version,action,JSON.stringify({voided:!!round.voided,mode:round.mode,entries:rawEntries(id)}));
  }
  const state=()=>{
    // One consistent read snapshot, even if another process opens the database.
    db.exec('BEGIN');
    try {
      const groups=all('SELECT * FROM user_groups ORDER BY id');
      const members=all('SELECT * FROM members ORDER BY id');
      const clubs=all('SELECT * FROM clubs ORDER BY id').map(parse);
      const sessions=all('SELECT * FROM sessions ORDER BY date DESC,number DESC').map(parse);
      const tables=all('SELECT * FROM game_tables ORDER BY number');
      const configByTable=new Map(tables.map(t=>[t.id,sessions.find(s=>s.id===t.session_id).config]));
      const rounds=all('SELECT id,table_id,number,mode,version,voided,created_at,updated_at FROM rounds ORDER BY number').map(r=>({...r,voided:!!r.voided,entries:calculate({...configByTable.get(r.table_id),mode:r.mode},rawEntries(r.id))}));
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
  function mutate(method,path,b){
    invariant(b&&typeof b==='object'&&!Array.isArray(b),'データが不正です。');
    return tx(()=>{
      if(method==='PUT'&&path==='/api/settings'){
        invariant(typeof b.rankFrame==='boolean'&&Number.isInteger(b.rankGroupSize)&&b.rankGroupSize>=2&&b.rankGroupSize<=20,'順位の区切り人数は2〜20人です。');
        run('UPDATE app_settings SET rank_frame=?,rank_group_size=? WHERE id=1',b.rankFrame?1:0,b.rankGroupSize);return {ok:true};
      }
      const match=path.match(/^\/api\/(groups|members|clubs|sessions|tables|rounds)(?:\/(\d+))?(?:\/(void|restore|close|chips|reopen))?$/);
      invariant(match,'対象が見つかりません。',404);
      const [,kind,idStr,action]=match,id=idStr?Number(idStr):null;
      if(method==='POST'&&!id){
        if(kind==='groups') return {id:idOf(run('INSERT INTO user_groups(name) VALUES(?)',named(b.name)))};
        if(kind==='members') {exists('user_groups',b.groupId);return {id:idOf(run('INSERT INTO members(group_id,name) VALUES(?,?)',b.groupId,named(b.name)))};}
        if(kind==='clubs') {exists('user_groups',b.groupId);return {id:idOf(run('INSERT INTO clubs(group_id,name,config) VALUES(?,?,?)',b.groupId,named(b.name),JSON.stringify(configOf(b.config))))};}
        if(kind==='sessions'){
          const club=exists('clubs',b.clubId),config=configOf(b.config??JSON.parse(club.config));
          invariant(!get('SELECT 1 FROM sessions WHERE club_id=? AND closed=0',club.id),'この会には開催中の会期があります。先に終了してください。',409);
          const n=nextNumber('sessions','club_id',club.id);
          return {id:idOf(run('INSERT INTO sessions(club_id,number,date,title,config) VALUES(?,?,?,?,?)',club.id,n,dateOf(b.date),named(b.title??'',80,true),JSON.stringify(config))),number:n};
        }
        if(kind==='tables'){
          const session=exists('sessions',b.sessionId),n=nextNumber('game_tables','session_id',session.id);
          invariant(!session.closed,'会期は終了しています。',409);
          return {id:idOf(run('INSERT INTO game_tables(session_id,number,label) VALUES(?,?,?)',session.id,n,named(b.label??'',80,true))),number:n};
        }
        if(kind==='rounds'){
          const table=exists('game_tables',b.tableId);
          invariant(typeof b.requestId==='string'&&/^[a-zA-Z0-9-]{12,100}$/.test(b.requestId),'送信IDが不正です。');
          const previous=get('SELECT id,table_id,number,mode FROM rounds WHERE request_id=?',b.requestId);
          if(previous){
            const clean=Array.isArray(b.entries)?b.entries.map(e=>({memberId:e.memberId,score:e.score})):null;
            invariant(previous.table_id===table.id&&previous.mode===b.mode&&JSON.stringify(rawEntries(previous.id))===JSON.stringify(clean),'送信IDが重複しています。更新して確認してください。',409);
            return {id:previous.id,number:previous.number,duplicate:true};
          }
          const entries=checkedEntries(table.id,b.entries,b.mode),n=nextNumber('rounds','table_id',table.id);
          const rid=idOf(run('INSERT INTO rounds(table_id,number,mode,request_id) VALUES(?,?,?,?)',table.id,n,b.mode,b.requestId));
          saveEntries(rid,entries);revision(rid,1,'create');return {id:rid,number:n};
        }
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
        run('UPDATE game_tables SET closed=1,closed_at=CURRENT_TIMESTAMP WHERE session_id=? AND closed=0',id);
        run('UPDATE sessions SET closed=1,closed_at=CURRENT_TIMESTAMP WHERE id=?',id);
        run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',id,'session-close-manual','{}');
        return {id,sessionClosed:true};
      }
      if(method==='POST'&&kind==='sessions'&&id&&action==='reopen'){
        const session=exists('sessions',id);
        invariant(!!session.closed,'すでに開催中です。',409);
        invariant(!get('SELECT 1 FROM sessions WHERE club_id=? AND closed=0',session.club_id),'同じ会に開催中の会期があります。',409);
        run('UPDATE sessions SET closed=0,closed_at=NULL WHERE id=?',id);
        run('UPDATE game_tables SET closed=0,closed_at=NULL WHERE session_id=?',id);
        run('INSERT INTO operations(session_id,action,payload) VALUES(?,?,?)',id,'session-reopen','{}');
        return {id};
      }
      if(method==='POST'&&kind==='tables'&&id&&action==='reopen'){
        const {table,session}=sessionForTable(id);
        invariant(!session.closed&&table.closed,'会期を再開してから操作してください。',409);
        run('UPDATE game_tables SET closed=0,closed_at=NULL WHERE id=?',id);
        run('INSERT INTO operations(session_id,table_id,action,payload) VALUES(?,?,?,?)',session.id,id,'table-reopen','{}');
        return {id};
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
          saveEntries(id,checkedEntries(old.table_id,b.entries,b.mode));
          run('UPDATE rounds SET mode=?,version=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',b.mode,v,id);revision(id,v,'edit');return {id,version:v};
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
