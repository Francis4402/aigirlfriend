import sherpa from 'sherpa-onnx-node';
import { makeSpeaker } from './pronunciation.mjs';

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

    const speak = makeSpeaker(async (phonemes, speed) => {
        const result = await voice.generateAsync({
            text: '',
            generationConfig: { phonemeCodepoints: [phonemes], sid: 1, speed },
        });
        return result.samples;
    }, voice.sampleRate);

    return async (text, face) => {
        const { samples, sampleRate } = await speak(text, face);
        return { pcm: Buffer.from(samples).toString('base64'), sampleRate };
    };
}
