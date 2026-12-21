// Used only by browser-check.mjs in its disposable server process.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
globalThis.fetch = async (url,options) => {
  const route = new URL(url).pathname;
  if (route.startsWith('/v3/jsend/')) {
    const pin=JSON.parse(options.body).msg.match(/口令：([A-Z]{8})/);
    if(pin) writeFileSync(path.join(process.env.DATA_DIR,'qmsg-receipt'),pin[1]);
    return Response.json({success:true,data:42});
  }
  if (route.startsWith('/v3/msg/status/')) return Response.json({success:true,data:1});
  if (route === '/app/getAppAccessToken') return Response.json({access_token:'mock-token'});
  if (route === '/users/@me') return Response.json({username:'模拟机器人',share_url:'https://qun.qq.com/mock'});
  if (route.endsWith('/bot_state')) return Response.json({allow_proactive_msg:true});
  if (route.endsWith('/info')) return Response.json({group_name:'模拟班级群'});
  if (route.endsWith('/messages')) {
    const code = JSON.parse(options.body).content.match(/验证码：(\d{6})/);
    if (code) writeFileSync(path.join(process.env.DATA_DIR,'test-receipt'),code[1]);
    return Response.json({id:'mock-message'});
  }
  throw Error('Unexpected external call during browser test');
};
