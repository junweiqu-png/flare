// Local, synthetic QA only; never bind a public interface or connect production D1.
import {createServer} from 'node:http';
import {timingSafeEqual,randomBytes} from 'node:crypto';
import {handle} from '../worker/index.mjs';
import {LocalD1,demoState} from './db.mjs';
import {normalizeState} from '../src/model.mjs';
crypto.subtle.timingSafeEqual??=(a,b)=>timingSafeEqual(Buffer.from(a),Buffer.from(b));
const pass=randomBytes(30).toString('base64url');
const db=new LocalD1();
await db.prepare("INSERT INTO navigation (id,version,document,updated_at) VALUES ('main',7,?,?)").bind(JSON.stringify(normalizeState(demoState())),Date.now()).run();
const server=createServer(async(req,res)=>{
 try{
 const base='http://127.0.0.1:'+server.address().port;
 const chunks=[];for await(const s of req)chunks.push(s);
 const r=await handle(new Request(new URL(req.url,base),{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(chunks)})}),{DB:db,ADMIN_PASSWORD:pass});
 res.writeHead(r.status,Object.fromEntries(r.headers));res.end(await r.text());
 }catch{res.writeHead(500);res.end('preview error');}
});
server.listen(Number(process.env.PORT||0),'127.0.0.1',()=>{console.log('QA http://127.0.0.1:'+server.address().port+'  single-use-test-fixture: '+pass)});
