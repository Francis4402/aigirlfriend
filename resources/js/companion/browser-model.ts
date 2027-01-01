import { Wllama } from '@wllama/wllama';
import wasm from '@wllama/wllama/esm/wasm/wllama.wasm?url';
import { persona } from '../../../assistant/persona.mjs';
import type { Phrase } from './audio';
import type { Turn, ReplyEvent } from './conversation';

const voiceModels = 'https://huggingface.co/abastian/kokoro-en-v0_19/resolve/main/';
const speechModels = 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny.en/resolve/main/';

export async function loadBrowserModel(files: File[], onProgress: (value: string) => void) {
    const model = files.find(file => file.name.toLowerCase().endsWith('.gguf'));
    if (!model) throw new Error('Choose a GGUF chat model.');
    const magic = await model.slice(0, 4).text();
    if (magic !== 'GGUF') throw new Error('This file is not a GGUF model.');
    const engine = new Wllama({ default: new URL(wasm, location.href).href }, { suppressNativeLog: true });
    const local = new Map(files.map(file => [file.name, file]));
    const speech = new Worker(new URL('./speech.worker.ts', import.meta.url), { type: 'module' });
    const jobs = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
    let nextJob = 0;
    speech.onmessage = ({ data }) => {
        const job = jobs.get(data.id);
        if (!job) return;
        jobs.delete(data.id);
        if (data.error) job.reject(new Error(data.error));
        else job.resolve(data.result);
    };
    speech.onerror = () => {
        for (const job of jobs.values()) job.reject(new Error('Voice engine could not start.'));
        jobs.clear();
    };
    function run<T>(action: string, input: object): Promise<T> {
        const id = ++nextJob;
        return new Promise<T>((resolve, reject) => {
            jobs.set(id, { resolve: result => resolve(result as T), reject });
            speech.postMessage({ id, action, ...input });
        });
    }
    function dispose() {
        speech.terminate();
        for (const job of jobs.values()) job.reject(new Error('Model closed'));
        jobs.clear();
        void engine.exit().catch(() => {});
    }
    async function asset(name: string, source: string) {
        const file = local.get(name);
        if (file) return file;
        const url = source + name;
        const cache = await caches.open('yuna-speech-v1');
        const cached = await cache.match(url);
        if (cached) return cached.blob();
        onProgress('Downloading ' + name + '…');
        const response = await fetch(url, { credentials: 'omit' });
        if (!response.ok) throw new Error('Choose the model folder to load the voice files locally.');
        const blob = await response.blob();
        await cache.put(url, new Response(blob)).catch(() => {});
        return blob;
    }

    try {
        onProgress('Loading ' + model.name + '…');
        await engine.loadModel([model], {
            n_ctx: 4096,
            n_threads: Math.min(6, Math.max(1, Math.floor(navigator.hardwareConcurrency / 2))),
            n_gpu_layers: engine.isSupportWebGPU() ? 999 : 0,
            reasoning: false,
        });
        onProgress('Preparing Yuna’s voice…');
        await run('voice', {
            model: await asset('model.onnx', voiceModels),
            tokens: await asset('tokens.txt', voiceModels),
            voices: await asset('voices.bin', voiceModels),
        });
    } catch (error) {
        dispose();
        throw error;
    }

    let recognition: Promise<unknown> | undefined;
    async function* reply(input: { text: string } | { audio: string }, history: Turn[], signal: AbortSignal): AsyncGenerator<ReplyEvent> {
        let text: string;
        if ('audio' in input) {
            recognition ??= (async () => {
                await run('recognizer', {
                    encoder: await asset('tiny.en-encoder.int8.onnx', speechModels),
                    decoder: await asset('tiny.en-decoder.int8.onnx', speechModels),
                    tokens: await asset('tiny.en-tokens.txt', speechModels),
                });
            })().catch(error => {
                recognition = undefined;
                throw error;
            });
            await recognition;
            signal.throwIfAborted();
            text = await run<string>('transcribe', { audio: input.audio });
        } else {
            text = input.text;
        }
        signal.throwIfAborted();
        if (text) {
            yield { type: 'user', text };
            const result = await engine.createChatCompletion({
                messages: [
                    { role: 'system', content: persona },
                    ...history.map(turn => ({ role: turn.role, content: turn.text })),
                    { role: 'user', content: text },
                ],
                max_tokens: 96,
                cache_prompt: true,
                stream: true,
                temperature: 0.78,
                top_p: 0.9,
                chat_template_kwargs: { enable_thinking: false },
                abortSignal: signal,
            });
            signal.throwIfAborted();
            const speak = async (line: string) => {
                const match = /^\[([0-9](?:,\s*[0-9]){7})\]\s*(.+)$/.exec(line.trim());
                const weights = match?.[1]?.split(',').map(n => Number(n) / 9) ?? [];
                const [smile = 0, frown = 0, lift = 0, worry = 0, joy = 0, wide = 0, sad = 0, blink = 0] = weights;
                const face = { smile, frown, lift, worry, joy, wide, sad, blink };
                const words = match?.[2] ?? line.trim();
                const sound = await run<Pick<Phrase, 'pcm' | 'sampleRate'>>('speak', { text: words, face });
                signal.throwIfAborted();
                return { type: 'phrase' as const, text: words, face, ...sound };
            };
            let pending = '';
            let count = 0;
            for await (const chunk of result) {
                signal.throwIfAborted();
                pending += chunk.choices[0]?.delta.content ?? '';
                pending = pending.replace(/<think>[\s\S]*?<\/think>/g, '');
                if (!pending.includes('\n') || pending.includes('<think>')) continue;
                const lines = pending.split('\n');
                pending = lines.pop()!;
                for (const line of lines) {
                    if (line.trim() && count < 2) {
                        yield await speak(line);
                        count++;
                    }
                }
            }
            if (pending.trim() && count < 2 && !pending.includes('<think>')) yield await speak(pending);
        }
        yield { type: 'done' };
    }
    return { reply, dispose };
}
