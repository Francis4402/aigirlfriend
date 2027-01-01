import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import { createReadStream, statSync } from 'node:fs';

const port = Number(process.env.PORT || 10000);
const phpPort = 8010;
const php = spawn('php', ['artisan', 'serve', '--host=127.0.0.1', '--port=' + phpPort, '--no-reload'], {
    stdio: 'inherit',
    env: {
        ...process.env,
        APP_KEY: process.env.APP_KEY || 'base64:' + randomBytes(32).toString('base64'),
        APP_URL: process.env.RENDER_EXTERNAL_URL || 'http://127.0.0.1:' + port,
        ASSET_URL: process.env.RENDER_EXTERNAL_URL || '',
        YUNA_BROWSER_MODE: 'true',
        PHP_CLI_SERVER_WORKERS: '2',
    },
});
php.on('exit', code => process.exit(code ?? 1));
process.on('SIGTERM', () => php.kill());

const server = createServer((req, res) => {
    // Shared memory lets the inference workers use more than one CPU thread.
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    const pathname = req.url.split('?')[0];
    if (pathname === '/yuna.vrm' || /^\/build\/assets\/[\w.-]+\.(?:wasm|mjs|js)$/.test(pathname)) {
        const file = 'public' + pathname;
        const compressed = /\bgzip\b/.test(req.headers['accept-encoding'] || '')
            && statSync(file + '.gz', { throwIfNoEntry: false });
        const stat = compressed || statSync(file, { throwIfNoEntry: false });
        if (!stat?.isFile()) return res.writeHead(404).end();
        const type = pathname.endsWith('.wasm') ? 'application/wasm'
            : pathname.endsWith('.vrm') ? 'model/gltf-binary' : 'text/javascript';
        res.writeHead(200, {
            'Content-Type': type,
            'Content-Length': stat.size,
            'Cache-Control': 'public, max-age=86400, no-transform',
            'Vary': 'Accept-Encoding',
            ...(compressed && { 'Content-Encoding': 'gzip' }),
        });
        if (req.method === 'HEAD') return res.end();
        createReadStream(compressed ? file + '.gz' : file).pipe(res);
        return;
    }
    const upstream = request({
        host: '127.0.0.1', port: phpPort, method: req.method, path: req.url, headers: req.headers,
    }, response => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
    });
    upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(503);
        res.end();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
});

server.listen(port, '0.0.0.0', () => console.log('Web service listening on port ' + port));
