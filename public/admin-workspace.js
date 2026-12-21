function createAdminWorkspace({ state, esc, cq, isAdmin, switchClass, selectPanel, setDate, flushPendingSave }) {
  const $ = id => document.getElementById(id);
  const channels = { wecom: "企业微信", qq: "QQ 群" };
  const paths = {
    home: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    entry: "M13 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M10 14l1-4L19 2l3 3-8 8z",
    due: "M4 5h16v16H4zM4 10h16M8 3v4m8-4v4m-8 8 3 3 5-5",
    subjects: "M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15",
    classes: "M3 21V7l9-4 9 4v14M2 21h20M9 21v-7h6v7M8 9v1m4-1v1m4-1v1",
    push: "M2 10 22 2l-8 20-4-8zM10 14 22 2",
    deliveries: "M21 12a9 9 0 1 1-3-7l3 3m0-6v6h-6M12 7v5l4 2",
    backups: "M3 6c0-5 18-5 18 0s-18 5-18 0v12c0 5 18 5 18 0V6M3 12c0 5 18 5 18 0",
    audit: "M5 3h14v18H5zM9 8h6M9 12h6M9 16h3",
    admins: "M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4q6 3 0 7m1 4q4 0 4 6",
    password: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2",
    alert: "M12 3 1 21h22zM12 10v4m0 3v.2"
  };
  const icon = name => '<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="' + paths[name] + '"/></svg>';
  for (const b of $("nav").querySelectorAll("button")) b.insertAdjacentHTML("afterbegin", icon(b.dataset.p));
  document.querySelector(".tool-wrap").append($("theme-toggle"));
  document.querySelector(".school-art").innerHTML = `<svg viewBox="0 0 440 120" fill="none">
    <circle cx="330" cy="53" r="39" fill="#e3b561" opacity=".75"/>
    <path d="M0 120Q90 57 168 90T335 85T460 70V120" fill="#bdd4b9"/>
    <path d="M0 120Q60 79 145 110T328 90T460 86V120" fill="#7ca68a"/>
    <g stroke="#396b5e" stroke-width="2" stroke-linejoin="round" fill="#fcfaf0">
      <path d="M137 113V67h208v46M129 67l12-9h198l14 9z"/>
      <path d="M208 114V53l33-23 33 23v61M199 57l42-30 42 30h-9l-33-23-33 23z"/>
      <path d="M241 28V7l23 5-23 6" fill="#e7a275"/>
      <circle cx="241" cy="61" r="10"/><path d="M241 55v7h5M229 114V92a12 12 0 0 1 24 0v22" fill="#bad2c6"/>
      ${[149,169,189,285,305,325].map(x=>'<path fill="#a8cbbb" d="M'+x+' 75h9v10h-9z m0 18h9v10h-9z"/>').join("")}
      ${[100,124,357,387].map((x,i)=>'<g transform="translate('+x+' '+(i%2?9:0)+')"><path d="M0 105V80"/><ellipse cy="69" rx="13" ry="23" fill="#93b895"/><path d="M0 105V64m0 15-6-6"/></g>').join("")}
    </g>
    <path d="M30 119Q91 92 178 111T366 103T460 108v12H30Z" fill="#527f68"/>
    <path d="M70 43q7-3 11 3 3-7 11-6m39-13q6-2 9 3 4-7 10-6" stroke="#477464" stroke-width="2"/></svg>`;
  function timestamp(date, options = {}) {
    return date ? new Date(date).toLocaleString("zh-CN", { timeZone: state.timezone || "Asia/Shanghai", month:"2-digit", day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false,...options }) : "—";
  }
  const stat = (title, value, type, tone, filter) => `<button class="metric ${tone}" data-filter="${filter}">${icon(type)}<span>${title}</span><strong>${value}</strong></button>`;
  const badge = (title, tone="") => '<span class="tag '+tone+'">'+esc(title)+'</span>';
  const empty = text => '<div class="nothing">'+esc(text)+'</div>';
  function table(headers, rows, none) {
    if (!rows.length) return empty(none);
    return '<div class="table-scroll"><table><thead><tr>'+headers.map(h=>'<th>'+h+'</th>').join("")+'</tr></thead><tbody>'+
      rows.map(cols=>'<tr>'+cols.map((c,i)=>'<td data-col="'+headers[i]+'">'+c+'</td>').join("")+'</tr>').join("")+'</tbody></table></div>';
  }
  async function api(url, method = "GET", body) {
    const response = await fetch("/api/"+url, { method, headers:{ "content-type":"application/json" }, body:JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "读取失败");
    return data;
  }
  const templates = [
    ["语文","数学","英语","科学","道法"],
    ["语文","数学","英语","物理","化学","历史","道法"],
    ["语文","数学","英语","物理","化学","生物","历史","地理","政治"]
  ];
  const subjects = () => templates[$("setup-template").selectedIndex];
  $("setup-template").onchange = () => { $("setup-subjects").textContent = subjects().join("　·　"); };
  $("setup-template").onchange();
  $("setup-form").onsubmit = async event => {
    event.preventDefault();
    const button = event.submitter;
    const form = new FormData(event.target);
    button.disabled = true;
    try {
      if (!await flushPendingSave() || state.subjectDirty) throw new Error("请先保存待处理的作业和学科设置");
      await api("setup","POST",{
        school:form.get("school"), name:form.get("className"), subjects:subjects(),
        password:form.get("password")
      });
      location.reload();
    } catch (error) { $("setup-status").textContent = error.message; button.disabled = false; }
  };
  $("demo-toggle").onclick = async event => {
    const button = event.currentTarget, id = button.dataset.id;
    if (id && !confirm("永久删除演示班及其中的所有作业？其他班级不受影响。")) return;
    button.disabled = true;
    try {
      if (!await flushPendingSave() || state.subjectDirty) throw new Error("请先保存作业和学科设置");
      await api("demo","POST",{enable:!id,id});
      location.reload();
    } catch (error) { notify(error.message); button.disabled = false; }
  };
  $("check-release").onclick = async event => {
    const button = event.currentTarget;
    button.disabled = true;
    const note = $("release-note");
    note.textContent = "正在查询 GitHub…";
    try {
      const {latest,version} = await api("release");
      const newer = latest.localeCompare(version.replace(/^v/,""),"en",{numeric:true}) > 0;
      note.textContent = newer ? "可更新到 "+latest+"，升级前请先备份。" : "当前版本已是最新或更高。";
      if (newer) {
        const link = document.createElement("a");
        link.href = "https://github.com/frayscc/HomeworkHub/releases/latest";
        link.textContent = " 查看版本说明";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        note.append(link);
      }
    } catch (error) { note.textContent = error.message; }
    finally { button.disabled=false; }
  };
  let overview = [];
  function renderHome() {
    const query = $("find-board").value.trim().toLowerCase();
    const filter = $("board-filter").value;
    const filtered = overview.filter(c => (c.name+" "+(c.teacher || "")).toLowerCase().includes(query) &&
      (filter==="all" || (filter==="empty" && !c.filled) || (filter==="filled" && c.filled) || (filter==="failed" && c.delivery==="failed")));
    $("metrics").innerHTML = stat("在用班级",overview.length,"classes","green","all")+
      stat("已有登记",overview.filter(c=>c.filled).length,"entry","blue","filled")+
      stat("尚未登记",overview.filter(c=>!c.filled).length,"due","amber","empty")+
      stat("推送异常",overview.filter(c=>c.delivery==="failed").length,"alert","rose","failed");
    $("metrics").querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",b.dataset.filter===filter));
    $("overview").innerHTML = table(["班级","登记学科","今日要交","作业推送","最近保存","操作"],filtered.map(c=>[
      '<strong>'+esc(c.name)+'</strong><small>'+esc(c.teacher || "未绑定班主任")+'</small>'+(c.needsRobotHelp?badge("需要 QQ 入群协助","fail"):""),
      '<div class="progress"><progress value="'+c.filled+'" max="'+c.total+'"></progress>'+c.filled+' / '+c.total+'</div>',
      '<button class="link" data-due="'+esc(c.id)+'" title="查看今日上交安排">'+c.due+' 项</button>',
      '<button class="link" data-history="'+esc(c.id)+'" title="查看推送记录">'+
        (c.delivery==="pending"?badge("处理中"):c.delivery==="sent"?badge("已发送","ok"):c.delivery==="failed"?badge("发送异常","fail"):c.delivery==="acknowledged"?badge("异常已处理"):badge("未发送"))+'</button>',
      c.updatedAt ? timestamp(c.updatedAt).split(" ").at(-1) : "—",
      `<div class="row-actions"><button class="link" data-work="${esc(c.id)}">录入</button><button class="link" data-manage="${esc(c.id)}">管理</button><a href="/c/${encodeURIComponent(c.slug)}" target="_blank" rel="noopener">看板 ↗</a></div>`
    ]),"没有符合条件的班级");
    $("overview-hint").textContent = "共 "+filtered.length+" 个班级 · 登记学科按有作业的科目统计，推送状态按各渠道最近一次作业发送结果汇总。";
  }
  let latestOverview = 0;
  async function home() {
    const request = ++latestOverview;
    const result = await api("dashboard");
    if (request !== latestOverview) return;
    overview = result.classes;
    $("setup-card").hidden=!result.setup.available;
    $("demo-toggle").hidden=false;
    $("demo-toggle").dataset.id=result.setup.demo;
    $("demo-toggle").textContent=result.setup.demo?"清理演示班":"创建演示班";
    document.querySelector(".brand-sub").textContent=(result.setup.school || "作业管理")+" · "+result.version;
    const failed=overview.filter(c=>c.delivery==="failed");
    $("failure-note").hidden=!failed.length;
    $("failure-text").textContent=failed.map(c=>c.name).join("、")+" 今日推送异常，请在推送记录核对接收情况再重发。";
    $("today-label").textContent = new Date(result.today+"T12:00:00Z").toLocaleDateString("zh-CN",{year:"numeric",month:"long",day:"numeric",weekday:"long",timeZone:"UTC"});
    renderHome();
  }
  $("clear-alerts").onclick=async e=>{
    const alerts=overview.filter(c=>c.delivery==="failed").map(({id,failureId})=>({id,failureId}));
    if (!alerts.length || !confirm("清除当前 "+alerts.length+" 个班级的今日推送异常提醒？发送记录会保留，不会补发消息。")) return;
    const button=e.currentTarget;
    button.disabled=true;
    try {
      await api("dashboard/clear","POST",{alerts,confirm:true});
      await home();
    } catch (error) {notify(error.message);}
    finally {button.disabled=false;}
  };
  $("find-board").oninput = $("board-filter").onchange = renderHome;
  $("metrics").onclick = e => {
    const button=e.target.closest("[data-filter]");
    if (!button) return;
    $("board-filter").value=button.dataset.filter;
    $("find-board").value="";
    renderHome();
  };
  $("overview").onclick = async e => {
    const b=e.target.closest("button");
    if (!b || !await switchClass(b.dataset.work || b.dataset.manage || b.dataset.due || b.dataset.history)) return;
    if (b.dataset.due) {
      $("due-date").value=state.today;
      return selectPanel("due");
    }
    if (b.dataset.history) {
      $("delivery-result").value=$("delivery-channel").value="";
      return selectPanel("deliveries");
    }
    if (b.dataset.work) {
      selectPanel("entry");
      if (state.selected!==state.today) await setDate(state.today);
    } else openClassDetail(state.classes.find(c=>c.id===state.classId));
  };
  let latestDue = 0;
  async function due() {
    const id=++latestDue;
    const day=$("due-date").value || state.today;
    $("due-date").value=day;
    $("due-count").textContent="";
    $("due-list").innerHTML=empty("正在读取…");
    const data=await api("due-items?date="+day+"&"+cq());
    if (id!==latestDue) return;
    $("due-count").textContent = "共 "+data.items.length+" 项 · 可回到布置日期修改上交安排";
    $("due-list").innerHTML = table(["学科","作业内容","布置日期","操作"],data.items.map(item=>[
      HomeworkDisplay.icon(item.subject)+esc(item.subject),esc(item.content),esc(item.assignedDate),
      '<button class="link" data-assigned="'+esc(item.assignedDate)+'">查看原作业</button>'
    ]),"当天没有需要上交的作业");
  }
  $("due-list").onclick=async e=>{
    const day=e.target.closest("button")?.dataset.assigned;
    if(day) { selectPanel("entry"); await setDate(day); }
  };
  $("due-date").onchange=()=>load("due");
  $("due-now").onclick=()=>{ $("due-date").value=state.today; load("due"); };
  $("due-next").onclick=()=>{ $("due-date").value=addDays(state.today,1); load("due"); };

  let history=[];
  function renderHistory() {
    const filter=$("delivery-result").value;
    const channel=$("delivery-channel").value;
    const status=r=>r.skipped?"skip":r.pending?"pending":r.ok?"ok":r.sent?"partial":"fail";
    const result={pending:"处理中",ok:"成功",fail:"失败",partial:"部分成功",skip:"已跳过"};
    const rows=history.filter(r=>(!filter||filter===status(r))&&(!channel||channel===r.channel));
    $("delivery-list").innerHTML=table(["时间","渠道","类型","发送人","结果","操作"],rows.map(r=>[
      timestamp(r.createdAt),r.retired?"已停用渠道":channels[r.channel],r.kind==="test"?"群测试":r.custom?"临时通知":r.scheduled?"定时作业":"手动作业",
      esc(r.scheduled?"系统":r.actor),badge(result[status(r)],status(r))+
        (r.total?" "+r.sent+"/"+r.total:"")+(r.ids?.length?"<small>消息 ID "+esc(r.ids.join(", "))+"</small>":"")+(r.error||r.skipped?"<small>"+esc(r.error||"没有作业")+"</small>":""),
      !r.retired&&!r.pending&&!r.ok&&!r.custom&&r.date===state.today&&r===history.find(item=>!item.retired&&item.channel===r.channel&&!item.custom&&item.date===state.today)
        ?'<button class="link" data-resend="'+r.channel+'">重新发送</button>':"—"
    ]),"没有符合条件的推送记录");
  }
  async function deliveries() {
    const id=state.classId;
    $("delivery-list").innerHTML=empty("正在读取…");
    $("delivery-plans").replaceChildren();
    history=[];
    const data=await api("deliveries?"+cq());
    if(id!==state.classId) return;
    history=data.history;
    $("delivery-plans").innerHTML=data.schedules.map(s=>{
      const last=history.find(r=>!r.retired&&r.channel===s.channel);
      const next=!s.active?"渠道已关闭":!s.enabled?"未启用定时推送":"每天 "+s.time+" · "+data.timezone+(s.lastSentDate===data.today?" · 今日已执行":"");
      return '<div class="panel plan"><h3>'+channels[s.channel]+'</h3><span>'+esc(next)+'</span><small>最近记录　'+timestamp(last?.createdAt)+'</small></div>';
    }).join("");
    renderHistory();
  }
  $("delivery-result").onchange=$("delivery-channel").onchange=renderHistory;
  $("delivery-list").onclick=e=>{
    const channel=e.target.closest("[data-resend]")?.dataset.resend;
    if(channel) preview(channel, null, true);
  };
  const dialog=$("preview-dialog");
  let pending;
  let previewRequest=0;
  function choose(channel) {
    pending.channel=channel;
    if (!pending.notice) pending.text=channel==='qq'?pending.qqPreview:pending.preview;
    $("preview-meta").textContent=pending.name+" · "+(channels[channel]||"请选择推送渠道")+
      (pending.retry?" · 将完整重发最新内容，部分成功的消息可能重复。":"");
    $("preview-text").textContent=pending.text||"本班今天尚未登记作业。";
    $("preview-confirm").hidden=!channel||!pending.text;
    $("preview-choices").hidden=!!channel||!pending.text;
  }
  async function preview(channel, notice, retry=false, onSent) {
    if(dialog.open) return;
    const request=++previewRequest;
    const id=state.classId;
    const cls=state.classes.find(c=>c.id===id);
    if(!cls || cls.archived) return;
    dialog.showModal();
    pending=null;
    $("preview-result").textContent="";
    $("preview-title").textContent=notice?"临时通知":"今日作业";
    $("preview-meta").textContent=cls.name;
    $("preview-confirm").hidden=$("preview-choices").hidden=true;
    $("preview-text").textContent="正在读取…";
    try {
      if(!notice && !await flushPendingSave()) throw new Error("请先处理录入页的保存提示。");
      const data=await api("deliveries?class="+encodeURIComponent(id));
      if(notice) data.preview=notice;
      if(request!==previewRequest||!dialog.open||id!==state.classId) return;
      pending={id,name:cls.name,text:data.preview,preview:data.preview,qqPreview:data.qqPreview,date:data.today,notice,retry,onSent,revision:data.schedules.find(s=>s.channel==='qq')?.revision};
      $("preview-text").textContent=data.preview||"本班今天尚未登记作业。";
      choose(channel);
    } catch(error) { if(request===previewRequest) $("preview-text").textContent=error.message; }
  }
  $("preview-choices").onclick=e=>{if(e.target.dataset.preview) choose(e.target.dataset.preview);};
  $("preview-confirm").onclick=async e=>{
    if(!pending || pending.id!==state.classId || !pending.channel) return;
    const task=pending;
    const button=e.currentTarget;
    button.disabled=true;
    $("preview-result").textContent="正在发送…";
    try {
      const response=await fetch("/api/"+task.channel+"/send-text?class="+encodeURIComponent(task.id),{
        method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({revision:task.revision,provider:task.channel==="qq"?"qq_official":"wecom",
          ...(task.notice?{content:task.notice}:{preview:task.text,date:task.date})})
      });
      const data=await response.json();
      if(task!==pending) return;
      if(task.channel==="qq") document.dispatchEvent(new Event("qq-delivery"));
      $("preview-result").textContent=data.skipped?"无作业，已跳过":data.ok?"已发送 "+data.sent+" 条消息":(data.sent?"已发送 "+data.sent+"/"+data.total+" 条。":"")+(data.error||"发送失败");
      if((data.ok || data.pending) && task.onSent) task.onSent();
    } catch { if(task===pending) $("preview-result").textContent="未收到发送结果，请先核对推送记录。"; }
    finally {
      button.disabled=false;
      if(task===pending) button.hidden=true;
      if(state.panel==="deliveries") load("deliveries");
    }
  };
  $("preview-today").onclick=$("entry-preview").onclick=()=>preview();
  for(const b of document.querySelectorAll("[data-dismiss]")) b.onclick=()=>b.closest("dialog").close();
  const bytes=n=>n<1048576?(n/1024).toFixed(1)+" KB":(n/1048576).toFixed(2)+" MB";
  async function backups() {
    const data=await api("backups");
    const portable=data.format==="json";
    $("auto-backup").checked=data.settings.enabled;
    $("backup-now").dataset.format=data.format;
    $("backup-format").textContent=portable?"Workers · JSON 快照不含登录会话，可离线转换为 SQLite。":"Docker / Node.js · SQLite 在线备份，下载后请妥善保管。";
    $("backup-time").value=data.settings.time;
    $("backup-zone").textContent=data.timezone+" · 保留最近 7 份自动备份，手动备份不受影响。";
    $("system-stats").innerHTML=[["版本",data.version],["运行时间",Math.floor(data.uptime/3600)+" 小时 "+Math.floor(data.uptime/60)%60+" 分钟"],[portable?"存储占用（含备份）":"数据库及写入日志",bytes(data.size)]].map(([title,value])=>'<div class="stat-line">'+title+'<strong>'+esc(value)+'</strong></div>').join("");
    $("backup-list").innerHTML=table(["备份时间","方式","文件","大小","操作"],data.files.map(f=>[
      timestamp(f.createdAt,{year:"numeric",second:"2-digit"}),badge(f.automatic?"自动":"手动"),esc(f.name),bytes(f.size),'<button class="link" data-download="'+esc(f.name)+'">下载</button>'+ (state.user.username==="admin"?' <button class="link" data-restore="'+esc(f.name)+'">恢复</button>':'')
    ]),"暂无备份，可点击「立即备份」创建第一份");
  }
  async function saveBackup(method,body) {
    const action=method==="POST";
    const button=action?$("backup-now"):$("backup-form").querySelector("button");
    button.disabled=true;
    $("backup-status").textContent=action?(button.dataset.format==="json"?"正在创建快照…":"正在备份并校验文件…"):"正在保存…";
    try {
      if (action && !await flushPendingSave()) throw new Error("请先处理录入页的保存提示。");
      await api("backups",method,body);
      await backups();
      $("backup-status").textContent=action?(button.dataset.format==="json"?"快照已保存，可下载。":"备份完成，数据库完整性检查通过。"):"已保存自动备份计划。";
    } catch(error) { $("backup-status").textContent=error.message; }
    finally { button.disabled=false; }
  }
  $("backup-now").onclick=()=>saveBackup("POST");
  $("backup-form").onsubmit=e=>{e.preventDefault();saveBackup("PUT",{enabled:$("auto-backup").checked,time:$("backup-time").value});};
  $("restore-form").onsubmit=async event=>{
    event.preventDefault();
    const button=event.submitter, password=$("restore-password").value;
    $("restore-password").value="";
    button.disabled=true;
    const cancel=$("restore-dialog").querySelector("[data-dismiss]");
    cancel.disabled=true;
    $("restore-status").textContent="正在校验并备份当前数据，请保持页面打开。";
    try {
      if (!await flushPendingSave() || state.subjectDirty) throw new Error("请先保存作业和学科设置");
      const name=$("restore-file").textContent;
      const result=await api("backups/restore","POST",{name,confirm:name,password});
      $("restore-dialog").close();
      alert("恢复完成。恢复前备份为 "+result.safety+"。请重新登录并核对推送和自动备份计划。");
      location.replace("/login.html");
    } catch (error) {
      $("restore-status").textContent=error.message;
      button.disabled=false;
      cancel.disabled=false;
    }
  };
  $("restore-dialog").oncancel=e=>{ if ($("restore-dialog").querySelector("[data-dismiss]").disabled) e.preventDefault(); };
  $("restore-dialog").onclose=()=>{ $("restore-form").reset(); };
  $("backup-list").onclick=e=>{
    const restore=e.target.closest("[data-restore]")?.dataset.restore;
    if (restore) {
      $("restore-file").textContent=restore;
      $("restore-status").textContent="";
      $("restore-dialog").showModal();
      return;
    }
    const name=e.target.closest("[data-download]")?.dataset.download;
    if(!name) return;
    $("download-file").textContent=name;
    $("download-status").textContent="";
    $("backup-dialog").showModal();
  };
  $("backup-dialog").onclose=()=>{ $("backup-password").value=""; };
  $("download-backup").onsubmit=async e=>{
    e.preventDefault();
    const button=e.submitter;
    const name=$("download-file").textContent;
    button.disabled=true;
    $("download-status").textContent="正在准备下载…";
    try{
      const body=JSON.stringify({name,password:$("backup-password").value});
      $("backup-password").value="";
      const response=await fetch("/api/backups/download",{method:"POST",headers:{"content-type":"application/json"},body});
      if(!response.ok) throw new Error((await response.json()).error);
      const link=document.createElement("a");
      link.href=URL.createObjectURL(await response.blob());
      link.download=name;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      $("backup-dialog").close();
    }catch(error){ $("download-status").textContent=error.message||"下载失败"; }
    finally {button.disabled=false;}
  };
  function notify(message) {
    $("workspace-note").hidden=!message;
    $("workspace-note").textContent=message;
  }
  const loaders={home,deliveries,backups,due};
  async function load(key) {
    if(!loaders[key]) return;
    notify("");
    try { await loaders[key](); }
    catch(error) {
      if(state.panel!==key) return;
      if(key==="due" || key==="deliveries") $(key==="due"?"due-list":"delivery-list").innerHTML=empty("读取失败");
      notify("加载失败，请刷新重试。"+error.message);
    }
  }
  for(const key of ["home","deliveries","backups"]) $("refresh-"+key).onclick=()=>load(key);
  setInterval(()=>{if(!document.hidden && state.panel==="home" && isAdmin()) home().catch(()=>notify("工作台刷新失败，当前显示上次结果。"));},60000);
  return {load,preview,notify,table,badge,timestamp};
}
