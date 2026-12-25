import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash, timingSafeEqual, randomBytes } from 'node:crypto';
// Node shim for documented Workers WebCrypto extension; does not replace comparison semantics.
crypto.subtle.timingSafeEqual ??= (a,b)=>timingSafeEqual(Buffer.from(a),Buffer.from(b));
import { handle } from '../worker/index.mjs';
import { LocalD1, demoState } from './db.mjs';

const origin = 'https://sync.example';
const token = 'a'.repeat(64);
const key=()=>randomBytes(32).toString('base64url');
function setup() { return { DB:new LocalD1(), SITE_URL:'https://nav.afca.eu.org', ADMIN_PASSWORD:key() }; }
async function ownerSession(env, id='local-admin-v1') {
 const hash=createHmac('sha256',env.ADMIN_PASSWORD).update('flare-session-v1:'+token).digest('hex');
 await env.DB.prepare('INSERT INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(hash,id,'owner',Date.now()+60_000).run();
}
function request(path, { method = 'GET', body, session = true, site = origin } = {}) {
  return new Request(origin + path, { method, headers: { ...(site ? { Origin: site } : {}), ...(session ? { Cookie: '__Host-flare_session=' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function seed(env) { await ownerSession(env); const r = await handle(request('/api/state', { method: 'PUT', body: { expectedVersion: 0, state: demoState() } }), env); assert.equal(r.status, 200); }

test('匿名请求无法读取、初始化、修改或退出其他人的会话', async () => {
  const env = setup();
  for (const [path, method] of [['/api/state', 'GET'], ['/api/state', 'PUT'], ['/auth/logout', 'POST']]) assert.equal((await handle(request(path, { method, session: false }), env)).status, 401);
  await ownerSession(env, 'another-owner');
  assert.equal((await handle(request('/api/state'), env)).status, 401); env.DB.close();
});

test('公开 API 二次过滤私密数据，且不允许携带跨站凭据读取个人区', async () => {
  const env = setup(); await seed(env);
  const r = await handle(request('/api/public', { session: false, site: 'https://nav.afca.eu.org' }), env), data = await r.json();
  assert.equal(r.status, 200); assert.equal(data.state.links.length, 1); assert.equal(data.state.privateCount, 1);
  assert.ok(!JSON.stringify(data).includes('192.168')); assert.ok(!JSON.stringify(data).includes('测试私密入口'));
  assert.equal(r.headers.get('Access-Control-Allow-Credentials'), null);
  assert.equal((await handle(request('/api/state', { site: 'https://junweiqu-png.github.io' }), env)).status, 403);
  assert.equal((await handle(request('/api/public', { site: 'https://attacker.example' }), env)).status, 403);
  env.DB.close();
});

test('两台设备并发修改时拒绝旧版本，不会静默覆盖', async () => {
  const env = setup(); await seed(env);
  const first = demoState(); first.links[0].name = '设备一修改';
  const second = demoState(); second.links[0].name = '设备二修改';
  const a = await handle(request('/api/state', { method: 'PUT', body: { expectedVersion: 1, state: first } }), env);
  const b = await handle(request('/api/state', { method: 'PUT', body: { expectedVersion: 1, state: second } }), env);
  assert.equal(a.status, 200); assert.equal(b.status, 409);
  const current = await (await handle(request('/api/state'), env)).json();
  assert.equal(current.state.links[0].name, '设备一修改'); assert.equal(current.version, 2); env.DB.close();
});

test('软删除从公开列表移除，恢复后保留原地址与排序', async () => {
  const env = setup(); await seed(env);
  const state = demoState(); state.links[0].deletedAt = new Date().toISOString();
  assert.equal((await handle(request('/api/state', { method: 'PUT', body: { expectedVersion: 1, state } }), env)).status, 200);
  assert.equal((await (await handle(request('/api/public', { session: false }), env)).json()).state.links.length, 0);
  delete state.links[0].deletedAt;
  await handle(request('/api/state', { method: 'PUT', body: { expectedVersion: 2, state } }), env);
  const current = await (await handle(request('/api/state'), env)).json();
  assert.equal(current.state.links[0].url, 'https://example.com/'); env.DB.close();
});

test('退出后旧会话立即失效，Cookie 为 HttpOnly、Secure 和 SameSite', async () => {
  const env = setup(); await seed(env);
  const r = await handle(request('/auth/logout', { method: 'POST', body: {} }), env);
  assert.equal(r.status, 200); assert.match(r.headers.get('Set-Cookie'), /HttpOnly; Secure; SameSite=Strict; Max-Age=0/);
  assert.equal((await handle(request('/api/state'), env)).status, 401); env.DB.close();
});

test('验证无效输入与超大请求，不写入损坏数据', async () => {
  const env = setup(); await seed(env);
  const invalid = demoState(); invalid.links[0].url = 'javascript:alert(1)';
  assert.equal((await handle(request('/api/state', { method: 'PUT', body: { expectedVersion: 1, state: invalid } }), env)).status, 400);
  const oversized = new Request(origin + '/api/state', { method: 'PUT', headers: { Origin: origin, Cookie: '__Host-flare_session=' + token, 'Content-Type': 'application/json', 'Content-Length': '1600000' }, body: '{}' });
  assert.equal((await handle(oversized, env)).status, 413); env.DB.close();
});

const login=(env,password, site=origin)=>handle(request('/auth/password',{method:'POST',session:false,site,body:{password}}),env);
test('实际管理登录、保存、刷新、退出；旧会话及第三方登录不可用',async()=>{
 const env=setup(), previous=globalThis.fetch; globalThis.fetch=()=>{throw Error('no external network allowed')};
 try {
 const denied=await login(env,key());assert.equal(denied.status,401);assert.equal(denied.headers.get('Set-Cookie'),null);
 assert.equal((await handle(request('/auth/device/start',{method:'POST',session:false}),env)).status,404);
 assert.equal((await handle(request('/auth/device/poll',{method:'POST',session:false,body:{flowId:'legacy'}}),env)).status,404);
 const r=await login(env,env.ADMIN_PASSWORD);assert.equal(r.status,200);
 const cookie=r.headers.get('set-cookie');assert.match(cookie,/^__Host-flare_session=[a-f0-9]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict/);
 assert.deepEqual(Object.keys(await r.json()).sort(),['expiresAt','login']);
 const call=(path,method='GET',body=null)=>handle(new Request(origin+path,{method,headers:{Origin:origin,Cookie:cookie.split(';')[0],'Content-Type':'application/json'},body:body?JSON.stringify(body):null}),env);
 assert.equal((await call('/api/me')).status,200);assert.equal((await call('/api/state','PUT',{expectedVersion:0,state:demoState()})).status,200);
 assert.equal((await (await call('/api/state')).json()).state.links.length,2);
 assert.equal((await call('/auth/logout','POST',{})).status,200);assert.equal((await call('/api/state')).status,401);
 }finally{globalThis.fetch=previous;env.DB.close();}
});
test('未配置密钥禁用管理、公开仍可用；轮换撤销会话而不动数据',async()=>{
 const env=setup();await seed(env);env.ADMIN_PASSWORD=key();
 assert.equal((await handle(request('/api/state'),env)).status,401);
 env.ADMIN_PASSWORD='';assert.equal((await login(env,key())).status,503);
 const pub=await handle(request('/api/public',{session:false}),env);assert.equal(pub.status,200);assert.equal((await pub.json()).version,1);
 env.DB.close();
});
test('只接受本站、拒绝跨站和无来源写入；尝试次数有限',async()=>{
 const env=setup();
 for(const site of ['https://untrusted.example',null]) assert.equal((await login(env,env.ADMIN_PASSWORD,site)).status,403);
 for(let i=0;i<8;i++)assert.equal((await login(env,key())).status,401);
 const stop=await login(env,env.ADMIN_PASSWORD);assert.equal(stop.status,429);assert.ok(+stop.headers.get('retry-after')>0);env.DB.close();
});
test('主域名代理下可登录保存；登录页和公开内容不含密钥',async()=>{
 const env=setup();
 const r=await login(env,env.ADMIN_PASSWORD,'https://nav.afca.eu.org');assert.equal(r.status,200);
 const req=new Request(origin+'/api/state',{method:'PUT',headers:{Origin:'https://nav.afca.eu.org',Cookie:r.headers.get('Set-Cookie').split(';')[0],'Content-Type':'application/json'},body:JSON.stringify({expectedVersion:0,state:demoState()})});
 assert.equal((await handle(req,env)).status,200);
 for(const path of ['/','/health','/api/public']){const body=await(await handle(request(path,{session:false}),env)).text();assert.ok(!body.includes(env.ADMIN_PASSWORD));assert.ok(!body.includes('测试私密入口'));if(path==='/'){assert.match(body,/type="password"/);assert.ok(!body.includes('GitHub 登录'));}}
 env.DB.close();
});

test('域名白名单兼容路径只认本站密码协议，旧 OAuth 负载不再执行',async()=>{
 const env=setup(), invoke=(o) => handle(request('/auth/device/poll',{method:'POST',site:'https://nav.afca.eu.org',session:false,body:o}),env);
 assert.equal((await invoke({deviceCode:'old'})).status,404);
 assert.equal((await invoke({mode:'site-password-v1',password:key()})).status,401);
 assert.equal((await invoke({mode:'site-password-v1',password:env.ADMIN_PASSWORD})).status,200);
 for(const expected of ['ready','update_required','absent']){
   if(expected==='update_required')env.ADMIN_PASSWORD='not-a-valid-password'.substring(0,5);
   if(expected==='absent')delete env.ADMIN_PASSWORD;
   assert.equal((await(await handle(request('/health',{session:false}),env)).json()).authSetup,expected==='ready'?'configured':'needs_setup');
 }
 env.DB.close();
});

test('复用 Cookie 传输名称但绝不恢复旧 GitHub 会话',async()=>{
 const env=setup();
 const legacyHash=createHash('sha256').update(token).digest('hex');
 await env.DB.prepare('INSERT INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(legacyHash,'308556221','old owner',Date.now()+60000).run();
 assert.equal((await handle(request('/api/state'),env)).status,401);
 const legacyToken=await login(env,env.ADMIN_PASSWORD);
 assert.match(legacyToken.headers.get('Set-Cookie'),/^__Host-flare_session=[a-f0-9]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict;/);
 env.DB.close();
});
