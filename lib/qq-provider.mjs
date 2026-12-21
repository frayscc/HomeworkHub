import {createHash} from 'node:crypto';
import { QQ_API, qqCredentials, isValidQqGroupOpenid } from './push.mjs';
import { createQqBindings } from './qq-binding.mjs';
import { createQqGateway } from './qq-gateway.mjs';

const failures = {
  40034100: ['error', '主动消息超过平台频率或配额限制，请稍后再试。'],
  40034101: ['left', '机器人不在该群，请重新邀请。'],
  40054003: ['left', '机器人不在该群，请重新邀请。'],
  40034105: ['denied', '请群主开启机器人的群主动消息权限。'],
  40054002: ['denied', '机器人已被禁言，请联系群管理员。'],
  40054016: ['error', '机器人已下线，请联系管理员。'],
  40034006: ['error', '消息未通过 QQ 内容审核。']
};

function safeLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname.endsWith('.qq.com') && !url.username && !url.password)
      return url.href;
  } catch {}
  return '';
}

export function createQqProvider({store, env, recordAudit, userForToken, getToken, sendText, fetchRequest = fetch, subscribe, robots}) {
  const id = 'qq_official';
  const capabilities = { invitation: true, binding: 'group_mention', permissions: true,
    test: true, unlink: true, delivery: 'api_response', modes: ['websocket','webhook'] };
  const credentials = robots?.credentials || (settings => qqCredentials(settings, env));
  const state = classId => store.getPushState(classId,id);
  const update = (classId, fields) => store.setPushState(classId,id,{...state(classId),...fields});
  const validate = settings => {
    const bot = credentials(settings);
    return !!bot && /^\d{1,32}$/.test(bot.appId) && bot.clientSecret.length <= 512;
  };
  async function request(bot, path, method = 'GET') {
    try {
      const token = await getToken(bot);
      if (!token) return {error:'机器人鉴权失败，请联系管理员。'};
      const res = await fetchRequest(QQ_API+path, {method, redirect:'error', signal:AbortSignal.timeout(8000),
        headers:{authorization:'QQBot '+token,'X-Union-Appid':bot.appId,'content-type':'application/json'},
        body:method === 'POST' ? '{}' : undefined});
      const data = await res.json();
      if (res.ok && !Number(data.code)) return {data};
      if (Number(data.code) === 11253) return {restricted:true};
      const [status,error] = failures[data.code] || ['error','QQ 暂时无法完成查询，请重试或联系管理员。'];
      return {status,error};
    } catch { return {error:'无法连接 QQ 服务，请检查网络后重试。'}; }
  }
  async function invitation(classId, settings=store.getQqSchedule(classId)) {
    if (!validate(settings)) return {error:'管理员尚未配置可用机器人。'};
    const bot = credentials(settings);
    const profile = await request(bot,'/users/@me');
    if (!profile.data) return {error:profile.error || '无法获取机器人资料，请联系管理员。'};
    let link = safeLink(profile.data.share_url);
    if (!link) link = safeLink((await request(bot,'/v2/generate_url_link','POST')).data?.data?.url);
    return { name:profile.data.username || 'QQ 官方机器人', link };
  }
  async function checkPermission(bot, group, author) {
    const base = '/v2/groups/'+encodeURIComponent(group);
    const [access,info,member] = await Promise.all([
      request(bot,base+'/bot_state'), request(bot,base+'/info'),
      !author?.member_role && isValidQqGroupOpenid(author?.member_openid || '')
        ? request(bot,base+'/members/'+encodeURIComponent(author.member_openid)) : null
    ]);
    const role = member?.data?.member_role || author?.member_role;
    const result = { groupName:String(info.data?.group_name || '').slice(0,100),
      role:['owner','admin','member'].includes(role) ? role : 'unknown' };
    if (access.error) return {...result,status:access.status || 'error',error:access.error};
    if (access.data?.allow_proactive_msg === false) return {...result,status:'denied',error:failures[40034105][1]};
    if (!access.restricted && access.data?.allow_proactive_msg !== true)
      return {...result,status:'error',error:'QQ 未返回有效的权限状态。'};
    return {...result,permission:access.restricted ? 'unknown' : 'allowed'};
  }
  async function refresh(classId) {
    const before = store.getQqSchedule(classId);
    if (!before.groupOpenid || !validate(before)) return;
    const original = state(classId);
    const checked = await checkPermission(credentials(before),before.groupOpenid);
    if (store.getQqSchedule(classId).botId!==before.botId || store.getQqSchedule(classId).groupOpenid !== before.groupOpenid ||
        JSON.stringify(state(classId)) !== JSON.stringify(original)) return;
    const patch = checked.groupName ? {groupName:checked.groupName} : {};
    if (checked.error) Object.assign(patch,{status:checked.status,reason:checked.error});
    else if (checked.permission === 'allowed' && ['denied','left'].includes(original.status))
      Object.assign(patch,{status:'check',reason:'已允许主动消息，请测试发送。'});
    if (Object.keys(patch).length) update(classId,patch);
  }
  async function deliver(settings, content) {
    if (!settings.groupOpenid) return {ok:false,status:400,error:'请先绑定班级 QQ 群。',sent:0,total:0};
    const bot = credentials(settings);
    if (!bot) return {ok:false,status:409,error:'机器人授权不可用，请重新授权。',sent:0,total:0};
    const result = await sendText('qq', {...settings,appId:bot?.appId,appSecret:bot?.clientSecret}, content);
    if (!result.ok) {
      const [status, error] = failures[result.platformCode] || ['error',result.error];
      return {...result,bindingStatus:status,error};
    }
    return result;
  }
  function remember(classId, result, settings, kind) {
    if (!settings.groupOpenid || store.getQqSchedule(classId).groupOpenid !== settings.groupOpenid ||
        store.getQqSchedule(classId).botId!==settings.botId) return;
    update(classId,{status:result.ok ? 'bound' : result.bindingStatus || 'error', reason:result.error || '',
      last:{kind,createdAt:new Date().toISOString(),ok:result.ok,error:result.error}});
  }
  const recent=new Map();
  async function send(classId, settings, content, {kind}={}) {
    const key=createHash('sha256').update(JSON.stringify([classId,settings.botId,settings.groupOpenid,content])).digest('hex');
    for (const [k,until] of recent) if (until<Date.now()) recent.delete(k);
    if (recent.has(key)) return {ok:false,status:409,error:'相同消息刚刚提交，请先核对群记录。',sent:0,total:0};
    recent.set(key,Infinity);
    const bot=credentials(settings);
    const stillValid=()=>{
      const current=store.getClass(classId);
      return current && !current.archived && current.qq.groupOpenid===settings.groupOpenid &&
        credentials(current.qq)?.appId===bot?.appId;
    };
    let result;
    try { result=await deliver({...settings,stillValid},content); }
    finally {
      if (result?.platformCode && !result.sent) recent.delete(key);
      else recent.set(key,Date.now()+30000);
    }
    remember(classId,result,settings,kind);
    return result;
  }
  function deliveryStatus(classId) {
    return state(classId).last || store.pushHistory(classId).find(row=>row.channel==='qq' && !row.retired && !row.skipped);
  }
  function describe(classId, settings) {
    const {active,enabled,time,lastSentDate,groupOpenid} = settings;
    const meta = state(classId);
    const last = deliveryStatus(classId);
    const configured = validate(settings);
    return { active,enabled,time,lastSentDate,provider:id,botId:settings.botId || 'system',capabilities,configured,bound:!!groupOpenid,
      groupName:meta.groupName || '', help:!!meta.help,
      status:!configured ? 'error' : !groupOpenid ? 'unbound' : meta.status || 'bound',
      reason:!configured ? (settings.botId?'个人机器人授权不可用，请重新授权或换绑。':settings.boundApp?'系统机器人已变化，请核对后重新绑定。':'请扫码接入机器人或联系管理员。') : meta.reason || '',
      last:last && {createdAt:last.createdAt,ok:last.ok,error:last.error},
      mode:meta.mode || (env.QQ_BOT_MODE === 'webhook' ? 'webhook' : 'websocket') };
  }
  function change(classId, event) {
    const status = event.t === 'GROUP_DEL_ROBOT' ? 'left' :
      event.d.allow_proactive_msg === false ? 'denied' : 'check';
    const previous = state(classId);
    const ts = Number(event.d.timestamp);
    if (!Number.isFinite(ts) || ts <= (previous.eventTime || 0)) return;
    update(classId,{status,eventTime:ts,reason:status==='left' ? failures[40034101][1] :
      status==='denied' ? failures[40034105][1] : '权限已变更，请测试发送。'});
    recordAudit(null,'qq.state',{classId,details:{status}});
  }
  const binding = createQqBindings(store,userForToken,recordAudit,
    subscribe || createQqGateway({getToken,fetchRequest}),{credentials,checkPermission,deliver,change,allowed:robots?.allowed});
  function save(classId, settings, body) {
    if (['groupOpenid','appId','appSecret'].some(key=>key in body))
      return '请使用班级群绑定流程，机器人凭据由管理员在服务端维护。';
    if (settings.active && settings.enabled && (!settings.groupOpenid || !validate(settings)))
      return '请先绑定班级 QQ 群。';
    store.setQqSchedule(classId,settings);
  }
  function unlink(classId) {
    const current = store.getQqSchedule(classId);
    binding.cancel(classId);
    store.saveQqBinding(classId,{...current,enabled:false,active:false,groupOpenid:''},{mode:state(classId).mode});
  }
  return { id, capabilities, revision:key=>state(key).revision || '', validate, invitation, binding, checkPermission, refresh, deliver, send, deliveryStatus, describe,
    save, unlink, update, listScheduled:()=>store.listEnabledQqSchedules(), settings:key=>store.getQqSchedule(key),
    markSent:(key,date)=>store.markQqScheduleSent(key,date) };
}
