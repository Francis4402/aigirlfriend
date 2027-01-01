import { Wllama } from '@wllama/wllama';
import wasm from '@wllama/wllama/esm/wasm/wllama.wasm?url';
import { browserGrammar, browserPersona, recognizedSpeech, speechBoundary, spokenWords } from '../../../assistant/persona.mjs';
import type { Face } from './avatar';
import type { Phrase } from './audio';
import type { Turn, ReplyEvent } from './conversation';

const voiceModels = 'https://huggingface.co/abastian/kokoro-en-v0_19/resolve/main/';
const speechModels = 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny.en/resolve/main/';

export type VoiceStatus = { state: 'loading' | 'ready' | 'error'; message: string };

export async function loadBrowserModel(
    files: File[],
    onProgress: (value: string) => void,
    onVoiceStatus: (status: VoiceStatus) => void,
) {
    const models = files.filter(file => file.name.toLowerCase().endsWith('.gguf'));
    const model = models.find(file => file.name === 'chat.gguf') ?? models[0];
    if (!model) throw new Error('Choose a GGUF chat model.');
    if (models.length > 1 && model.name !== 'chat.gguf') throw new Error('Multiple models found. Choose a GGUF file.');
    const magic = await model.slice(0, 4).text();
    if (magic !== 'GGUF') throw new Error('This file is not a GGUF model.');
    const engine = new Wllama({ default: new URL(wasm, location.href).href }, { suppressNativeLog: true });
    const local = new Map(files.map(file => [file.name, file]));
    const lifetime = new AbortController();
    let speech: Worker | undefined;
    let voiceReady = false;
    let recognition: Promise<unknown> | undefined;
    const jobs = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
    let nextJob = 0;
    function stopSpeech() {
        speech?.terminate();
        speech = undefined;
        recognition = undefined;
        voiceReady = false;
        for (const job of jobs.values()) job.reject(new Error('Voice engine stopped.'));
        jobs.clear();
    }
    function startSpeech() {
        const worker = new Worker(new URL('./speech.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
            const job = jobs.get(data.id);
            if (!job) return;
            jobs.delete(data.id);
            if (data.error) job.reject(new Error(data.error));
            else job.resolve(data.result);
        };
        worker.onerror = worker.onmessageerror = () => {
            if (worker !== speech) return;
            stopSpeech();
            onVoiceStatus({ state: 'error', message: 'Voice stopped. You can still use text.' });
        };
        return worker;
    }
    function run<T>(action: string, input: object): Promise<T> {
        lifetime.signal.throwIfAborted();
        speech ??= startSpeech();
        const id = ++nextJob;
        return new Promise<T>((resolve, reject) => {
            jobs.set(id, { resolve: result => resolve(result as T), reject });
            speech!.postMessage({ id, action, ...input });
        });
    }
    function dispose() {
        lifetime.abort();
        stopSpeech();
        void engine.exit().catch(() => {});
    }
    async function asset(name: string, source: string, signal = lifetime.signal, progress?: (message: string) => void) {
        const file = local.get(name);
        if (file) return file;
        const url = source + name;
        const cache = await caches.open('yuna-speech-v1');
        const cached = await cache.match(url);
        if (cached) return cached.blob();
        const download = new AbortController();
        const requestSignal = AbortSignal.any([signal, download.signal]);
        let timeout = window.setTimeout(() => download.abort(), 30000);
        try {
            progress?.('Downloading Yuna’s voice…');
            const response = await fetch(url, { credentials: 'omit', signal: requestSignal });
            if (!response.ok || !response.body) throw new Error('Download failed.');
            if (!progress) {
                const blob = await response.blob();
                void cache.put(url, new Response(blob)).catch(() => {});
                return blob;
            }
            const reader = response.body.getReader();
            const chunks: BlobPart[] = [];
            let bytes = 0;
            let lastMB = 0;
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                clearTimeout(timeout);
                timeout = window.setTimeout(() => download.abort(), 30000);
                chunks.push(value);
                bytes += value.byteLength;
                const mb = Math.floor(bytes / 1e6);
                if (mb !== lastMB) {
                    lastMB = mb;
                    progress?.('Downloading Yuna’s voice · ' + mb + ' MB');
                }
            }
            const blob = new Blob(chunks);
            void cache.put(url, new Response(blob)).catch(() => {});
            return blob;
        } finally {
            clearTimeout(timeout);
        }
    }

    async function prepareVoice() {
        const attempt = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, attempt.signal]);
        const progress = (message: string) => {
            if (!signal.aborted) onVoiceStatus({ state: 'loading', message });
        };
        progress('Preparing Yuna’s voice…');
        let timeout: number | undefined;
        try {
            const [model, tokens, voices] = await Promise.all([
                asset('model.onnx', voiceModels, signal, progress),
                asset('tokens.txt', voiceModels, signal),
                asset('voices.bin', voiceModels, signal),
            ]);
            lifetime.signal.throwIfAborted();
            progress('Preparing Yuna’s voice…');
            await Promise.race([
                run('voice', { model, tokens, voices }),
                new Promise<never>((_, reject) => {
                    timeout = window.setTimeout(() => reject(new Error('Voice setup timed out.')), 45000);
                }),
            ]);
            voiceReady = true;
            onVoiceStatus({ state: 'ready', message: '' });
        } catch {
            if (lifetime.signal.aborted) return;
            stopSpeech();
            onVoiceStatus({ state: 'error', message: 'Voice setup failed. You can still use text.' });
        } finally {
            attempt.abort();
            clearTimeout(timeout);
        }
    }

    try {
        onProgress('Loading ' + model.name + '…');
        void prepareVoice();
        await engine.loadModel([model], {
            n_ctx: 4096,
            n_threads: Math.min(6, Math.max(1, Math.floor(navigator.hardwareConcurrency / 2))),
            n_gpu_layers: engine.isSupportWebGPU() ? 999 : 0,
            reasoning: false,
        });
    } catch (error) {
        dispose();
        throw error;
    }

    const system = { role: 'system' as const, content: browserPersona };
    const completion = {
        grammar: browserGrammar,
        cache_prompt: true,
        chat_template_kwargs: { enable_thinking: false },
    };
    // Populate the model's prefix cache while the user opens the microphone.
    // Only the system prompt is evaluated, and the result never enters the conversation.
    const warmup = engine.createChatCompletion({
        ...completion,
        messages: [system],
        max_tokens: 1,
        abortSignal: lifetime.signal,
    }).catch(() => {});

    function prepareRecognition() {
        recognition ??= (async () => {
            const [encoder, decoder, tokens] = await Promise.all([
                asset('tiny.en-encoder.int8.onnx', speechModels),
                asset('tiny.en-decoder.int8.onnx', speechModels),
                asset('tiny.en-tokens.txt', speechModels),
            ]);
            await run('recognizer', { encoder, decoder, tokens });
        })().catch(error => {
            recognition = undefined;
            throw error;
        });
        return recognition;
    }

    async function* reply(input: { text: string } | { audio: string }, history: Turn[], signal: AbortSignal): AsyncGenerator<ReplyEvent> {
        let text: string;
        if ('audio' in input) {
            await prepareRecognition();
            signal.throwIfAborted();
            text = recognizedSpeech(await run<string>('transcribe', { audio: input.audio }));
        } else {
            text = input.text;
        }
        signal.throwIfAborted();
        if (text) {
            yield { type: 'user', text };
            await warmup;
            signal.throwIfAborted();
            const result = await engine.createChatCompletion({
                ...completion,
                messages: [
                    system,
                    ...history.map(turn => ({ role: turn.role, content: turn.text })),
                    { role: 'user', content: text },
                ],
                max_tokens: 72,
                stream: true,
                temperature: 0.78,
                top_p: 0.9,
                abortSignal: signal,
            });
            signal.throwIfAborted();
            let previousFace: Face | undefined;
            const speak = async (line: string, continues: boolean) => {
                const match = /^\[([0-9]{8})\]\s*(.+)$/.exec(line.trim());
                const weights = match?.[1]?.split('').map(n => Number(n) / 9) ?? [];
                const [smile = 0, frown = 0, lift = 0, worry = 0, joy = 0, wide = 0, sad = 0, blink = 0] = weights;
                const continuation = !!previousFace;
                const face = previousFace ?? { smile, frown, lift, worry, joy, wide, sad, blink };
                previousFace = continues ? face : undefined;
                const words = spokenWords(match?.[2] ?? line);
                if (!/[\p{L}\p{N}]/u.test(words)) return;
                const sound = voiceReady
                    ? await run<Pick<Phrase, 'pcm' | 'sampleRate'>>('speak', { text: words, face })
                    : {};
                signal.throwIfAborted();
                return { type: 'phrase' as const, text: words, face, continuation, ...sound };
            };
            let pending = '';
            let count = 0;
            for await (const chunk of result) {
                signal.throwIfAborted();
                pending += chunk.choices[0]?.delta.content ?? '';
                pending = pending.replace(/<think>[\s\S]*?<\/think>/g, '');
                if (pending.includes('<think>')) continue;
                const lines = pending.split('\n');
                pending = lines.pop()!;
                for (const line of lines) {
                    if (count >= 2) break;
                    const phrase = await speak(line, false);
                    if (phrase) yield phrase;
                    if (line.trim()) count++;
                }
                // Start synthesizing the first complete clause while the model
                // writes the rest. Keep short interjections together for prosody.
                if (voiceReady && count < 2 && !previousFace && /^\[\d{8}\]/.test(pending)) {
                    const boundary = speechBoundary.exec(pending);
                    if (boundary && boundary.index >= 22 && pending.slice(boundary.index).trim()) {
                        const phrase = await speak(pending.slice(0, boundary.index), true);
                        pending = pending.slice(boundary.index + boundary[0].length);
                        if (phrase) yield phrase;
                    }
                }
            }
            if (pending.trim() && count < 2 && !pending.includes('<think>')) {
                const phrase = await speak(pending, false);
                if (phrase) yield phrase;
            }
        }
        yield { type: 'done' };
    }
    return { reply, dispose, prepareVoice, prepareRecognition };
}
