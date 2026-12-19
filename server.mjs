import http from 'node:http';
import {readFileSync,mkdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openStore} from './store.mjs';
import {invariant} from './scoring.mjs';

const files={
  '/':['index.html','text/html; charset=utf-8'],
  '/app.js':['app.js','text/javascript; charset=utf-8'],
  '/style.css':['style.css','text/css; charset=utf-8']
};
const pub=fileURLToPath(new URL('./public/',import.meta.url));
const version=JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8')).version;
export function createApp({dbPath=':memory:',environment='local'}={}){
  if(dbPath!==':memory:') mkdirSync(dirname(dbPath),{recursive:true});
  const store=openStore(dbPath);
  const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(req.method==='GET'){
        if(path==='/health') return json(res,200,{ok:store.db.prepare('SELECT 1 as ok').get().ok===1,environment,version});
        if(path==='/api/state') return json(res,200,{...store.state(),environment});
        const match=path.match(/^\/api\/rounds\/(\d+)\/history$/);
        if(match) return json(res,200,store.history(Number(match[1])));
        if(path==='/robots.txt'){res.writeHead(200,{'Content-Type':'text/plain'});return res.end('User-agent: *\nDisallow: /\n');}
        if(files[path]){
          const [name,type]=files[path];res.writeHead(200,{'Content-Type':type});return res.end(readFileSync(join(pub,name)));
        }
        if(path==='/scoring.mjs'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});return res.end(readFileSync(new URL('./scoring.mjs',import.meta.url)));}
      }
      if(['POST','PUT','DELETE'].includes(req.method)&&path.startsWith('/api/')){
        invariant(/^application\/json\b/i.test(req.headers['content-type']??''),'JSON形式で送信してください。',415);
        // Same-origin browser mutations. Cross-origin HTML forms cannot post JSON.
        const origin=req.headers.origin;
        const site=req.headers['sec-fetch-site'];
        invariant(!site||site==='same-origin'||site==='none','別サイトからの操作はできません。',403);
        if(origin){
          const hosts=[req.headers.host,req.headers['x-forwarded-host']].filter(Boolean);
          invariant(hosts.includes(new URL(origin).host),'別サイトからの操作はできません。',403);
        }
        let size=0;const chunks=[];
        for await(const chunk of req){
          size+=chunk.length;
          if(size>(path.startsWith('/api/import/')?1048576:32768)){json(res,413,{error:'入力サイズが上限を超えました。'});return;}
          chunks.push(chunk);
        }
        let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{invariant(false,'JSONの形式が不正です。');}
        return json(res,req.method==='POST'?201:200,store.mutate(req.method,path,data));
      }
      json(res,404,{error:'ページが見つかりません。'});
    }catch(e){
      let status=e.status??500,message=e.message;
      if(e.code?.startsWith('ERR_SQLITE')&&/UNIQUE constraint failed/i.test(message)){status=409;message='同じ名称または記録がすでにあります。';}
      if(status>=500){console.error(e);message='サーバーでエラーが発生しました。';}
      if(!res.headersSent)json(res,status,{error:message});else res.end();
    }
  });
  server.requestTimeout=15000;server.headersTimeout=10000;
  server.on('close',()=>store.close());
  return server;
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const server=createApp({dbPath:process.env.DB_PATH??'./data/mahjong.db',environment:process.env.APP_ENV??'local'});
  server.listen(Number(process.env.PORT??3000),'0.0.0.0',()=>console.log('OTSUKI listening'));
  for(const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>server.close(()=>process.exit(0)));
}
