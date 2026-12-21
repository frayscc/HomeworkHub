function createRobotUI({workspace,esc,cq,groupBinding,apply,home}) {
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
    document.getElementById('qq-binding').hidden=!b;
    if (!b) info.textContent=inventory?.supported?'请用手机 QQ 扫码创建或授权自己的机器人。':'此部署暂不支持扫码，请联系管理员。';
    else if (id!==schedule.botId) info.textContent='请完成下方群验证。成功前仍保留原推送目标。';
    else info.textContent=!inventory?.supported?'此部署使用系统接入，如需扫码请联系管理员启用 Node 服务。':
      schedule.bound?'当前班级 · '+classes.selectedOptions[0]?.textContent:
        '机器人已授权，请继续绑定班级群。';
  }
  function render(data) {
    schedule=data;
    if (!inventory) return groupBinding.render(data);
    picker.replaceChildren(...inventory.bots.map((b,i)=>new Option(b.name+' · '+(i+1),b.id)));
    picker.hidden=!inventory.bots.length;
    if (inventory.bots.some(b=>b.id===data.botId)) picker.value=data.botId;
    picker.dataset.selected=picker.value;
    showBot(picker.value);
    groupBinding.select(data,picker.value || undefined);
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
  const dialog=el('dialog'), manager=el('manager'), save=el('save'), revoke=el('revoke');
  const {badge,table,timestamp}=workspace;
  let request=0, editing, saving=false;
  const detail=(main,sub)=>'<div>'+main+(sub?'<small>'+esc(sub)+'</small>':'')+'</div>';
  function editDelegate(c,data) {
    editing=c;
    el('title').textContent=c.name+' · 推送代管';
    el('error').textContent='';
    const eligible=data.teachers.filter(t=>t.classId!==c.id);
    manager.replaceChildren(new Option(eligible.length?'请选择其他班级的班主任':'暂无其他在用班级的班主任',''));
    for (const t of eligible) {
      const homeClass=data.classes.find(cls=>cls.id===t.classId);
      manager.add(new Option(t.username+' · '+homeClass.name,t.username));
    }
    if (c.managerActive) manager.value=c.manager;
    revoke.hidden=!c.manager;
    el('warning').textContent=c.manager?'当前代管人为 '+c.manager+'。更换或取消代管后，原代管人的机器人可能无法继续推送。':'';
    manager.onchange();
    dialog.showModal();
  }
  manager.onchange=()=>{save.disabled=saving || !manager.value || (editing.managerActive && manager.value===editing.manager);};
  el('close').onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(saving) e.preventDefault();};
  async function grant(name) {
    const c=editing;
    if (saving || !confirm(name?'确认让 '+name+' 代管 '+c.name+' 的 QQ 推送？':'确认取消 '+c.manager+' 对 '+c.name+' 的代管？')) return;
    saving=manager.disabled=save.disabled=revoke.disabled=el('close').disabled=true;
    try {
      await api('/grant?class='+encodeURIComponent(c.id),'POST',{username:name,previous:c.manager,confirm:true});
      dialog.close();
      await admin();
    } catch(e) {el('error').textContent=e.message;}
    finally {
      saving=manager.disabled=revoke.disabled=el('close').disabled=false;
      manager.onchange();
    }
  }
  el('form').onsubmit=e=>{e.preventDefault();if (!save.disabled) grant(manager.value);};
  revoke.onclick=()=>grant('');
  async function confirmedAction(button,path,body,message) {
    if (!confirm(message)) return;
    button.disabled=true;
    try {
      await api(path,'POST',{...body,confirm:true});
      await admin();
    } catch(e) {el('feedback').textContent=e.message;}
    finally {button.disabled=false;}
  }
  function renderSystems(systems) {
    const root=el('systems');
    root.hidden=!systems.length;
    root.replaceChildren();
    for (const bot of systems) {
      const row=document.createElement('div'), text=document.createElement('div');
      const title=document.createElement('strong'), note=document.createElement('small');
      const button=document.createElement('button');
      title.textContent='系统机器人'+(bot.suffix?' · 尾号 '+bot.suffix:'');
      const impact=bot.targets.length?'将解除以下班级的群绑定并暂停 QQ 推送：'+bot.targets.join('、'):'没有使用此配置的群绑定。';
      const source=[bot.deployment?'服务器配置':'',...bot.sources].filter(Boolean).join('、');
      note.textContent='来源：'+source+'。'+impact;
      text.append(title,note);
      button.type='button';
      button.className='btn sm';
      button.textContent='清除系统机器人';
      button.onclick=()=>confirmedAction(button,'/release',{key:bot.key},
        '确认清除'+title.textContent+'？\n'+impact+'\n仅清除本站旧配置，不会注销腾讯机器人。清除后请班主任重新扫码、绑定群并开启推送。');
      row.append(text,button);
      root.append(row);
    }
  }
  async function admin() {
    const seq=++request, feedback=el('feedback'), list=el('list');
    el('reload').disabled=true;
    feedback.textContent='正在读取推送状态…';
    try {
      const data=await api();
      if (seq!==request) return;
      const rows=data.classes;
      renderSystems(data.systems || []);
      el('summary').textContent='已绑定 '+rows.filter(c=>c.status!=='未绑定').length+' / '+rows.length+' 班';
      feedback.textContent='个人机器人 '+data.bots.length+' 台 · 仅显示在用班级';
      list.innerHTML=table(['班级 / 班主任','机器人 / 所属账号','群状态','定时推送','最近发送','推送代管'],rows.map((c,i)=>[
        detail('<strong>'+esc(c.name)+'</strong>',c.teacher || '未设班主任'),
        detail(esc(c.bot || '—'),c.owner),
        detail(badge(c.status,c.status==='已绑定'?'ok':['已暂停','未绑定','待验证'].includes(c.status)?'':'fail'),c.reason)+
          (c.help?'<small>需要入群协助</small>':'')+
          (c.alert?'<button class="link" data-dismiss-alert="'+i+'">清除提醒</button>':''),
        c.schedule?'每天 '+esc(c.schedule):c.status==='未绑定'?'—':'未开启',
        c.dismissed && !c.lastOk?'提醒已清除':c.last?detail(badge((c.lastKind==='test'?'测试':'')+(c.lastOk?'成功':'失败'),c.lastOk?'ok':'fail'),timestamp(c.last,{year:'numeric'})):'暂无记录',
        detail('<button class="link" data-grant="'+i+'" aria-label="'+esc(c.name)+' 推送代管">'+(c.manager?'更改代管':'设置代管')+'</button>',c.manager+(c.manager && !c.managerActive?'（失效）':''))
      ]),'暂无在用班级');
      list.onclick=e=>{
        const dismiss=e.target.closest('[data-dismiss-alert]');
        if (dismiss) {
          const row=rows[dismiss.dataset.dismissAlert];
          return confirmedAction(dismiss,'/dismiss?class='+encodeURIComponent(row.id),{alert:row.alert},
            '清除 '+row.name+' 的机器人提醒？保留发送记录，不改变群绑定或定时计划。');
        }
        const button=e.target.closest('[data-grant]');
        if (button) editDelegate(rows[button.dataset.grant],data);
      };
    } catch {
      if (seq===request) feedback.textContent='读取失败，请刷新后再操作。';
    } finally { if (seq===request) el('reload').disabled=false; }
  }
  el('reload').onclick=admin;
  return {render,load,admin};
}
