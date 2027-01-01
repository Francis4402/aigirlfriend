import FFT from 'fft.js';
import { InferenceSession, Tensor } from 'onnxruntime-web/wasm';

// Whisper's 16 kHz, 25 ms Hann window and 10 ms frame stride. The FFT is
// zero-padded to 512 samples, with the frequency bins scaled to the mel bands.
function spectrogram(samples: Int16Array) {
    const fft = new FFT(512);
    const output = fft.createComplexArray();
    const window = new Float32Array(512);
    const frames = 3000;
    const mel = new Float32Array(80 * frames);
    const hz = (step: number) => step < 15 ? step * 200 / 3 : 1000 * Math.exp((step - 15) * Math.log(6.4) / 27);
    const edges = Array.from({ length: 82 }, (_, i) => hz(i * 45.2456404719 / 81));
    const filters = Array.from({ length: 80 }, (_, band) => {
        const start = edges[band]!;
        const center = edges[band + 1]!;
        const end = edges[band + 2]!;
        const bins: [number, number][] = [];
        for (let i = Math.ceil(start * 512 / 16000); i <= end * 512 / 16000; i++) {
            const freq = i * 16000 / 512;
            const weight = Math.min((freq - start) / (center - start), (end - freq) / (end - center));
            bins.push([i, weight * 2 / (end - start) * 400 / 512]);
        }
        return bins;
    });
    const hann = Float32Array.from({ length: 400 }, (_, i) => 0.5 - 0.5 * Math.cos(i * Math.PI / 200));
    let peak = -10;
    mel.fill(-10);
    for (let frame = 0; frame < Math.min(frames, Math.ceil((samples.length + 200) / 160)); frame++) {
        for (let i = 0; i < 400; i++) {
            const index = Math.abs(frame * 160 + i - 200);
            window[i] = (samples[index] ?? 0) / 32768 * hann[i]!;
        }
        fft.realTransform(output, window);
        for (let band = 0; band < 80; band++) {
            let energy = 0;
            for (const [bin, weight] of filters[band]!) {
                energy += (output[2 * bin]! ** 2 + output[2 * bin + 1]! ** 2) * weight;
            }
            const value = Math.log10(Math.max(1e-10, energy));
            peak = Math.max(peak, value);
            mel[band * frames + frame] = value;
        }
    }
    for (let i = 0; i < mel.length; i++) mel[i] = (Math.max(mel[i]!, peak - 8) + 4) / 4;
    return new Tensor('float32', mel, [1, 80, frames]);
}

export async function createRecognizer(encoder: Blob, decoder: Blob, tokens: Blob) {
    const options: InferenceSession.SessionOptions = { executionProviders: ['wasm'] };
    const [encoderBytes, decoderBytes, vocabulary] = await Promise.all([
        encoder.arrayBuffer(), decoder.arrayBuffer(), tokens.text(),
    ]);
    const encode = await InferenceSession.create(encoderBytes, options);
    const decode = await InferenceSession.create(decoderBytes, options);
    const words = vocabulary.trim().split('\n').map(line => line.split(' ')[0]!);
    return async (audio: string) => {
        const bytes = Uint8Array.from(atob(audio), c => c.charCodeAt(0));
        const samples = new Int16Array(bytes.buffer);
        if (!samples.some(sample => Math.abs(sample) > 240)) return '';
        const cross = await encode.run({ mel: spectrogram(samples) });
        const shape = [4, 1, 448, 384];
        let keys = new Tensor('float32', new Float32Array(4 * 448 * 384), shape);
        let values = new Tensor('float32', new Float32Array(4 * 448 * 384), shape);
        let ids = [50257n, 50362n];
        let offset = 0;
        let text = '';
        let noSpeech = 0;
        let logProbability = 0;
        for (let step = 0; step < 128; step++) {
            const out = await decode.run({
                tokens: new Tensor('int64', BigInt64Array.from(ids), [1, ids.length]),
                in_n_layer_self_k_cache: keys,
                in_n_layer_self_v_cache: values,
                n_layer_cross_k: cross.n_layer_cross_k!,
                n_layer_cross_v: cross.n_layer_cross_v!,
                offset: new Tensor('int64', BigInt64Array.of(BigInt(offset)), [1]),
            });
            const scores = out.logits!.data as Float32Array;
            const start = scores.length - 51864;
            // Whisper's first distribution (at the start token) includes the
            // no-speech token. The last distribution predicts the next word.
            if (step === 0) {
                let total = 0;
                for (let i = 0; i < start; i++) total += Math.exp(scores[i]! - scores[50361]!);
                noSpeech = 1 / total;
            }
            let best = 50256;
            for (let i = 0; i < 50256; i++) {
                if (scores[start + i]! > scores[start + best]!) best = i;
            }
            let total = 0;
            for (let i = 0; i <= 50256; i++) total += Math.exp(scores[start + i]! - scores[start + best]!);
            logProbability -= Math.log(total);
            if (best === 50256) {
                if (noSpeech > 0.6 && logProbability / (step + 1) < -1) return '';
                break;
            }
            text += atob(words[best]!);
            offset += ids.length;
            ids = [BigInt(best)];
            keys = out.out_n_layer_self_k_cache! as typeof keys;
            values = out.out_n_layer_self_v_cache! as typeof values;
        }
        return new TextDecoder().decode(Uint8Array.from(text, c => c.charCodeAt(0))).trim();
    };
}
