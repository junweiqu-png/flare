import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handle } from '../worker/index.mjs';
import { LocalD1 } from './db.mjs';

const webOrigin = 'https://sync.example';
const callback = '/auth/github/callback';
const startPath = '/auth/github/start';
const returnUrl = webOrigin + callback;
const alternateTarget = 'https://invalid.example/callback';
const cookiePair = (r, name) => r.headers.getSetCookie().find(x => x.startsWith(name+'='))?.split(';')[0] || '';
const flowName = '__Host-flare_web_flow', doneName = '__Host-flare_web_done', sessionName = '__Host-flare_session';
const webRequest = (p, headers = {}, method = 'GET', service = webOrigin) => new Request(service+p, { method, headers });
const validStart = () => webRequest(startPath+'?return_to='+encodeURIComponent(alternateTarget), { Origin:webOrigin },'POST');
const start = async env => {
  const r = await handle(validStart(), env);
  assert.equal(r.status, 200);
  const res = await r.json(), target = new URL(res.authorizationUrl);
  assert.equal(target.origin, 'https://github.com');
  assert.equal(target.pathname, '/login/oauth/authorize');
  assert.equal(target.searchParams.get('redirect_uri'), returnUrl);
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
  assert.match(target.searchParams.get('code_challenge'), /^[a-zA-Z0-9_-]{43}$/);
  assert.equal(target.searchParams.get('scope'), '');
  assert.ok(!target.searchParams.has('return_to'));
  assert.match(r.headers.get('Set-Cookie'), /HttpOnly; Secure; SameSite=Lax; Max-Age=600/);
  return { state: target.searchParams.get('state'), challenge: target.searchParams.get('code_challenge'), cookie: cookiePair(r,flowName) };
};
function webConfig(t, options={}) {
  const env={ DB:new LocalD1(), GITHUB_CLIENT_ID:'local-oauth-client-id', GITHUB_WEB_CLIENT_SECRET:'mock-not-a-real-secret',
    GITHUB_WEB_LOGIN:'true', GITHUB_WEB_CALLBACK_URL:returnUrl, ALLOWED_GITHUB_ID:'308556221', ...options };
  t.after(()=>env.DB.close()); return env;
}
const nSessions = env=>env.DB.sql.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
const nFlows = env=>env.DB.sql.prepare('SELECT COUNT(*) AS n FROM login_flows').get().n;
const webCallback = (flow, state=flow.state, code='temporary-code', extra='') => webRequest(callback+'?state='+state+'&code='+code+extra,{Cookie:flow.cookie});
function mockGitHub(t,{id=308556221,scope='',result={},challenge}={}) {
  const old=globalThis.fetch,calls=[];
  globalThis.fetch=async(u, options)=>{
    calls.push(String(u));
    assert.equal(options.redirect,'error');
    if (String(u).endsWith('/login/oauth/access_token')) {
      assert.equal(options.body.get('client_secret'),'mock-not-a-real-secret');
      assert.equal(options.body.get('redirect_uri'),returnUrl);
      assert.equal(options.body.get('code'),'temporary-code');
      assert.match(options.body.get('code_verifier'),/^[0-9a-f]{64}$/);
      if(challenge) assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),challenge);
      return Response.json({access_token:'mock-provider-token-not-persisted',scope,...result});
    }
    if(String(u)==='https://api.github.com/user'){
      assert.equal(options.headers.Authorization,'Bearer mock-provider-token-not-persisted');
      return Response.json({id,login:'owner'});
    }
    throw Error('Unexpected provider call');
  };
  t.after(()=>{globalThis.fetch=old;});return calls;
}

test('网页登录默认关，没 Secret 或回调不精确都不启用，旧入口仍保留',async t=>{
  for(const opts of [{GITHUB_WEB_LOGIN:undefined},{GITHUB_WEB_CLIENT_SECRET:undefined},{GITHUB_WEB_CALLBACK_URL:returnUrl+'/'},{GITHUB_WEB_CALLBACK_URL:alternateTarget}]){
    const env=webConfig(t,opts);
    assert.equal((await handle(validStart(),env)).status,404);
    assert.equal((await handle(webRequest(callback),env)).status,404);
    const page=await(await handle(webRequest('/app'),env)).text();
    assert.match(page,/<button id="web-login" hidden/);
    assert.match(page,/<button id="start-login"/);
    assert.equal(nFlows(env),0);
  }
});

test('只允许同源 POST，使用固定 HTTPS 回调并隐藏 GitHub Secret',async t=>{
  const env=webConfig(t);
  assert.equal((await handle(webRequest(startPath,{Origin:'https://attacker.example'},'POST'),env)).status,403);
  assert.equal((await handle(webRequest(startPath,{},'POST'),env)).status,403);
  assert.equal((await handle(webRequest(startPath),env)).status,405);
  assert.equal((await handle(webRequest(startPath,{Origin:'https://shadow.example'},'POST','https://shadow.example'),env)).status,404);
  assert.equal(nFlows(env),0);
  await start(env);
  assert.equal(nFlows(env),1);
  const page=await(await handle(webRequest('/app'),env)).text();
  assert.match(page,/<button id="web-login" type="button"/);
  assert.ok(!page.includes('mock-not-a-real-secret'));
});

test('不匹配 state、重复 state、无流程 Cookie 都不能向 GitHub 兑换',async t=>{
  const env=webConfig(t), calls=mockGitHub(t);
  const f=await start(env);
  const wrong=f.state.startsWith('a')?'b'.repeat(64):'a'.repeat(64);
  assert.equal((await handle(webCallback(f,wrong),env)).status,410);
  assert.equal((await handle(webCallback(f,f.state,'temporary-code','&state='+f.state),env)).status,400);
  assert.equal((await handle(webCallback({...f,cookie:''}),env)).status,400);
  assert.equal(calls.length,0);
  assert.equal(nFlows(env),1);
});

test('正确 state 但流程过期不兑换，不建立会话',async t=>{
  const env=webConfig(t),calls=mockGitHub(t);
  const f=await start(env);
  env.DB.sql.exec('UPDATE login_flows SET expires_at = 1');
  assert.equal((await handle(webCallback(f),env)).status,410);
  assert.equal(calls.length,0);
  assert.equal(nSessions(env),0);
});

test('取消授权和带重复 code 都消耗一次流程但无会话',async t=>{
  const env=webConfig(t),calls=mockGitHub(t);
  const a=await start(env);
  assert.equal((await handle(webCallback(a,a.state,'temporary-code','&error=access_denied'),env)).status,401);
  assert.equal((await handle(webCallback(a),env)).status,410);
  const b=await start(env);
  assert.equal((await handle(webCallback(b,b.state,'temporary-code','&code=another'),env)).status,400);
  assert.equal(calls.length,0);assert.equal(nFlows(env),0);assert.equal(nSessions(env),0);
});

test('错误 GitHub 所有者不建会话，拒绝重新兑换',async t=>{
  const env=webConfig(t),calls=mockGitHub(t,{id:9876});
  const f=await start(env);
  const r=await handle(webCallback(f),env);
  assert.equal(r.status,403);assert.equal(r.headers.get('Set-Cookie'),null);
  assert.equal((await handle(webCallback(f),env)).status,410);
  assert.equal(calls.length,2);assert.equal(nSessions(env),0);
});

test('拒绝额外的 GitHub 授权范围，不读取身份，不建会话',async t=>{
  const env=webConfig(t),calls=mockGitHub(t,{scope:'repo'});
  const f=await start(env);
  assert.equal((await handle(webCallback(f),env)).status,403);
  assert.equal(calls.length,1);assert.equal(nSessions(env),0);
});

test('并发同一回调只成功一次；PKCE、固定跳转、Cookie、会话和一次性页面提示正常',async t=>{
  const env=webConfig(t),f=await start(env),calls=mockGitHub(t,{challenge:f.challenge});
  const both=await Promise.all([handle(webCallback(f,f.state,'temporary-code','&return_to='+encodeURIComponent(alternateTarget)),env),handle(webCallback(f),env)]);
  assert.deepEqual(both.map(r=>r.status).sort(),[303,410]);
  const r=both.find(x=>x.status===303);
  assert.equal(r.headers.get('Location'),'/app');
  assert.equal(r.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(r.headers.getSetCookie().length,3);
  assert.match(r.headers.get('set-cookie'),/__Host-flare_session=[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000/);
  const ss=cookiePair(r,sessionName),done=cookiePair(r,doneName);
  assert.equal(nSessions(env),1);assert.equal(nFlows(env),0);assert.equal(calls.length,2);
  const me=await handle(webRequest('/api/me',{Cookie:ss}),env);
  assert.equal(me.status,200);assert.equal((await me.json()).login,'owner');
  const page=await handle(webRequest('/app',{Cookie:ss+'; '+done}),env);
  assert.match(await page.text(),/<body data-flare-web-login="completed">/);
  assert.match(page.headers.get('set-cookie'),/__Host-flare_web_done=;.*Max-Age=0/);
  assert.doesNotMatch(await(await handle(webRequest('/app?login=done',{Cookie:ss}),env)).text(),/data-flare-web-login="completed"/);
  assert.doesNotMatch(JSON.stringify(env.DB.sql.prepare('SELECT * FROM sessions').all()),/mock-provider-token-not-persisted/);
});

test('现有会话无需设备码，也不依赖新功能开关',async t=>{
  const env=webConfig(t,{GITHUB_WEB_LOGIN:undefined});
  const token='b'.repeat(64);
  await env.DB.prepare('INSERT INTO sessions (token_hash,github_id,login,expires_at) VALUES (?,?,?,?)').bind(createHash('sha256').update(token).digest('hex'),env.ALLOWED_GITHUB_ID,'owner',Date.now()+60_000).run();
  assert.equal((await handle(webRequest('/api/me',{Cookie:sessionName+'='+token}),env)).status,200);
});
