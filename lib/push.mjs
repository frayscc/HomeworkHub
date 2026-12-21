export const QQ_API = 'https://api.bot.qq.com';
const QQ_TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';
const BYTE_LIMITS = { wecom: 2048, qq: 2000 };
const CIRCLED = [...'①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'];

export function formatHomeworkText(date, subjects, items, includeDue = false) {
  const [, month, day] = date.split('-').map(Number);
  const sections = subjects.flatMap(subject => {
    const entries = items.filter(item => item.subject === subject && item.content?.trim())
      .sort((a,b)=>Number(!!a.reminder)-Number(!!b.reminder) || (a.reminder?0:a.sortOrder-b.sortOrder));
    if (!entries.length) return [];
    const lines = entries.map(({ content, dueDate }, index) => {
      const [, m, d] = includeDue && dueDate ? dueDate.split('-').map(Number) : [];
      const suffix = m && d ? `（${m}月${d}日上交）` : '';
      return `${CIRCLED[index] || `${index + 1}. `}${content}${suffix}`;
    });
    return [`${subject}：\n${lines.join('\n')}`];
  });
  return sections.length ? [`${month}月${day}日作业`, ...sections, '今日事今日毕'].join('\n\n') : '';
}

export function splitText(text, byteLimit) {
  const parts = [];
  let current = '';
  let bytes = 0;
  for (const line of text.split(/(?<=\n)/u)) {
    if (bytes + Buffer.byteLength(line) > byteLimit && current) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      bytes = 0;
    }
    for (const char of line) {
      const size = Buffer.byteLength(char);
      if (bytes + size > byteLimit) {
        if (current.trim()) parts.push(current.trim());
        current = '';
        bytes = 0;
      }
      current += char;
      bytes += size;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function isAllowedWecomWebhook(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://qyapi.weixin.qq.com' &&
      !url.username && !url.password &&
      url.pathname === '/cgi-bin/webhook/send' && Boolean(url.searchParams.get('key'));
  } catch {
    return false;
  }
}

export function isValidQqGroupOpenid(value) {
  return /^[a-zA-Z0-9_-]{8,128}$/.test(value);
}

export function qqCredentials({ appId, appSecret }, env = process.env) {
  const id = appId || env.QQ_BOT_APP_ID?.trim();
  const secret = appId ? appSecret : env.QQ_BOT_APP_SECRET?.trim();
  return id && secret ? { appId: id, clientSecret: secret } : null;
}

function failure(status, error, sent = 0, total = 0) {
  return { ok: false, status, error, sent, total };
}

export function createQqTokenProvider(fetchRequest = fetch) {
  const tokens = new Map();
  async function getToken(credentials, signal = AbortSignal.timeout(15_000)) {
    const { appId, clientSecret } = credentials;
    const cached = tokens.get(appId);
    if (cached?.clientSecret === clientSecret && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const response = await fetchRequest(QQ_TOKEN_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(credentials), redirect: 'error', signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) return null;
    const expiresAt = Date.now() + (Number(data.expires_in) || 7200) * 1000;
    tokens.set(appId, { clientSecret, token: data.access_token, expiresAt });
    return data.access_token;
  }
  getToken.invalidate=appId=>tokens.delete(appId);
  return getToken;
}

export function createTextSender(fetchRequest = fetch, getToken = createQqTokenProvider(fetchRequest)) {
  const nextSlot=new Map();
  async function throttle(appId) {
    const now=Date.now();
    const slot=Math.max(now,nextSlot.get(appId)||0);
    nextSlot.set(appId,slot+1000);
    if (slot>now) await new Promise(resolve=>setTimeout(resolve,slot-now));
  }
  async function post(url, body, headers = {}) {
    const response = await fetchRequest(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000)
    });
    const data = await response.json().catch(() => ({}));
    return { ok:response.ok, data, status:response.status, retryAfter:Number(response.headers?.get('retry-after')) };
  }

  return async function sendText(channel, settings, content) {
    const isQq = channel === 'qq';
    const credentials = isQq ? qqCredentials(settings) : null;
    if (isQq && (!credentials || !isValidQqGroupOpenid(settings.groupOpenid))) {
      return failure(400, '请先绑定班级 QQ 群，机器人未配置时请联系管理员');
    }
    if (!isQq && !isAllowedWecomWebhook(settings.webhook)) return failure(400, '请先保存企业微信 Webhook');

    const parts = splitText(content, BYTE_LIMITS[channel]);
    let sent = 0;
    try {
      let token = isQq ? await getToken(credentials) : null;
      if (isQq && !token) return failure(502, 'QQ 机器人鉴权失败，请联系管理员检查配置', sent, parts.length);
      for (const part of parts) {
        const sendPart=async()=>{
          await throttle(credentials.appId);
          if (settings.stillValid && !settings.stillValid()) return {ok:false,status:409,data:{}};
          return post(`${QQ_API}/v2/groups/${encodeURIComponent(settings.groupOpenid)}/messages`,
            {msg_type:0,content:part},{authorization:'QQBot '+token,'X-Union-Appid':credentials.appId});
        };
        let result=isQq?await sendPart():await post(settings.webhook,{msgtype:'text',text:{content:part}});
        // Retry only a definitive refusal, never a POST timeout or missing receipt.
        if (isQq && result.status===401) {
          getToken.invalidate?.(credentials.appId);
          token=await getToken(credentials);
          if (token) result=await sendPart();
        } else if (isQq && result.status===429 && result.retryAfter>0 && result.retryAfter<=10) {
          nextSlot.set(credentials.appId,Math.max(nextSlot.get(credentials.appId)||0,Date.now()+result.retryAfter*1000));
          result=await sendPart();
        }
        const {ok,data}=result;
        if (!ok || (isQq ? !data.id : data.errcode !== 0)) {
          const code = Number(isQq ? data.code : data.errcode);
          const result = failure(502, `平台拒绝发送${code ? `（错误码 ${code}）` : ''}`, sent, parts.length);
          if (isQq && code) result.platformCode = code;
          return result;
        }
        sent++;
      }
      return { ok: true, status: 200, sent, total: parts.length };
    } catch {
      return failure(504, '连接推送平台失败', sent, parts.length);
    }
  };
}
