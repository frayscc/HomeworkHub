function createRobotUI({cq,groupBinding,apply,home}) {
  const el=id=>document.getElementById('robot-'+id);
  const classes=el('class'), picker=el('picker'), info=el('info');
  let inventory, schedule, scan, timer, starting=false;
  async function api(path='',method='GET',body) {
    const res=await fetch('/api/qq/robots'+path+(path.includes('?')?'&':'?')+cq(),{
      method,headers:{'Content-Type':'application/json'},body:body && JSON.stringify(body)
    });
    const data=await res.json();
    if (!res.ok) throw Error(data.error || '操作失败，请刷新。');
    return data;
  }
  function showBot(id) {
    const b=inventory?.bots.find(b=>b.id===id);
    el('actions').hidden=!b;
    el('avatar').hidden=!b?.avatar;
    if (b?.avatar) el('avatar').src=b.avatar;
    el('renew').hidden=!inventory?.supported;
    el('add').textContent=b?'扫码添加另一台':'扫码绑定机器人';
    if (id!==schedule.botId) info.textContent='请完成下方群验证。成功前仍保留原推送目标。';
    else info.textContent=!inventory?.supported?'此部署使用系统接入，如需扫码请联系管理员启用 Node 服务。':
      schedule.bound?'当前班级 · '+classes.selectedOptions[0]?.textContent:
        b?'机器人已授权，请继续绑定班级群。':'可扫码授权自己的机器人，或使用学校提供的系统机器人。';
  }
  function render(data) {
    schedule=data;
    if (!inventory) return groupBinding.render(data);
    picker.dataset.selected=data.botId;
    picker.replaceChildren(new Option('系统机器人','system'),...inventory.bots.map((b,i)=>new Option(b.name+' · '+(i+1),b.id)));
    if (![...picker.options].some(o=>o.value===data.botId)) picker.add(new Option('本班已关联机器人',data.botId));
    picker.value=data.botId;
    showBot(data.botId);
    groupBinding.select(data);
    const extra=classes.value!==home();
    const panel=picker.closest('[data-channel]');
    for(const node of panel.querySelectorAll('[data-push-action="notice"],[data-push-action="homework"],[data-push-content]'))
      (node.closest('label') || node).hidden=extra;
  }
  async function load() {
    if (scan || groupBinding.locked()) return;
    try {
      const selected=classes.value || home();
      inventory=await api();
      classes.replaceChildren(...inventory.classes.map(c=>new Option(c.name,c.id)));
      if (inventory.classes.some(c=>c.id===selected)) classes.value=selected;
      classes.dataset.loaded=classes.value;
      el('class-row').hidden=classes.length<2;
      el('add').hidden=!inventory.supported;
      if(schedule && !groupBinding.locked()) render(schedule);
    } catch { info.textContent='无法读取机器人，请刷新重试。'; }
  }
  classes.onchange=async()=>{
    const previous=classes.dataset.loaded;
    if (starting || scan || groupBinding.locked()) {
      classes.value=previous;
      info.textContent='请先完成或取消当前验证。';
      return;
    }
    const panel=classes.closest('[data-channel]');
    panel.inert=true;
    try {
      const res=await fetch('/api/qq/schedule?'+cq());
      if(!res.ok) throw Error();
      apply((await res.json()).schedule);
      classes.dataset.loaded=classes.value;
    } catch {classes.value=previous;info.textContent='班级授权已变化，请刷新。';}
    finally {panel.inert=false;}
  };
  picker.onchange=()=>{
    if (starting || scan || groupBinding.locked()) {picker.value=picker.dataset.selected || schedule.botId;return;}
    picker.dataset.selected=picker.value;
    showBot(picker.value);
    groupBinding.select(schedule,picker.value);
  };
  function finish() {
    clearTimeout(timer);
    scan=null;
    el('qr').removeAttribute('src');
    el('qr').hidden=el('scan').hidden=true;
    document.getElementById('qq-binding').inert=false;
  }
  async function poll(job) {
    if (job!==scan) return;
    try {
      const data=await api('/scan?id='+job.id);
      if (job!==scan) return;
      if (data.stage==='authorized') {
        finish();
        await load();
        picker.value=data.bot.id;
        picker.onchange();
        info.textContent='已授权 '+data.bot.name+'。'+(schedule.botId===data.bot.id?'原有群绑定保持不变。':'请邀请机器人入群并完成群验证。');
        return;
      }
      if (data.stage==='error') throw Error(data.reason);
      el('qr').hidden=!data.image;
      if (data.image && el('qr').src!==data.image) el('qr').src=data.image;
      info.textContent=({loading:'正在获取二维码…',expired:'二维码已过期，正在刷新…',waiting:'等待手机 QQ 扫码确认',checking:'正在核对机器人授权…'})[data.stage];
      timer=setTimeout(()=>poll(job),1800);
    } catch(e) { if(job===scan){finish();info.textContent=e.message;} }
  }
  async function cancel() {
    const old=scan;
    finish();
    if(old) await api('/scan?id='+old.id,'DELETE').catch(()=>{});
    info.textContent='已停止扫码。';
  }
  async function start(replace='') {
    if (starting || groupBinding.locked()) {info.textContent='请先取消正在进行的群验证。';return;}
    starting=true;
    try {
      if (scan) await cancel();
      scan={...await api('/scan','POST',{replace}),replace};
      el('scan').hidden=false;
      document.getElementById('qq-binding').inert=true;
      poll(scan);
    } catch(e) {finish();info.textContent=e.message;}
    finally {starting=false;}
  }
  el('add').onclick=()=>start();
  el('renew').onclick=()=>start(picker.value);
  el('refresh').onclick=()=>start(scan?.replace);
  el('cancel').onclick=cancel;
  el('remove').onclick=async()=>{
    if (scan || groupBinding.locked() || !confirm('从本站移除这台机器人？如需撤销腾讯侧授权，请同时到 QQ 官方平台处理。')) return;
    try {await api('/remove','POST',{id:picker.value,confirm:true});await load();}
    catch(e) {info.textContent=e.message;}
  };
  async function admin() {
    const feedback=el('feedback');
    try {
      const data=await api();
      feedback.textContent='个人机器人 '+data.bots.length+' 台 · 班级 '+data.classes.length+' 个';
      el('list').replaceChildren(...data.classes.map(c=>{
        const row=document.createElement('div'), name=document.createElement('span');
        row.className='field-row';
        name.textContent=[c.name,c.bot,c.owner,c.status,c.last && new Date(c.last).toLocaleString()].filter(Boolean).join(' · ');
        const input=document.createElement('input'), button=document.createElement('button');
        input.className='text-input';
        input.placeholder='额外授权账号';
        input.setAttribute('aria-label',c.name+' 的推送管理账号');
        input.value=c.manager;
        button.className='btn';
        button.textContent='保存授权';
        button.onclick=async()=>{
          if (!confirm(c.name+' · '+(input.value.trim()?'授权 '+input.value.trim()+' 管理 QQ 推送？':'撤销额外授权？')+' 更换授权可能暂停原管理人的个人机器人。')) return;
          try {
            await api('/grant?class='+encodeURIComponent(c.id),'POST',{username:input.value.trim(),confirm:true});
            await admin();
          } catch(e) {feedback.textContent=e.message;}
        };
        row.append(name,input,button);
        return row;
      }));
    } catch { feedback.textContent='无法读取机器人状态。'; }
  }
  el('reload').onclick=admin;
  return {render,load,admin};
}
