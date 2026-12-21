import { createQqTokenProvider, QQ_API } from './push.mjs';

const GROUP_AND_C2C = 1 << 25;
const disconnected = 'QQ 网关连接中断，请重新绑定。';

// A bot may serve several classes. Only active binding attempts own a connection.
export function createQqGateway({
  fetchRequest = fetch, getToken = createQqTokenProvider(fetchRequest),
  openSocket = url => new WebSocket(url)
} = {}) {
  const connections = new Map();

  function connect(bot, key) {
    const listeners = new Set();
    const controller = new AbortController();
    let socket, heartbeat, sequence = null, awaitingAck = false;
    const connection = { listeners, ready: false, close };
    connections.set(key, connection);
    const deadline = setTimeout(() => close('QQ 连接超时，请检查服务器外网连接和机器人接入方式。'), 25_000);

    function close(error) {
      if (controller.signal.aborted) return;
      connections.delete(key);
      clearTimeout(deadline);
      clearInterval(heartbeat);
      controller.abort();
      try { socket?.close(1000); } catch {}
      if (error) for (const listener of [...listeners]) listener.fail(error);
      listeners.clear();
    }
    function beat() {
      if (awaitingAck) return close(disconnected);
      awaitingAck = true;
      try { socket.send(JSON.stringify({ op: 1, d: sequence })); }
      catch { close(disconnected); }
    }
    async function open() {
      const { signal } = controller;
      const token = await getToken(bot, signal);
      if (signal.aborted) return;
      if (!token) return close('QQ 鉴权失败，请联系管理员检查机器人配置。');
      const response = await fetchRequest(QQ_API + '/gateway', {
        headers: { Authorization: 'QQBot ' + token, 'X-Union-Appid': bot.appId },
        redirect: 'error', signal
      });
      if (!response.ok) return close('获取 QQ 网关失败，请检查机器人权限及服务器出口 IP 白名单。');
      const url = new URL((await response.json()).url);
      if (signal.aborted) return;
      if (url.protocol !== 'wss:' || !url.hostname.endsWith('.qq.com') || url.username || url.password)
        return close('QQ 网关地址无效。');
      socket = openSocket(url.href);
      socket.onerror = () => close(disconnected);
      socket.onclose = () => close(disconnected);
      socket.onmessage = message => {
        if (signal.aborted) return;
        try {
          const event = JSON.parse(message.data);
          if (Number.isInteger(event.s)) sequence = event.s;
          if (event.op === 10) {
            const interval = event.d?.heartbeat_interval;
            if (heartbeat || !Number.isInteger(interval) || interval < 1000 || interval > 180_000)
              return close('QQ 网关心跳参数无效。');
            socket.send(JSON.stringify({ op: 2, d: {
              token: 'QQBot ' + token, intents: GROUP_AND_C2C, shard: [0, 1]
            } }));
            heartbeat = setInterval(beat, interval);
          } else if (event.op === 11) awaitingAck = false;
          else if (event.op === 7 || event.op === 9) close('QQ 会话失效，请确认平台已选择 WebSocket 后重试。');
          else if (event.op === 0 && event.t === 'READY' && heartbeat) {
            clearTimeout(deadline);
            connection.ready = true;
            for (const listener of listeners) listener.ready();
          } else if (connection.ready && event.op === 0 && event.t === 'GROUP_AT_MESSAGE_CREATE') {
            for (const listener of [...listeners]) listener.mention(event.d);
          } else if (connection.ready && event.op === 0 &&
              ['GROUP_DEL_ROBOT','GROUP_BOT_PROACTIVE_MSG_CHANGE'].includes(event.t)) {
            listeners.values().next().value?.change?.(event);
          }
        } catch { close('处理 QQ 网关消息失败，请重新绑定。'); }
      };
    }
    open().catch(() => close('无法连接 QQ，请检查服务器外网连接和机器人配置。'));
    return connection;
  }

  function attach(bot, listener) {
    const key = JSON.stringify([bot.appId, bot.clientSecret]);
    const connection = connections.get(key) || connect(bot, key);
    connection.listeners.add(listener);
    if (connection.ready) listener.ready();
    return () => {
      connection.listeners.delete(listener);
      if (!connection.listeners.size) connection.close();
    };
  }
  return function subscribe(bot, listener) {
    if (!listener.reconnecting) return attach(bot,listener);
    let retries=0, stopped=false, timer, detach;
    function join() {
      detach=attach(bot,{...listener,fail(reason) {
        if (stopped) return;
        if (++retries>3 || /鉴权|权限|地址无效/.test(reason)) return listener.fail(reason);
        listener.reconnecting(retries);
        timer=setTimeout(join,1000*2**retries);
        timer.unref?.();
      }});
    }
    join();
    return ()=>{stopped=true; clearTimeout(timer);detach?.();};
  };
}
