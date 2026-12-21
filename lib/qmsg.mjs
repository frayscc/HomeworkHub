import { createHash, randomInt, randomUUID } from 'node:crypto';

const id = 'qmsg';
const account = 'school';
const groupNumber = /^[1-9]\d{4,11}$/;
const hash = s=>createHash('sha256').update(s).digest('hex');
const labels = {queued:'排队中',posting:'正在提交',waiting:'已受理，等待回执',sent:'发送成功',
  rejected:'内容违规',failed:'发送失败',unknown:'结果未知，请先在群内核实'};
const invalid = error=>({ok:false,error,status:409});
const dateKey = ms=>new Date(ms+8*3600000).toISOString().slice(0,10);

export function splitQmsg(text) {
  const parts = [];
  while (text.length>1800) {
    const window = text.slice(0,1800);
    let end = window.lastIndexOf('\n\n')+2;
    if (end<=1 || !window.slice(0,end).trim()) end=window.lastIndexOf('\n')+1;
    if (!end || !window.slice(0,end).trim()) end=1800;
    if (/[\uD800-\uDBFF]/.test(text[end-1])) end--;
    parts.push(text.slice(0,end));
    text=text.slice(end);
  }
  if (text) parts.push(text);
  return parts;
}

export function qmsgPreview(text) {
  const parts = splitQmsg(text);
  const blocked = /(?:https?:\/\/|www\.|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9-]+\.(?:com|cn|net|org|io)\b)/i.test(text);
  const warning = blocked?'含网址或 IP，Qmsg酱禁止发送。':/\d{2,}/.test(text)?
    '含连续数字（日期、页码、题号等），可能被平台拦截。':'平台会审核敏感内容。';
  return {parts,blocked,warning};
}

function rejection(data,status) {
  const msg = String(data?.message || '');
  if ([401,403].includes(status) || /key|密钥|凭证|授权/i.test(msg)) return '凭证失效，请管理员检查 API Key。';
  if (/限流|频繁|次数|配额|上限/.test(msg) || status===429) return '平台限流或配额不足。';
  if (/违规|敏感|违禁|过滤/.test(msg)) return '内容违规，请核对作业内容。';
  if (/群|绑定/.test(msg)) return '请管理员检查群号和平台绑定状态。';
  return '平台拒绝提交，请核对机器人状态和群绑定。';
}

// Do not log URLs, remote error bodies or fetch exceptions: the key is in the path.
async function request(fetchRequest,key,job,query) {
  const path = query?'msg/status/':'jsend/';
  const url = 'https://qmsg.zendee.cn/v3/'+path+encodeURIComponent(key)+(query?'?msgId='+job.ids.at(-1):'');
  try {
    const response = await fetchRequest(url,{method:query?'GET':'POST',redirect:'error',
      signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json'},
      body:query?undefined:JSON.stringify({group:job.group,msg:job.parts[job.sent]})});
    const data = await response.json().catch(()=>null);
    if (response.ok && data?.success===true) return {value:data.data};
    if (response.status<500 && (data?.success===false || response.status>=400))
      return {error:rejection(data,response.status)};
  } catch {}
  return {};
}

export function createQmsg({store,fetchRequest=fetch,clock=Date.now}) {
  const db = store.qmsg;
  const config = ()=>db.account(account);
  const state = key=>store.getPushState(key,id);
  const set = (key,value)=>store.setPushState(key,id,value);
  const selected = key=>!!state(key).group;
  const occupied = (key,group)=>store.listClasses().some(c=>{
    if (key===c.id) return false;
    const other = state(c.id);
    return other.group===group || other.request?.group===group;
  });
  function describe(key,c=config()) {
    const {group,request:r,last,version} = state(key);
    const active = store.getQqSchedule(key).active;
    const expired = r?.expires && r.expires<=clock();
    const status = !c.enabled?'已停用':r ? (r.digest && !expired?'等待群聊验证':'待管理员处理'):
      !group?'未绑定':!active?'已停用':version!==c.version || (last && !last.ok && !last.pending)?'推送异常':'已绑定';
    return {status,enabled:!!c.enabled,link:c.link || '',group,last,needsRebind:!!group && version!==c.version,
      request:r && {group:r.group,requestId:r.requestId,expires:r.expires,
        verifying:!!r.digest && !expired,notice:expired?'口令已过期，请管理员重新验证。':r.notice}};
  }
  function overview() {
    const c=config();
    return {enabled:!!c.enabled,configured:!!c.key,link:c.link || '',
      used:c.day===dateKey(clock())?c.used:0,records:db.recent(),
      classes:store.listClasses().filter(cls=>!cls.archived).map(cls=>({
        id:cls.id,name:cls.name,...describe(cls.id,c)
      }))};
  }
  function configure(body) {
    const c=config(), key=body.key || c.key, link=String(body.link ?? c.link ?? '').trim();
    if (typeof body.enabled!=='boolean' || (body.enabled && !key) ||
        (key && (typeof key!=='string' || !/^[\w-]{6,256}$/.test(key)))) return invalid('请填写有效的 API Key。');
    if (link && (!/^https:\/\/(?:[\w-]+\.)*(?:qq\.com|zendee\.cn)\//i.test(link) ||
        link.length>1024 || [key,c.key].some(k=>k && link.toLowerCase().includes(k.toLowerCase())))) return invalid('请填写不含密钥的 QQ 或 Qmsg酱 HTTPS 邀请链接。');
    if (key!==c.key) {
      c.version=randomUUID();
      for (const cls of store.listClasses()) {
        const s=state(cls.id);
        if (s.request) set(cls.id,{...s,request:undefined});
      }
    }
    db.configure(account,{...c,key,link,enabled:body.enabled});
    return {ok:true};
  }
  function enqueue(key,group,text,kind,actor,extra={}) {
    const c=config();
    if (!c.enabled || !c.key) return invalid('Qmsg酱已停用，请联系管理员。');
    if (!groupNumber.test(group)) return invalid('请检查目标群号。');
    const {parts,blocked,warning}=qmsgPreview(text);
    if (blocked) return invalid(warning);
    if (!parts.length || parts.some(part=>!part.trim())) return invalid('消息包含空白分段，请检查排版。');
    const createdAt=new Date(clock()).toISOString();
    const details={provider:id,kind,pending:true,ok:false,sent:0,total:parts.length,error:labels.queued,
      custom:kind!=='homework',scheduledTime:extra.scheduledTime,ids:[]};
    const action=kind==='verify'?'qmsg.verify':!key?'qmsg.test':extra.scheduledTime?'qq.send_scheduled':'qq.send';
    const auditId=store.addAudit({actor:actor.username,ip:actor.ip,action,classId:key,target:extra.date,details});
    const job={id:auditId,account,key,group,kind,parts,createdAt,stage:'queued',due:clock(),version:c.version,
      sent:0,ids:[],details,requestId:extra.requestId,binding:state(key).binding};
    db.put(job);
    if (key && kind!=='verify') set(key,{...state(key),last:{...details,createdAt,id:auditId}});
    return {...details,status:202,recorded:true,jobId:auditId};
  }
  function manage(action,key,user,body) {
    return db.atomic(()=>{
      if (action==='settings') return configure(body);
      if (action==='admin-test') return enqueue(null,String(body.group),'HomeworkHub 公共机器人测试消息','test',user);
      const s=state(key), r=s.request, c=config();
      if (action==='verify') {
        if (!r || r.requestId!==body.requestId || !c.enabled) return invalid('申请已变化或服务已停用。');
        const teacher=store.getUser(r.teacher);
        if (teacher?.role!=='teacher' || teacher.classId!==key) return invalid('班主任已变更，请重新申请。');
        if (r.queued || r.retryAfter>clock()) return invalid('验证已排队或操作过快，请稍后再试。');
        const pin=Array.from({length:8},()=>String.fromCharCode(65+randomInt(26))).join('');
        const result=enqueue(key,r.group,'班级群验证口令：'+pin+'。请仅交给本班班主任，十分钟内有效。','verify',user,r);
        if (result.pending) {
          s.request={group:r.group,teacher:r.teacher,requestId:r.requestId,queued:true,notice:labels.queued,
            challenge:hash(pin),retryAfter:clock()+60000,job:result.jobId};
          set(key,s);
        }
        return result;
      }
      if (action==='apply') {
        if (!c.enabled || r || !groupNumber.test(String(body.group)) || occupied(key,String(body.group)))
          return invalid('请检查群号、服务状态及已有申请，该群不能重复绑定。');
        if (body.confirm!==true) return invalid('请确认群号。');
        set(key,{...s,request:{teacher:user.username,group:String(body.group),requestId:randomUUID()}});
      } else if (action==='cancel' && r && r.requestId===body.requestId) {
        set(key,{...s,request:undefined});
      } else if (action==='confirm') {
        if (!c.enabled || !r?.digest || r.expires<=clock() || r.teacher!==user.username ||
            r.requestId!==body.requestId || occupied(key,r.group)) return invalid('口令无效或已过期，请联系管理员。');
        if (hash(String(body.pin).trim().toUpperCase())!==r.digest) {
          r.tries++;
          if (r.tries>=5) { delete r.digest; r.notice='口令已失效，请管理员重新验证。'; }
          set(key,s);
          return invalid(r.tries>=5?r.notice:'口令错误，剩余 '+(5-r.tries)+' 次。');
        }
        set(key,{account,version:c.version,group:r.group,binding:randomUUID()});
        store.setQqSchedule(key,{...store.getQqSchedule(key),active:true,enabled:true});
      } else if (action==='unlink' && body.confirm===true && s.group && body.group===s.group) {
        set(key,{});
        store.setQqSchedule(key,{...store.getQqSchedule(key),active:false,enabled:false});
      } else if (action==='test' && s.group && s.version===c.version && body.confirm===true) {
        return enqueue(key,s.group,'HomeworkHub 班级群测试消息','test',user);
      } else return invalid('状态已变化，请刷新后重试。');
      return {ok:true};
    });
  }
  function send(key,settings,text,options) {
    return db.atomic(()=>{
      const s=state(key);
      const result=s.version!==config().version?invalid('学校账号已更换，请重新绑定。'):
        enqueue(key,s.group,text,options.custom?'notice':'homework',options,options);
      if (options.scheduledTime) store.markQqScheduleSent(key,options.date);
      if (!result.recorded) set(key,{...s,last:{ok:false,error:result.error,createdAt:new Date(clock()).toISOString()}});
      return {...result,provider:id};
    });
  }
  function update(job,stage,error) {
    const pending=['queued','posting','waiting'].includes(stage);
    const details={...job.details,ids:job.ids,sent:job.sent,stage,pending,ok:stage==='sent',
      error:stage==='sent'?undefined:error || labels[stage]};
    job.stage=stage;
    if (pending) db.put(job);
    db.resolve(job,details);
    if (!job.key || !store.getClass(job.key)) return;
    const s=state(job.key);
    if (job.kind==='verify' && s.request?.job===job.id) {
      const r=s.request;
      r.notice=details.error || '已发送，请填写群内口令。';
      if (['waiting','sent','unknown'].includes(stage) && r.challenge) {
        r.digest=r.challenge;
        r.expires=clock()+600000;
        r.tries=0;
        delete r.challenge;
      }
      if (!pending) {
        r.queued=false;
        if (stage==='failed' || stage==='rejected') delete r.digest;
      }
      set(job.key,s);
    } else if (s.last?.id===job.id) set(job.key,{...s,last:{...details,id:job.id,createdAt:job.createdAt}});
  }
  function claim() {
    const now=clock(), c=config();
    // A crashed sender may have reached the platform. Never submit this part again.
    for (const old of db.ready('posting',now,10)) update(old,'unknown');
    if (c.next>now) return;
    const [job]=db.ready('queued',now);
    if (!job) return;
    const s=state(job.key), cls=job.key && store.getClass(job.key);
    const valid=job.kind==='verify'?s.request?.job===job.id:
      s.binding===job.binding && s.group===job.group && (cls?.qq.active || job.kind==='test') &&
      (!job.details.scheduledTime || (cls?.qq.enabled && cls.qq.time===job.details.scheduledTime));
    if (!c.enabled || job.version!==c.version || (job.key && (!cls || cls.archived || !valid)) ||
        now-Date.parse(job.createdAt)>3600000) {
      update(job,'failed','任务过期、已取消或绑定已变更。');
      return;
    }
    const day=dateKey(now);
    if (c.day!==day) { c.day=day; c.used=0; }
    if (c.used>=500) { update(job,'failed','今日安全限额已用完。'); return; }
    c.used++;
    c.next=now+11000;
    db.configure(account,c);
    job.day=day;
    job.due=now+15000;
    update(job,'posting');
    return {job,key:c.key};
  }
  async function post() {
    const task=db.atomic(claim);
    if (!task) return;
    const {job,key}=task;
    const {value,error}=await request(fetchRequest,key,job,false);
    db.atomic(()=>{
      const c=config();
      c.next=clock()+3100;
      db.configure(account,c);
      if (error) return update(job,'failed',error);
      if (!Number.isSafeInteger(value) || value<1) return update(job,'unknown','网络或响应异常，结果未知，请先核实。');
      job.ids.push(value);
      job.parts[job.sent]='';
      job.due=clock()+3000;
      job.until=clock()+600000;
      update(job,'waiting');
    });
  }
  async function poll(job) {
    const c=config();
    if (job.until<=clock() || job.version!==c.version) return db.atomic(()=>update(job,'unknown'));
    const {value,error}=await request(fetchRequest,c.key,job,true);
    db.atomic(()=>{
      if (value===1) {
        job.sent++;
        job.due=clock();
        update(job,job.sent===job.parts.length?'sent':'queued');
      } else if (value===2) {
        const current=config();
        if (current.day===job.day) db.configure(account,{...current,used:Math.max(0,current.used-1)});
        update(job,'rejected');
      } else if (value===-1) update(job,'failed','发送失败，请检查机器人及平台群绑定。');
      else {
        job.due=clock()+10000;
        update(job,'waiting',error || (value===0?labels.waiting:'查询回执异常，稍后再查。'));
      }
    });
  }
  let busy=false;
  async function tick() {
    if (busy) return;
    busy=true;
    try {
      const results=await Promise.allSettled([post(),...db.ready('waiting',clock(),4).map(poll)]);
      if (results.some(r=>r.status==='rejected')) throw Error('Queue operation failed');
    } finally { busy=false; }
  }
  return {id,selected,describe,overview,manage,send,tick,busy:()=>busy};

}
