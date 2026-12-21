// The provider describes its capabilities. This guide handles group mention challenges.
function createGroupBinding({cq, apply}) {
  const el = name => document.getElementById('qq-'+name);
  const states = {unbound:'未绑定',bound:'已绑定',denied:'权限不足',left:'机器人已退群',error:'服务异常',check:'待检查'};
  const modes = {websocket:'WebSocket · 局域网可用',webhook:'Webhook · 已配置公网回调'};
  const next = el('bind'), status = el('bind-status'), result = el('result');
  let candidate, generation=0;
  let schedule, job, opened = false, guiding = false, busy = false, profile;
  async function api(path,body,method = body ? 'POST' : 'GET') {
    const scope=generation;
    const response = await fetch('/api/qq/'+path+'?'+cq()+(path==='invitation' && candidate?'&bot='+encodeURIComponent(candidate):'')+(path==='binding' && job ? '&id='+job.id : ''), {
      method, headers:{'content-type':'application/json'}, body:body && JSON.stringify(body),
      signal:AbortSignal.timeout(35000)
    });
    const data = await response.json();
    if (scope!==generation) throw new Error('已切换机器人');
    if (!response.ok) throw Object.assign(new Error(data.error || '操作未完成。'),{status:response.status});
    return data;
  }
  function feedback(text) { result.textContent = text; }
  function step(index,label,tip,action) {
    [...el('steps').children].forEach((item,i) => {
      if (i===index) item.setAttribute('aria-current','step');
      else item.removeAttribute('aria-current');
      item.classList.toggle('done',i<index);
    });
    el('bound').textContent = label;
    status.textContent = tip;
    next.hidden = !action;
    next.textContent = action || '';
    el('mode-label').hidden = index!==0 || schedule.capabilities.modes.length<2;
    el('invite-help').hidden = index!==0;
    el('instruction').hidden = index!==1 || !job?.ready;
    el('pin-label').hidden = index!==4;
    el('cancel').hidden = !job && !schedule.bound;
  }
  async function invite() {
    if (!opened || !guiding || !schedule?.configured || !schedule.capabilities.invitation || profile) return;
    profile = {};
    el('bot').textContent = '正在读取机器人资料…';
    try {
      const data = await api('invitation');
      if (data.error) throw Object.assign(new Error(data.error),{status:502});
      profile = data;
      el('bot').textContent = data.name;
      el('invite').hidden = !data.link;
      if (data.link) el('invite').href = data.link;
      else el('invite-help').textContent = '未获取到邀请链接，请联系管理员协助入群，并请群主允许群主动消息。';
    } catch (error) {
      profile = null;
      el('bot').textContent = error.status ? error.message : '未能获取机器人资料，请联系管理员。';
      el('help').open = true;
    }
  }
  function render(data) {
    schedule = data;
    const caps = data.capabilities;
    el('assist').disabled = data.help;
    el('assist').textContent = data.help ? '已在管理员工作台提交请求' : '请求管理员协助';
    const last = data.last;
    el('last').textContent = last ? '最近推送 · '+new Date(last.createdAt).toLocaleString('zh-CN')+' · '+(last.ok?'发送成功':last.error || '失败') : '暂无推送记录';
    el('group').textContent = data.bound ? data.groupName || '已关联本班 QQ 群（平台未提供群名）' : '';
    if (job) return;
    el('bound').textContent = states[data.status] || '未绑定';
    feedback(data.reason);
    el('mode').replaceChildren(...caps.modes.map(m=>new Option(modes[m]||m,m)));
    el('mode').value = data.mode;
    el('test').hidden = !caps.test || !data.configured;
    el('unlink').hidden = !caps.unlink;
    el('replace').hidden = !(data.configured || data.systemConfigured) || !caps.binding;
    el('existing').hidden = !data.bound;
    el('guide').hidden = true;
    guiding = false;
    el('help').open=!data.configured;
    if (candidate && candidate!==data.botId && data.configured) begin();
    else if (!data.configured) el('help').open = true;
    else if (!data.bound && caps.binding==='group_mention') begin();
  }
  function begin() {
    guiding = true;
    el('guide').hidden = false;
    el('existing').hidden = true;
    step(0,'等待入群','请先邀请机器人。已在群中可直接生成口令。','已邀请，生成口令');
    invite();
  }
  function reset() {
    clearTimeout(job?.timer);
    job = null;
    el('command').value = el('pin').value = '';
    el('copy').textContent = '复制口令';
    candidate=undefined;
    profile=null;
    render(schedule);
  }
  function later(current) {
    clearTimeout(current.timer);
    current.timer = setTimeout(()=>poll(current),2200);
  }
  async function poll(current) {
    if (current!==job) return;
    if (busy) return later(current);
    try {
      const data = await api('binding');
      if (current!==job) return;
      if (busy) return later(current);
      if (data.stage==='identified') return run(()=>advance('check'));
      show(data);
    } catch (error) {
      if (current!==job) return;
      if (busy) return later(current);
      if (error.status || Date.now() > job.expiresAt) { reset(); feedback(error.message); }
      else { status.textContent='连接中断，正在重新查询…'; later(current); }
    }
  }
  function show(data) {
    job.stage = data.stage;
    if (data.stage==='waiting') {
      job.ready = data.ready;
      el('command').value = data.ready ? '绑定 '+job.code : '';
      step(1,'等待验证',data.ready ? '在目标群 @机器人 并发送下方口令。'+job.until+' 前有效，请勿转发。' : data.reconnecting?'连接中断，正在重连（'+data.reconnecting+'/3）…':'正在连接 QQ 网关…');
    } else if (data.stage==='confirm') {
      step(4,'等待确认','请核对目标群，填写该群收到的 6 位验证码。确认后生效。','确认绑定');
    } else if (data.stage==='checked') {
      const role = {admin:'管理员',owner:'群主',member:'普通成员',unknown:'身份未提供'}[data.role];
      const permission = data.permission==='allowed' ? '已允许主动消息。' : 'QQ 未开放权限查询，将用测试消息验证。';
      step(3,'等待测试',(data.groupName || 'QQ 未提供群名')+' · 口令发送者：'+role+'。'+permission+'只发送验证码，不含作业。','发送测试消息');
    } else if (data.problem) {
      step(2,states[data.stage] || '服务异常',data.problem,data.stage==='left' ? '' : '重新检查权限');
    } else step(2,'检查中',data.stage==='sending' ? '正在发送测试消息…' : '正在查询群权限…');
    later(job);
  }
  async function advance(action) {
    if (action==='check') step(2,'检查中','已匹配口令，正在核实群资料和主动消息权限…');
    if (action==='test') step(3,'发送中','正在向目标群发送测试消息…');
    const data = await api('binding',{action,pin:action==='confirm'?el('pin').value.trim():undefined});
    if (!data.schedule) return show(data);
    reset();
    apply(data.schedule);
    feedback('绑定完成。请核对下方推送开关和时间。');
  }
  async function run(handler) {
    if (busy) return;
    busy = true;
    const buttons = [...el('binding').querySelectorAll('button:not(:disabled)')];
    buttons.forEach(b=>b.disabled=true);
    feedback('');
    try { await handler(); }
    catch (error) {
      if (job && (error.status===410 || error.status===403)) reset();
      else if (job) later(job);
      feedback(error.status ? error.message : '网络异常，请先核实当前状态。');
    } finally {
      busy = false;
      buttons.forEach(b=>b.disabled=false);
      el('assist').disabled = !!schedule?.help;
    }
  }
  next.onclick = ()=>run(async()=>{
    if (job) return advance(job.stage==='confirm'?'confirm':job.stage==='checked'?'test':'check');
    const data = await api('binding',{mode:el('mode').value,replace:schedule.bound,botId:candidate || schedule.botId});
    job = {...data,until:new Date(data.expiresAt).toLocaleTimeString('zh-CN',{hour12:false})};
    show({...data,stage:'waiting'});
  });
  el('copy').onclick = async()=>{
    try { await navigator.clipboard.writeText(el('command').value); el('copy').textContent='已复制'; }
    catch { el('command').select(); el('copy').textContent='请手动复制'; }
  };
  el('cancel').onclick = ()=>run(async()=>{
    if (job) await api('binding',undefined,'DELETE');
    reset();
    apply(await api('schedule').then(r=>r.schedule));
    feedback('已取消，原绑定保持不变。');
  });
  el('replace').onclick = ()=>{
    if (!confirm('确认重新绑定？新群验证成功前保留原绑定。')) return;
    if (!schedule.configured && schedule.systemConfigured) {
      candidate='system';
      schedule={...schedule,configured:true};
    }
    begin();
  };
  el('unlink').onclick = ()=>run(async()=>{
    if (!confirm('解除本班 QQ 群绑定并关闭 QQ 推送？历史记录将保留。')) return;
    apply((await api('unlink',{confirm:true})).schedule);
    feedback('已解绑并关闭 QQ 推送。');
  });
  el('test').onclick = ()=>run(async()=>{
    if (!confirm('向本班已绑定的 QQ 群发送一条测试消息？')) return;
    const data = await api('test',{confirm:true});
    render(data.schedule);
    feedback(data.schedule.last?.ok ? 'QQ 已返回发送成功，请在群内核对。' : data.schedule.reason);
  });
  el('assist').onclick = ()=>run(async()=>{
    const data = await api('assistance',{});
    schedule.help = data.schedule.help;
    el('assist').textContent='已在管理员工作台提交请求';
    feedback('管理员可在工作台看到本班的入群协助请求。');
  });
  async function refresh(check = false) {
    if (!schedule || job || guiding || busy) return;
    try {
      const data = check && schedule.capabilities.permissions ? await api('refresh',{}) : await api('schedule');
      if (!job && !guiding && !busy) render(data.schedule);
    } catch { feedback('暂时无法更新推送状态，请稍后刷新。'); }
  }
  document.addEventListener('qq-delivery',()=>refresh());
  return {render,locked:()=>busy || !!job,
    select(data,id) {
      generation++;
      profile=null;
      candidate=id;
      el('invite').hidden=true;
      el('invite-help').textContent='用手机 QQ 在机器人资料页选择「添加到群聊」，再请群主开启机器人主动发言。';
      render(id && (id!==data.botId || !data.configured)?{...data,configured:id!=='system'||data.systemConfigured,mode:id==='system'?data.mode:'websocket'}:data);
    },open() { opened=true; invite(); refresh(true); }};
}
