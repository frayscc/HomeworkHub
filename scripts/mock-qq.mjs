// Used only by browser-check.mjs in its disposable server process.
import { registerHooks } from 'node:module';
registerHooks({resolve(name,context,next) {
  if (name!=='@tencent-connect/qqbot-connector') return next(name,context);
  const src=`export function startQrConnect(cb) {
    cb.onQrDisplayed('https://q.qq.com/mock');
    const timer=setTimeout(()=>cb.onSuccess([{appId:'890001',appSecret:'mock-scan-secret'}]),2300);
    return ()=>clearTimeout(timer);
  }`;
  return {url:'data:text/javascript,'+encodeURIComponent(src),shortCircuit:true};
}});
import { writeFileSync,readFileSync,existsSync } from 'node:fs';
import path from 'node:path';
globalThis.WebSocket=class {
  constructor() { setImmediate(()=>this.emit({op:10,d:{heartbeat_interval:45000}})); }
  emit(event){this.onmessage({data:JSON.stringify(event)});}
  send(text){
    if(JSON.parse(text).op!==2) return;
    setImmediate(()=>this.emit({op:0,t:'READY'}));
    const file=path.join(process.env.DATA_DIR,'mock-mention');
    this.timer=setInterval(()=>{
      if(!existsSync(file)) return;
      clearInterval(this.timer);
      this.emit({op:0,t:'GROUP_AT_MESSAGE_CREATE',d:{content:readFileSync(file,'utf8'),group_openid:'PERSONAL_GROUP'}});
    },100);
  }
  close(){clearInterval(this.timer);}
};
globalThis.fetch = async (url,options) => {
  const route = new URL(url).pathname;
  if (route === '/gateway') return Response.json({url:'wss://api.sgroup.qq.com/websocket'});
  if (route === '/app/getAppAccessToken') return Response.json({access_token:'mock-token'});
  if (route === '/users/@me') return Response.json({username:'模拟机器人',share_url:'https://qun.qq.com/mock'});
  if (route.endsWith('/bot_state')) return Response.json({allow_proactive_msg:true});
  if (route.endsWith('/info')) return Response.json({group_name:'模拟班级群'});
  if (route.endsWith('/messages')) {
    if (route.includes('PERSONAL_GROUP') && options.headers['X-Union-Appid']!=='890001') throw Error('wrong bot');
    const code = JSON.parse(options.body).content.match(/验证码：(\d{6})/);
    if (code) writeFileSync(path.join(process.env.DATA_DIR,'test-receipt'),code[1]);
    return Response.json({id:'mock-message'});
  }
  throw Error('Unexpected external call during browser test');
};
