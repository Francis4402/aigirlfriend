import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import wasm from '../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url';
import moduleUrl from '../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url';
import { makeSpeaker } from '../../../assistant/pronunciation.mjs';
import { createRecognizer } from './whisper';
import type { Face } from './avatar';

env.wasm.wasmPaths = {
    wasm: new URL(wasm, self.location.href).href,
    mjs: new URL(moduleUrl, self.location.href).href,
};
env.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(4, Math.max(1, Math.floor(navigator.hardwareConcurrency / 3)))
    : 1;

async function createVoice(model: Blob, tokens: Blob, voices: Blob) {
    const [session, tokenText, styles] = await Promise.all([
        InferenceSession.create(await model.arrayBuffer(), { executionProviders: ['wasm'] }),
        tokens.text(),
        voices.arrayBuffer(),
    ]);
    const vocabulary = new Map<number, number>();
    for (const line of tokenText.split('\n')) {
        const value = line.trimEnd();
        if (value.length > 2) vocabulary.set(value.codePointAt(0)!, Number(value.slice(2)));
    }
    return makeSpeaker(async (phones, speed) => {
        const ids = phones.map(code => vocabulary.get(code)).filter(id => id !== undefined);
        if (!ids.length || ids.length > 510) throw new Error('Invalid voice input');
        const data = BigInt64Array.from([0, ...ids, 0], BigInt);
        // Kokoro stores a 256-float voice embedding per speaker and phoneme count.
        const style = new Float32Array(styles, (511 + ids.length - 1) * 256 * 4, 256);
        const result = await session.run({
            tokens: new Tensor('int64', data, [1, data.length]),
            style: new Tensor('float32', style, [1, 256]),
            speed: new Tensor('float32', Float32Array.of(speed), [1]),
        });
        return result.audio!.data as Float32Array;
    }, 24000);
}

let speak: Awaited<ReturnType<typeof createVoice>>;
let transcribe: Awaited<ReturnType<typeof createRecognizer>>;

type Command =
    | { id: number; action: 'voice'; model: Blob; tokens: Blob; voices: Blob }
    | { id: number; action: 'recognizer'; encoder: Blob; decoder: Blob; tokens: Blob }
    | { id: number; action: 'speak'; text: string; face: Face }
    | { id: number; action: 'transcribe'; audio: string };

self.onmessage = async ({ data }: MessageEvent<Command>) => {
    const { id } = data;
    try {
        let result;
        if (data.action === 'voice') speak = await createVoice(data.model, data.tokens, data.voices);
        if (data.action === 'recognizer') transcribe = await createRecognizer(data.encoder, data.decoder, data.tokens);
        if (data.action === 'speak') {
            const { samples, sampleRate } = await speak(data.text, data.face);
            const pcm = new Int16Array(samples.buffer, samples.byteOffset, samples.byteLength / 2);
            self.postMessage({ id, result: { pcm, sampleRate } }, { transfer: [pcm.buffer] });
            return;
        }
        if (data.action === 'transcribe') result = await transcribe(data.audio);
        self.postMessage({ id, result });
    } catch (error) {
        self.postMessage({ id, error: error instanceof Error ? error.message : 'Voice processing failed.' });
    }
};
