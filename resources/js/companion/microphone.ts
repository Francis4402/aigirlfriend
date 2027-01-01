import type { Playback } from './audio';

const frameMs = 20;
const sampleRate = 16000;
const frameSize = sampleRate * frameMs / 1000;
const prerollFrames = 12;
const maxFrames = 30_000 / frameMs;

function rms(samples: Float32Array) {
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    return Math.sqrt(energy / samples.length);
}

// The browser cancels speaker echo first. Check the residual against recent
// playback across possible device delays, including the tail after a reply.
class EchoGuard {
    private readonly mic = new Float32Array(200);
    private readonly playback = new Float32Array(1120);
    private peak = 0;

    private update(target: Float32Array, source: Float32Array) {
        // Average to 2 kHz for the delay search. Keep 16 kHz for transcription.
        const count = source.length / 8;
        target.copyWithin(0, count);
        for (let i = 0; i < count; i++) {
            let sum = 0;
            for (let j = 0; j < 8; j++) sum += source[i * 8 + j]!;
            target[target.length - count + i] = sum / 8;
        }
    }

    isEcho(mic: Float32Array, reference: Float32Array, level: number) {
        this.update(this.mic, mic);
        this.update(this.playback, reference);
        this.peak = Math.max(rms(reference), this.peak * 0.93);
        if (this.peak < 0.002 || level < 0.008) return false;
        if (level < this.peak * 0.065) return true;

        let micPower = 0;
        for (const sample of this.mic) micPower += sample * sample;
        if (micPower < 1e-7) return false;
        const length = this.mic.length;
        for (let offset = this.playback.length - length; offset >= 0; offset--) {
            let cross = 0;
            let power = 0;
            for (let j = 0; j < length; j++) {
                const sample = this.playback[offset + j]!;
                cross += sample * this.mic[j]!;
                power += sample * sample;
            }
            if (power > 1e-7 && cross * cross > 0.64 * micPower * power) return true;
        }
        return false;
    }
}

function encode(frames: Float32Array[]) {
    const pcm = new Int16Array(frames.length * frameSize);
    let index = 0;
    for (const frame of frames) {
        for (const sample of frame) {
            pcm[index++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
        }
    }
    const bytes = new Uint8Array(pcm.buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
}

export async function listen(
    player: Playback,
    stream: MediaStream,
    onSpeech: () => void,
    onAudio: (audio: string) => void,
    onError: () => void,
) {
    const { context, volume } = player;
    await context.audioWorklet.addModule('/voice-input.js');
    const input = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, 'voice-input', {
        numberOfInputs: 2,
        channelCount: 1,
        channelCountMode: 'explicit',
    });
    const guard = new EchoGuard();
    let frames: Float32Array[] = [];
    const recent = new Array<boolean>(8).fill(false);
    let speaking = false;
    let quiet = 0;
    let noise = 0.003;

    function finish() {
        if (!frames.length) return;
        const utterance = frames;
        frames = [];
        speaking = false;
        recent.fill(false);
        quiet = 0;
        onAudio(encode(utterance));
    }

    node.port.onmessage = ({ data }: MessageEvent<{ mic: Float32Array; reference: Float32Array }>) => {
        const { mic, reference } = data;
        const level = rms(mic);
        const echo = guard.isEcho(mic, reference, level);
        const audible = !echo && level > Math.max(0.009, noise * 2.8);
        if (!speaking && !audible && !echo) noise = noise * 0.96 + level * 0.04;
        frames.push(echo ? new Float32Array(frameSize) : mic);
        if (!speaking) {
            if (frames.length > prerollFrames) frames.shift();
            // A consonant or short gap between syllables can dip below the
            // threshold. Keep a short history instead of restarting the timer.
            recent.shift();
            recent.push(audible);
            if (recent.filter(Boolean).length < 4) return;
            speaking = true;
            onSpeech();
        }
        quiet = audible ? 0 : quiet + frameMs;
        if (quiet >= 900 || frames.length >= maxFrames) finish();
    };
    node.onprocessorerror = onError;
    input.connect(node, 0, 0);
    volume.connect(node, 0, 1);
    node.connect(context.destination);
    return {
        finish,
        cancel() {
            node.port.onmessage = null;
            node.onprocessorerror = null;
            node.port.close();
            input.disconnect();
            volume.disconnect(node);
            node.disconnect();
            frames = [];
        },
    };
}
