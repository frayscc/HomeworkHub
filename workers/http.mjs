// Adapt Fetch to the operations shared with the Node HTTP handler.
export async function dispatch(request, handle) {
  const url = new URL(request.url);
  let onClose;
  const req = {
    url: url.pathname + url.search,
    method: request.method,
    headers: { ...Object.fromEntries(request.headers), host: url.host },
    socket: { remoteAddress: request.headers.get('cf-connecting-ip'), encrypted: url.protocol === 'https:' },
    on(event, listener) { if (event === 'close') onClose = listener; },
    destroy() { onClose?.(); },
    async *[Symbol.asyncIterator]() {
      if (request.body) yield* request.body;
    }
  };
  const headers = new Headers();
  let status = 200;
  let body = null;
  let controller;
  const encoder = new TextEncoder();
  const res = {
    headersSent: false,
    setHeader(name, value) { headers.set(name, value); },
    writeHead(code, fields) {
      status = code;
      for (const [key, value] of Object.entries(fields)) {
        if (key !== 'connection') headers.set(key, String(value));
      }
      this.headersSent = true;
    },
    write(text) {
      if (!controller) {
        body = new ReadableStream({
          start(stream) { controller = stream; },
          cancel() { onClose?.(); }
        });
      }
      if (controller.desiredSize < -32) {
        this.end();
        throw new Error('Slow event stream');
      }
      controller.enqueue(encoder.encode(text));
    },
    end(data) {
      if (controller) {
        onClose?.();
        controller.close();
      } else body = data ?? null;
    }
  };
  await handle(req, res);
  return new Response(request.method === 'HEAD' ? null : body, { status, headers });
}

export function assetHandler(assets) {
  return async (pathname, res, version) => {
    const file = pathname.startsWith('/c/') ? '/view.html' : pathname;
    if (!/^\/(?:fonts\/(?:[\w.-]+\.woff2|LICENSE-LXGW\.txt|LICENSE|THIRD_PARTY_NOTICES\.md)|[\w-]+\.(?:html|css|js|svg|png))$/.test(file)) return false;
    const asset = await assets.fetch('https://assets.internal' + file);
    if (asset.status !== 200) return false;
    const html = file.endsWith('.html');
    res.writeHead(200, {
      'content-type': asset.headers.get('content-type') || 'application/octet-stream',
      'cache-control': file.endsWith('.woff2') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-homeworkhub-version': version
    });
    res.end(html ? (await asset.text()).replaceAll('__APP_VERSION__', encodeURIComponent(version)) : asset.body);
    return true;
  };
}
