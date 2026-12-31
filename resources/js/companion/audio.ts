import type { Face } from './avatar';

export type Phrase = {
    text: string;
    face: Face;
    pcm?: string;
    sampleRate?: number;
};

export class Playback {
    readonly context = new AudioContext();
    readonly analyser = this.context.createAnalyser();
    readonly volume = this.context.createGain();
    private sources = new Set<AudioBufferSourceNode>();
    private active: AudioBufferSourceNode | null = null;
    private end = 0;

    constructor() {
        this.analyser.fftSize = 1024;
        this.analyser.connect(this.volume);
        this.volume.connect(this.context.destination);
    }

    async play(phrase: Phrase, start: () => void, end: () => void) {
        if (!phrase.pcm || !phrase.sampleRate) {
            start();
            return;
        }
        const bytes = atob(phrase.pcm);
        const buffer = this.context.createBuffer(1, bytes.length / 2, phrase.sampleRate);
        const samples = buffer.getChannelData(0);
        for (let i = 0; i < samples.length; i++) {
            const word = bytes.charCodeAt(i * 2) | (bytes.charCodeAt(i * 2 + 1) << 8);
            samples[i] = (word << 16 >> 16) / 32768;
        }
        const source = this.context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.analyser);
        this.sources.add(source);
        const when = Math.max(this.context.currentTime, this.end);
        this.end = when + buffer.duration;
        return new Promise<void>((resolve) => {
            const timer = window.setTimeout(() => {
                this.active = source;
                start();
            }, (when - this.context.currentTime) * 1000);
            source.onended = () => {
                clearTimeout(timer);
                source.disconnect();
                this.sources.delete(source);
                if (this.active === source) {
                    this.active = null;
                    end();
                }
                resolve();
            };
            source.start(when);
        });
    }

    stop() {
        for (const source of this.sources) source.stop();
        this.end = 0;
    }

    close() {
        this.stop();
        void this.context.close();
    }
}

async function encode(audio: Blob, context: AudioContext) {
    const decoded = await context.decodeAudioData(await audio.arrayBuffer());
    const frames = Math.min(480000, Math.ceil(decoded.duration * 16000));
    const output = new OfflineAudioContext(1, frames, 16000);
    const source = output.createBufferSource();
    source.buffer = decoded;
    source.connect(output.destination);
    source.start();
    const mono = (await output.startRendering()).getChannelData(0);
    const samples = new Int16Array(mono.length);
    for (let i = 0; i < mono.length; i++) {
        samples[i] = Math.round(Math.max(-1, Math.min(1, mono[i]!)) * 32767);
    }
    const bytes = new Uint8Array(samples.buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
}

export function listen(context: AudioContext, stream: MediaStream, onAudio: (audio: string) => void, onError: () => void) {
    const recorder = new MediaRecorder(stream);
    const input = context.createMediaStreamSource(stream);
    const meter = context.createAnalyser();
    input.connect(meter);
    const samples = new Float32Array(meter.fftSize);
    const chunks: Blob[] = [];
    let cancelled = false;
    let started = 0;
    let lastSpeech = 0;
    let noise = 0.003;
    const interval = window.setInterval(() => {
        meter.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        const rms = Math.sqrt(energy / samples.length);
        const now = performance.now();
        if (rms > Math.max(0.009, noise * 2.8)) {
            started ||= now;
            lastSpeech = now;
        } else if (!started) {
            noise = noise * 0.95 + rms * 0.05;
        }
        if (started && (now - lastSpeech > 950 || now - started >= 29000)) finish();
    }, 50);
    const finish = () => {
        clearInterval(interval);
        input.disconnect();
        if (recorder.state !== 'inactive') recorder.stop();
    };
    recorder.ondataavailable = ({ data }) => chunks.push(data);
    recorder.onstop = async () => {
        if (cancelled) return;
        try {
            const data = await encode(new Blob(chunks, { type: recorder.mimeType }), context);
            if (!cancelled) onAudio(data);
        } catch {
            if (!cancelled) onError();
        }
    };
    recorder.onerror = onError;
    recorder.start(500);
    return {
        finish,
        cancel() {
            cancelled = true;
            finish();
        },
    };
}
