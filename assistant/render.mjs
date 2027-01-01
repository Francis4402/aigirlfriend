import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, request } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

const digest = Buffer.from(process.env.YUNA_WORKER_HASH ?? '', 'hex');
if (digest.length !== 32) throw new Error('Set YUNA_WORKER_HASH to the worker key digest.');
const port = Number(process.env.PORT || 10000);
const phpPort = 8010;
const relayPort = 8766;
const php = spawn('php', ['artisan', 'serve', '--host=127.0.0.1', '--port=' + phpPort, '--no-reload'], {
    stdio: 'inherit',
    env: {
        ...process.env,
        APP_KEY: process.env.APP_KEY || 'base64:' + randomBytes(32).toString('base64'),
        APP_URL: process.env.RENDER_EXTERNAL_URL || 'http://127.0.0.1:' + port,
        ASSET_URL: process.env.RENDER_EXTERNAL_URL || '',
        YUNA_AI_PORT: String(relayPort),
        PHP_CLI_SERVER_WORKERS: '2',
    },
});
php.on('exit', code => process.exit(code ?? 1));
process.on('SIGTERM', () => php.kill());

let worker;
const pending = new Map();
const sockets = new WebSocketServer({ noServer: true, maxPayload: 4_000_000 });
const publicServer = createServer((req, res) => {
    if (req.url === '/worker-status') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ connected: Boolean(worker?.readyState === WebSocket.OPEN) }));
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

publicServer.on('upgrade', (req, socket, head) => {
    const auth = req.headers.authorization || '';
    const actual = createHash('sha256').update(auth.slice(7)).digest();
    if (req.url !== '/worker' || !auth.startsWith('Bearer ') || !timingSafeEqual(actual, digest)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
    }
    sockets.handleUpgrade(req, socket, head, ws => {
        worker?.close(1000, 'Replaced');
        worker = ws;
        console.log('AI worker connected');
        ws.on('error', () => ws.terminate());
        ws.on('message', bytes => {
            try {
                const { id, line, done } = JSON.parse(bytes.toString());
                const turn = pending.get(id);
                if (!turn || turn.worker !== ws) return;
                if (done) turn.res.end();
                else if (typeof line === 'string') turn.res.write(line);
            } catch {
                ws.terminate();
            }
        });
        ws.on('close', () => {
            if (worker === ws) worker = undefined;
            for (const turn of pending.values()) {
                if (turn.worker === ws) turn.res.end('{"type":"error"}\n');
            }
        });
    });
});

// Only Laravel can call this endpoint. The PC receives just the validated
// conversation body, never arbitrary URLs, headers or commands.
const relay = createServer(async (req, res) => {
    if (req.url !== '/turn' || req.method !== 'POST') return res.writeHead(404).end();
    const target = worker;
    if (target?.readyState !== WebSocket.OPEN || pending.size >= 3) return res.writeHead(503).end();
    const chunks = [];
    let length = 0;
    try {
        for await (const chunk of req) {
            length += chunk.length;
            if (length > 1_400_000) return res.writeHead(413).end();
            chunks.push(chunk);
        }
    } catch {
        return res.destroy();
    }
    if (target.readyState !== WebSocket.OPEN) return res.writeHead(503).end();
    const id = randomUUID();
    const timeout = setTimeout(() => res.end('{"type":"error"}\n'), 85_000);
    pending.set(id, { res, worker: target });
    res.on('close', () => {
        clearTimeout(timeout);
        pending.delete(id);
        if (!res.writableFinished && target.readyState === WebSocket.OPEN) {
            target.send(JSON.stringify({ id, cancel: true }));
        }
    });
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.flushHeaders();
    target.send(JSON.stringify({ id, body: Buffer.concat(chunks).toString() }));
});

relay.listen(relayPort, '127.0.0.1');
publicServer.listen(port, '0.0.0.0', () => console.log('Web service listening on port ' + port));
