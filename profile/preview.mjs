// Shows README.md in light and dark on desktop and phone widths. Local use only.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const here = (p) => new URL(p, import.meta.url);
const port = Number(process.env.PORT ?? 4173);

// One README in one theme. Media queries inside a frame see the frame's own width.
async function readme(mode) {
  const html = (await readFile(here('../README.md'), 'utf8')).replace(/<source media="([^"]*)"/g, (_, media) => {
    const dark = /prefers-color-scheme: ?dark/.test(media);
    const width = media.match(/\(max-width[^)]*\)/)?.[0] ?? 'all';
    return `<source media="${dark && mode === 'light' ? 'not all' : width}"`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>README</title><style>
body{margin:0;font:16px/1.5 system-ui,sans-serif;background:${mode === 'dark' ? '#0d1117' : '#fff'}}
article{max-width:846px;margin:auto;padding:24px}p{margin:0 0 16px}img{max-width:100%;box-sizing:content-box}
@media(max-width:767px){article{padding:16px}}
</style><article>${html}</article></html>`;
}

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><title>README preview</title><style>
body{margin:0;padding:24px;display:flex;flex-wrap:wrap;gap:24px;align-items:flex-start;background:#8b949e;font:14px system-ui,sans-serif}
figure{margin:0}figcaption{margin-bottom:8px}iframe{border:0;display:block;height:2000px}
</style>${[['light', 894], ['dark', 894], ['light', 375], ['dark', 375]]
  .map(([mode, w]) => `<figure><figcaption>${w > 500 ? 'Desktop' : 'Phone'}, ${mode}</figcaption><iframe src="/${mode}" width="${w}" title="${mode} ${w}"></iframe></figure>`)
  .join('')}<script>
for (const f of document.querySelectorAll('iframe')) {
  const size = () => (f.style.height = f.contentDocument.documentElement.scrollHeight + 'px');
  f.onload = size;
  if (f.contentDocument?.readyState === 'complete') size();
}
</script></html>`;

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  try {
    if (pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(page);
    } else if (pathname === '/light' || pathname === '/dark') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(await readme(pathname.slice(1)));
    } else if (/^\/profile\/cards\/[\w-]+\.svg$/.test(pathname)) {
      const svg = await readFile(here(`..${pathname}`));
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }).end(svg);
    } else {
      res.writeHead(404).end('Not found');
    }
  } catch (error) {
    res.writeHead(error.code === 'ENOENT' ? 404 : 500).end(error.message);
  }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
