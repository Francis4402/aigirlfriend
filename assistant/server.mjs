import { createServer } from 'node:http';
import { once } from 'node:events';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createChat } from './chat.mjs';
import { createVoice } from './voice.mjs';
import { recognizedSpeech, spokenWords } from './persona.mjs';
import { previewOrigin } from './preview.mjs';
import sherpa from 'sherpa-onnx-node';

const path = file => fileURLToPath(new URL('../storage/app/ai/' + file, import.meta.url));
const required = ['model.onnx', 'tokens.txt', 'voices.bin',
    'tiny.en-encoder.int8.onnx', 'tiny.en-decoder.int8.onnx', 'tiny.en-tokens.txt'];
for (const file of required) {
    if (!statSync(path(file), { throwIfNoEntry: false })?.size) {
        throw new Error('Missing ' + file + '. Run npm run models first.');
    }
}

let speech, speak, chat;
const localModels = !process.env.AI_CHAT_BASE_URL && !process.env.AI_CHAT_ADAPTER;

async function loadModels() {
    speech = new sherpa.OfflineRecognizer({
        modelConfig: {
            whisper: {
                encoder: path('tiny.en-encoder.int8.onnx'),
                decoder: path('tiny.en-decoder.int8.onnx'),
                language: 'en',
                task: 'transcribe',
            },
            tokens: path('tiny.en-tokens.txt'),
            numThreads: 3,
        },
    });
    speak = createVoice(path);
    chat = await createChat();
}

async function transcribe(encoded) {
    const bytes = Buffer.from(encoded, 'base64');
    const samples = new Float32Array(bytes.length / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / 32768;
    if (!samples.some(sample => Math.abs(sample) > 0.007)) return '';
    const stream = speech.createStream();
    stream.acceptWaveform({ samples, sampleRate: 16000 });
    const result = await speech.decodeAsync(stream);
    return recognizedSpeech(result.text);
}

async function reply(input, send, signal) {
    const text = input.text || await transcribe(input.audio);
    if (!text || signal.aborted) return;
    send({ type: 'user', text });
    let pending = '';
    let speechQueue = Promise.resolve();
    function phrase(line) {
        const match = /^\[([0-9](?:,\s*[0-9]){7})\]\s+(.{1,600})$/.exec(line.trim());
        if (!match) throw new Error('Invalid expression data');
        const [smile, frown, lift, worry, joy, wide, sad, blink] = match[1].split(',').map(n => Number(n) / 9);
        const words = spokenWords(match[2]);
        if (!words || !/[\p{L}\p{N}]/u.test(words)) return;
        speechQueue = speechQueue.then(async () => {
            if (signal.aborted) return;
            const face = { smile, frown, lift, worry, joy, wide, sad, blink };
            const sound = input.sound ? await speak(words, face) : {};
            send({ type: 'phrase', text: words, face, ...sound });
        });
    }
    await chat(input.history, text, signal, chunk => {
        pending += chunk;
        const lines = pending.split('\n');
        pending = lines.pop();
        for (const line of lines) if (line.trim()) phrase(line);
    });
    if (pending.trim()) phrase(pending);
    await speechQueue;
}

let queue = Promise.resolve();
const server = createServer(async (request, response) => {
    const { origin, host } = request.headers;
    const preview = origin === previewOrigin;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Vary', 'Origin');
    if ((host !== '127.0.0.1:8765' && host !== 'localhost:8765') || (origin && !preview)) {
        return response.writeHead(403).end();
    }
    if (preview) {
        response.setHeader('Access-Control-Allow-Origin', previewOrigin);
        if (!localModels) return response.writeHead(403).end();
        if (request.method === 'OPTIONS' && request.url === '/turn') {
            response.setHeader('Access-Control-Allow-Methods', 'POST');
            response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
            response.setHeader('Access-Control-Max-Age', '600');
            if (request.headers['access-control-request-private-network'] === 'true') {
                response.setHeader('Access-Control-Allow-Private-Network', 'true');
            }
            return response.writeHead(204).end();
        }
        if (request.method === 'GET' && request.url === '/ready') {
            return response.writeHead(chat ? 200 : 503, { 'Content-Type': 'application/json' })
                .end('{"service":"yuna","version":1}');
        }
    }
    if (request.method !== 'POST' || request.url !== '/turn' || request.headers['content-type'] !== 'application/json') {
        response.writeHead(404).end();
        return;
    }
    if (!chat) return response.writeHead(503).end();
    const controller = new AbortController();
    response.on('close', () => controller.abort());
    response.setHeader('Content-Type', 'application/x-ndjson');
    const send = message => {
        if (!controller.signal.aborted) response.write(JSON.stringify(message) + '\n');
    };
    try {
        const chunks = [];
        let length = 0;
        for await (const chunk of request) {
            length += chunk.length;
            if (length > 1400000) throw new Error('Input too large');
            chunks.push(chunk);
        }
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (preview && !validTurn(input)) return response.writeHead(422).end();
        const task = queue.then(() => reply(input, send, controller.signal));
        queue = task.catch(() => {});
        await task;
        send({ type: 'done' });
    } catch (error) {
        if (!controller.signal.aborted) {
            console.error(error.message);
            send({ type: 'error' });
        }
    } finally {
        response.end();
    }
});

// The hosted page talks directly to this server, bypassing Laravel validation.
function validTurn(input) {
    const validText = value => typeof value === 'string' && value.trim() && value.length <= 600;
    if (!input || typeof input.sound !== 'boolean' || !Array.isArray(input.history) || input.history.length > 10) return false;
    if (!input.history.every(turn => turn && ['user', 'assistant'].includes(turn.role) && validText(turn.text))) return false;
    if (input.audio === undefined) return validText(input.text);
    if (input.text !== undefined || typeof input.audio !== 'string' || !input.audio || input.audio.length > 1280000) return false;
    const samples = Buffer.from(input.audio, 'base64');
    return samples.length % 2 === 0 && samples.toString('base64') === input.audio;
}

// Reserve the port before loading the models so another launch can wait for us.
server.listen(8765, '127.0.0.1');
await once(server, 'listening');
try {
    await loadModels();
    console.log('Yuna is ready on port 8765.');
} catch (error) {
    server.close();
    throw error;
}
