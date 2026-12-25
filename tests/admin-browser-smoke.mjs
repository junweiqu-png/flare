import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { timingSafeEqual,randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { handle } from '../worker/index.mjs';
import { LocalD1, demoState } from './db.mjs';
import { normalizeState } from '../src/model.mjs';
crypto.subtle.timingSafeEqual??=(a,b)=>timingSafeEqual(Buffer.from(a),Buffer.from(b));
const {chromium}=createRequire(import.meta.url)('playwright');
const env={DB:new LocalD1(),ADMIN_PASSWORD:randomBytes(32).toString('base64url')};
await env.DB.prepare("INSERT INTO navigation (id,version,document,updated_at) VALUES ('main',7,?,?)").bind(JSON.stringify(normalizeState(demoState())),Date.now()).run();
const server=createServer(async(req,res)=>{
 try{
 const u='http://127.0.0.1:'+server.address().port+req.url;
 const parts=[];for await(const chunk of req) parts.push(chunk);
 // Synthetic existing edge filter to catch cookie renames: preserve only
 // its compatible name for both directions. No real production data.
 const headers={...req.headers};headers.cookie=(headers.cookie||'').split(';').filter(s=>s.trim().startsWith('__Host-flare_session=')).join(';');
 const r=await handle(new Request(u,{method:req.method,headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(parts)})}),env);
 const outgoing=Object.fromEntries(r.headers);if(outgoing['set-cookie']&&!outgoing['set-cookie'].startsWith('__Host-flare_session='))delete outgoing['set-cookie'];
 res.writeHead(r.status,outgoing);res.end(await r.text());
 }catch(e){res.writeHead(500);res.end('test server error');}
});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const base='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.TARGET_CHROMIUM||'/usr/bin/chromium'});
 const ctx=await browser.newContext({viewport:{width:393,height:873}});
 await ctx.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
 const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(base);await page.getByText('公开导航 · 已同步',{exact:true}).waitFor();
 assert.ok(!(await page.locator('body').innerText()).includes('测试私密入口')); console.log('PASS: guest sees public links; no private label');
 await page.click('#account');await page.fill('#admin-password','incorrect');await page.click('#start-login');await page.getByText('管理密码不正确。',{exact:true}).waitFor();console.log('PASS: incorrect password rejected inline');
 await page.fill('#admin-password',env.ADMIN_PASSWORD);await page.click('#start-login');await page.getByText('退出登录',{exact:true}).waitFor();
 await page.click('#add-link');await page.fill('#edit-name','QA persisted edit');await page.fill('#edit-url','https://example.org/test');await page.fill('#edit-category','测试分类');await page.click('#save-link');await page.getByText('已同步 · 刚刚',{exact:true}).waitFor();
 await page.reload();await page.getByText('退出登录',{exact:true}).waitFor();await page.getByText('QA persisted edit',{exact:true}).first().waitFor();
 const row=env.DB.sql.prepare("SELECT document,version FROM navigation WHERE id='main'").get();assert.equal(row.version,8);assert.equal(JSON.parse(row.document).links.length,3);console.log('PASS: actual form saves to SQLite, reload retains bookmark and session');
 await page.click('#account');await page.getByText('已退出 · 仅显示公开入口',{exact:true}).waitFor();assert.ok(!(await page.locator('body').innerText()).includes('测试私密入口'));
 assert.equal((await page.request.get(base+'/api/state')).status(),401);assert.deepEqual(errors,[]);console.log('PASS: logout removes private UI; previous browser denied; no JS page errors');
}finally{if(browser)await browser.close();await new Promise(ok=>server.close(ok));env.DB.close();}
