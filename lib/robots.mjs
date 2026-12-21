import {createHash,randomUUID} from 'node:crypto';
import qr from 'qrcode-generator';
import {qqCredentials,QQ_API} from './push.mjs';

function safeUrl(raw,avatar=false) {
  try {
    const url=new URL(raw);
    if (url.protocol==='https:' && !url.username && !url.password &&
      (url.hostname.endsWith('.qq.com') || (avatar && url.hostname.endsWith('.qlogo.cn')))) return url.href;
  } catch {}
  return '';
}
function publicBot({id,name,avatar,link}) { return {id,name,avatar,link}; }
const error=message=>({error:message});

export function createRobotManager({store,env,startQrConnect,userForToken,recordAudit,getToken,fetchRequest=fetch,now=Date.now}) {
  const scans=new Map();
  const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  // The deployment environment is read-only. Retire only the selected identity,
  // even if the container is later restarted with the original environment.
  function deploymentId() {
    const id=env.QQ_BOT_APP_ID?.trim();
    return id && !store.getPushState(digest(id),'retired_system').disabled ? id : '';
  }
  function systemBots(classes=store.listClasses()) {
    const configured=deploymentId();
    const ids=new Set([configured,...classes.map(c=>c.qq.appId)].filter(Boolean));
    return [...ids].map(appId=>{
      const stored=classes.filter(c=>c.qq.appId===appId);
      const targets=classes.filter(c=>!c.qq.botId && c.qq.groupOpenid && (c.qq.appId || configured)===appId);
      const key=digest([appId,configured===appId,stored.map(c=>c.id),
        targets.map(c=>[c.id,c.name,c.archived,c.qq.groupOpenid,c.qq.active,c.qq.enabled])]);
      return {key,appId,stored,targets};
    });
  }
  function releaseSystem(key) {
    const bot=systemBots().find(b=>b.key===key);
    if (!bot) return error('系统机器人或关联班级已变化，请刷新后重试。');
    const ids=bot.targets.map(c=>c.id);
    store.releaseSystem(digest(bot.appId),bot.stored.map(c=>c.id),ids);
    getToken?.invalidate?.(bot.appId);
    return {ok:true,ids};
  }
  // Pin historical system destinations to the app that first loaded them.
  function pinSystemTargets() {
    for(const cls of store.listClasses()) {
      if (cls.qq.botId || !cls.qq.groupOpenid) continue;
      const meta=store.getPushState(cls.id,'qq_official');
      const appId=credentials(cls.qq)?.appId;
      if (appId && !meta.boundApp) store.setPushState(cls.id,'qq_official',{...meta,boundApp:appId});
    }
  }
  pinSystemTargets();
  const identity=name=>{
    const user=store.getUser(name);
    return user?.role==='teacher'?JSON.stringify([user.username,user.createdAt]):null;
  };
  const manager=key=>store.getPushState(key,'qq_manager');
  function allowed(user,key) {
    if (user?.role!=='teacher' || !key || !user.classId || store.getClass(user.classId)?.archived!==false ||
        store.getClass(key)?.archived!==false) return false;
    return user.classId===key || (!!manager(key).owner && manager(key).owner===identity(user.username));
  }
  function grant(key,name,previous) {
    if (store.getClass(key)?.archived!==false) return error('班级已归档，请刷新。');
    if (previous!==undefined && previous!==(manager(key).name || ''))
      return error('代管人已变更，请关闭窗口并刷新状态。');
    const owner=name && identity(name);
    const teacher=name && store.getUser(name);
    if (name && (!owner || !allowed(teacher,teacher.classId))) return error('请选择在用班级的班主任。');
    store.setPushState(key,'qq_manager',{owner,name});
    return {ok:true};
  }
  function lookup(id) {
    if (typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id)) return null;
    const row=store.getPushState(id,'robot');
    return row.id===id?row:null;
  }
  function mine(user,id) {
    const b=lookup(id);
    return b && b.owner===identity(user.username)?b:null;
  }
  function credentials(settings) {
    if (!settings.botId) {
      if (!settings.appId && !deploymentId()) return null;
      const system=qqCredentials(settings,env);
      return settings.boundApp && system?.appId!==settings.boundApp?null:system;
    }
    const b=lookup(settings.botId);
    if (!b || !store.vault || b.owner!==identity(b.username) ||
        !allowed(store.getUser(b.username),settings.robotClass)) return null;
    try {
      return {appId:b.appId,clientSecret:store.vault.open(b.id+':'+b.appId+':'+b.owner,b.secret)};
    } catch {return null;}
  }
  function candidate(user,key,id) {
    if (!allowed(user,key)) return null;
    const current=store.getQqSchedule(key);
    if (id===undefined) id=current.botId;
    if (!mine(user,id)) return null;
    return {...current,boundApp:undefined,botId:id,robotClass:key};
  }
  function inventory(user) {
    return {supported:!!(startQrConnect && store.vault),
      bots:store.robotRows().filter(b=>b.owner===identity(user.username)).map(publicBot),
      classes:store.listClasses().filter(c=>allowed(user,c.id)).map(c=>({id:c.id,name:c.name}))};
  }
  function alertKey(meta) {
    if (!meta.help && !meta.reason && meta.last?.ok!==false) return '';
    return digest([meta.revision,meta.help,meta.status,meta.reason,meta.eventTime,meta.last]);
  }
  function dismiss(id,key) {
    const meta=store.getPushState(id,'qq_official');
    if (!key || key!==alertKey(meta) || key===meta.dismissed) return error('提醒已变化，请刷新后重试。');
    const next={...meta,help:false};
    store.setPushState(id,'qq_official',{...next,dismissed:alertKey(next)});
    return {ok:true};
  }
  function overview() {
    const bots=store.robotRows();
    const classes=store.listClasses();
    const systems=systemBots(classes).map(({key,appId,targets,stored})=>({
      key, suffix:appId.length>4?appId.slice(-4):'',
      targets:targets.map(c=>c.name+(c.archived?'（已归档）':'')),
      sources:stored.map(c=>c.name),deployment:appId===deploymentId()
    }));
    const active=classes.filter(c=>!c.archived);
    const teachers=store.listUsers().filter(u=>u.role==='teacher' && active.some(c=>c.id===u.classId))
      .map(u=>({username:u.username,classId:u.classId}));
    return {systems,bots:bots.map(b=>({...publicBot(b),owner:b.username})),teachers,classes:active.map(c=>{
      const b=bots.find(b=>b.id===c.qq.botId);
      const meta=store.getPushState(c.id,'qq_official');
      const bound=!!c.qq.groupOpenid;
      const alert=alertKey(meta);
      const dismissed=!!alert && meta.dismissed===alert;
      const status=!bound?'未绑定':!c.qq.active?'已暂停':!credentials(c.qq)?'授权异常':
        ({left:'已退群',denied:'权限不足',error:'推送异常',check:'待验证'})[meta.status] || '已绑定';
      const delegate=manager(c.id);
      return {id:c.id,name:c.name,teacher:store.getClassTeacher(c.id),manager:delegate.name || '',
        managerActive:!!delegate.owner && delegate.owner===identity(delegate.name) && allowed(store.getUser(delegate.name),c.id),
        owner:b?.username,bot:b?.name || (c.qq.botId?'个人机器人不可用':bound?'系统机器人':''),
        status:dismissed && status==='推送异常'?'待验证':status,alert:dismissed?'':alert,dismissed,help:!!meta.help,
        reason:!dismissed && bound && c.qq.active ? meta.reason || '' : '',
        schedule:bound && c.qq.active && c.qq.enabled ? c.qq.time : '',
        last:meta.last?.createdAt,lastOk:meta.last?.ok,lastKind:meta.last?.kind};
    })};
  }
  function remove(user,id) {
    if (!mine(user,id) || store.listClasses().some(c=>c.qq.botId===id)) return error('请先解除所有关联班级群。');
    store.removeRobot(id);
    return {ok:true};
  }
  function valid(s) {
    const u=userForToken(s.token);
    return scans.get(s.user.username)===s && now()<s.expires && !u?.mustChangePassword &&
      u?.username===s.user.username && allowed(u,s.classId) && s.owner===identity(u.username);
  }
  function stop(s) {
    if (!s) return;
    scans.delete(s.user.username);
    clearTimeout(s.timer);
    s.stop?.();
    delete s.image;
  }
  function failed(s,reason) {
    if (!valid(s) || s.stage==='authorized') return;
    s.stage='error';
    s.error=reason;
    delete s.image;
  }
  async function accept(s,items) {
    if (!valid(s) || s.stage!=='waiting') return;
    s.stage='checking';
    delete s.image;
    try {
      if (!Array.isArray(items) || items.length!==1) return failed(s,'请每次只授权一个机器人。');
      const appId=String(items[0].appId), clientSecret=items[0].appSecret;
      if (!/^\d{1,32}$/.test(appId) || typeof clientSecret!=='string' || !clientSecret || clientSecret.length>512)
        return failed(s,'腾讯未返回有效授权。');
      const token=await getToken({appId,clientSecret});
      if (!token) return failed(s,'机器人鉴权失败，请核对腾讯授权。');
      let profile={};
      try {
        const res=await fetchRequest(QQ_API+'/users/@me',{headers:{authorization:'QQBot '+token,'X-Union-Appid':appId},
          redirect:'error',signal:AbortSignal.timeout(8000)});
        if (res.ok) profile=await res.json();
      } catch {}
      if (!valid(s) || s.stage!=='checking') return;
      const prior=store.robotRows().find(b=>b.appId===appId);
      if (prior && prior.owner!==s.owner) return failed(s,'该机器人已归属其他个人账号，请使用原账号管理或选择自己的机器人。');
      if (!prior && systemBots().some(b=>b.appId===appId))
        return failed(s,'该机器人仍在系统配置中。请管理员在「班级管理 → QQ 群推送」清除对应的系统机器人，再重新扫码。');
      if ((prior?.id || '')!==s.replace) return failed(s,'请在原机器人上点重新授权，或选择新增机器人。');
      const id=prior?.id || randomUUID();
      const row={id,owner:s.owner,username:s.user.username,appId,
        secret:store.vault.seal(id+':'+appId+':'+s.owner,clientSecret),
        name:String(profile.username || prior?.name || '个人机器人').slice(0,80),
        avatar:safeUrl(profile.avatar,true),link:safeUrl(profile.share_url)};
      store.setPushState(id,'robot',row);
      s.stage='authorized';
      s.bot=publicBot(row);
      recordAudit(s.user,prior?'qq.renew':'qq.authorize',{classId:s.classId,target:id});
    } catch {failed(s,'无法完成腾讯授权，请检查网络后重新扫码。');}
  }
  function begin(user,token,key,replace='') {
    if (!allowed(user,key) || !startQrConnect || !store.vault) return error('此部署未启用扫码，请联系管理员。');
    if (replace && !mine(user,replace)) return error('无权重新授权此机器人。');
    stop(scans.get(user.username));
    const s={user,token,owner:identity(user.username),replace,classId:key,id:randomUUID(),stage:'loading',expires:now()+300000};
    scans.set(user.username,s);
    s.timer=setTimeout(()=>stop(s),300000);
    s.timer.unref?.();
    try {
      s.stop=startQrConnect({
        onQrDisplayed(url) {
          if (!valid(s) || !['loading','expired'].includes(s.stage)) return;
          if (!safeUrl(url)) return failed(s,'授权地址异常，请重新扫码。');
          const image=qr(0,'M');
          image.addData(url); image.make();
          s.image=image.createDataURL(6,24);
          s.stage='waiting';
        },
        onQrExpired(){if(valid(s) && s.stage==='waiting'){delete s.image;s.stage='expired';}},
        onSuccess:items=>accept(s,items),
        onFailure:()=>failed(s,'无法连接腾讯授权服务，请重试。')
      },{displayQrCodeToConsole:false});
    } catch {failed(s,'扫码服务不可用。');}
    return {id:s.id,expires:s.expires};
  }
  function poll(user,token,key,id,cancel=false) {
    const s=scans.get(user.username);
    if (!s || s.id!==id || token!==s.token || key!==s.classId || !valid(s)) return error('授权会话已失效，请重新扫码。');
    const result={stage:s.stage,image:s.image,bot:s.bot,reason:s.error};
    if (cancel || ['authorized','error'].includes(s.stage)) stop(s);
    return cancel?{ok:true}:result;
  }
  return {pinSystemTargets,releaseSystem,dismiss,allowed,grant,candidate,credentials,begin,poll,inventory,overview,remove,
    cancelToken(token){for(const s of scans.values()) if (s.token===token) stop(s);},
    clear(){for(const s of scans.values()) stop(s);}};
}
