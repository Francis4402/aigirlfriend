import type { Face } from './avatar';

export type Phrase = {
    text: string;
    face: Face;
    continuation?: boolean;
    pcm?: string | Int16Array;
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
        const bytes = typeof phrase.pcm === 'string' ? atob(phrase.pcm) : '';
        const pcm = phrase.pcm instanceof Int16Array ? phrase.pcm : null;
        // Keep silent subtitles in the playback queue so they can be interrupted.
        const rate = phrase.sampleRate ?? 8000;
        const seconds = Math.max(2, phrase.text.split(/\s+/).length / 3);
        const length = pcm?.length || bytes.length / 2 || Math.ceil(seconds * rate);
        const buffer = this.context.createBuffer(1, length, rate);
        const samples = buffer.getChannelData(0);
        if (pcm) {
            for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i]! / 32768;
        }
        for (let i = 0; i < bytes.length / 2; i++) {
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
