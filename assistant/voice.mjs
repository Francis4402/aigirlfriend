import { phonemize } from 'phonemizer';
import sherpa from 'sherpa-onnx-node';

async function pronunciation(text) {
    const phones = (await phonemize(text, 'en-us')).join(' ').replaceAll('ᵊ', 'ə');
    const punctuation = text.match(/[.!?,;:]$/)?.[0] ?? '';
    return [...phones + punctuation].map(char => char.codePointAt(0));
}

function trimSilence(samples, sampleRate) {
    const margin = Math.round(sampleRate * 0.012);
    const first = samples.findIndex(value => Math.abs(value) > 0.002);
    if (first < 0) throw new Error('No speech generated');
    const last = samples.findLastIndex(value => Math.abs(value) > 0.002);
    return samples.subarray(Math.max(0, first - margin), last + margin + 1);
}

// A short change in vocal register follows the model's expression. Resample
// before playback so the mouth and subtitle still use the actual audio length.
function inflect(samples, pitch, endingPitch) {
    const result = new Float32Array(Math.ceil(samples.length / (pitch - 0.05)));
    let position = 0;
    let count = 0;
    while (position < samples.length - 1) {
        const i = Math.floor(position);
        const fraction = position - i;
        result[count++] = samples[i] + (samples[i + 1] - samples[i]) * fraction;
        const progress = position / samples.length;
        const ending = Math.max(0, (progress - 0.7) / 0.3);
        position += pitch + endingPitch * ending;
    }
    return result.subarray(0, count);
}

export function createVoice(path) {
    const voice = new sherpa.OfflineTts({
        model: {
            kokoro: {
                model: path('model.onnx'),
                voices: path('voices.bin'),
                tokens: path('tokens.txt'),
            },
            numThreads: 3,
        },
        maxNumSentences: 1,
    });

    return async (text, face) => {
        const energy = (face.smile + face.joy + face.wide) / 3;
        const concern = (face.sad + face.worry + face.frown) / 3;
        const speed = 0.96 + energy * 0.1 - concern * 0.12;
        const pitch = 1 + energy * 0.04 - concern * 0.035;
        // Split at spoken boundaries, keeping contractions, initials, decimals
        // and formatted numbers together for the English phonemizer.
        const parts = text.split(/(?<!\b(?:Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|[A-Z])\.)(?<=[,;:.!?])\s+|\s+[—–-]\s+/);
        const chunks = [];
        for (const [index, part] of parts.entries()) {
            const clause = part.trim();
            if (!clause) continue;
            const phonemes = await pronunciation(clause);
            const { samples, sampleRate } = await voice.generateAsync({
                text: '',
                generationConfig: {
                    phonemeCodepoints: [phonemes],
                    sid: 1,
                    speed,
                },
            });
            const yesNo = /^(?:am|is|are|was|were|do|does|did|can|could|will|would|should|have|has|had|may|might)\b/i.test(clause);
            const endingPitch = clause.endsWith('?') && yesNo ? 0.055 : clause.endsWith(',') ? 0.015 : -0.018;
            const speech = inflect(trimSilence(samples, sampleRate), pitch, endingPitch);
            const pcm = Buffer.alloc(speech.length * 2);
            for (let i = 0; i < speech.length; i++) {
                pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, speech[i])) * 32767), i * 2);
            }
            chunks.push(pcm);
            const pause = index === parts.length - 1 ? 0.24 : clause.endsWith(',') ? 0.27 : 0.36;
            chunks.push(Buffer.alloc(Math.round(sampleRate * pause) * 2));
        }
        return { pcm: Buffer.concat(chunks).toString('base64'), sampleRate: voice.sampleRate };
    };
}
