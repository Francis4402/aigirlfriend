import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';

const url = new URL(process.argv[2]);
if (url.protocol !== 'wss:' || !url.hostname.endsWith('.onrender.com') || url.pathname !== '/worker') {
    throw new Error('Expected the secure Render worker URL.');
}
const key = readFileSync(process.argv[3], 'utf8').trim();
const jobs = new Map();

function connect() {
    const socket = new WebSocket(url, {
        headers: { Authorization: 'Bearer ' + key },
        handshakeTimeout: 90_000,
        maxPayload: 1_500_000,
    });
    socket.on('open', () => console.log('Connected to ' + url.hostname));
    socket.on('error', error => console.error(error.message));
    socket.on('close', () => {
        for (const job of jobs.values()) job.abort();
        jobs.clear();
        console.log('Disconnected. Retrying in 10 seconds.');
        setTimeout(connect, 10_000);
    });
    socket.on('message', async bytes => {
        let message;
        try {
            message = JSON.parse(bytes.toString());
        } catch {
            return socket.terminate();
        }
        const { id, body, cancel } = message;
        if (cancel) return jobs.get(id)?.abort();
        if (typeof id !== 'string' || typeof body !== 'string' || jobs.has(id)) return;
        const controller = new AbortController();
        jobs.set(id, controller);
        const send = data => {
            if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id, ...data }));
        };
        try {
            const response = await fetch('http://127.0.0.1:8765/turn', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                signal: controller.signal,
                redirect: 'error',
            });
            if (!response.ok) throw new Error('Local AI service unavailable');
            for await (const line of response.body.pipeThrough(new TextDecoderStream())) {
                send({ line });
            }
        } catch {
            if (!controller.signal.aborted) send({ line: '{"type":"error"}\n' });
        } finally {
            jobs.delete(id);
            send({ done: true });
        }
    });
}

connect();
