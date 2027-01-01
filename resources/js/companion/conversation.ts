import { useEffect, useRef, useState } from 'react';
import { Playback, type Phrase } from './audio';
import { listen } from './microphone';
import type { Motion } from './avatar';

export type Turn = { role: 'user' | 'assistant'; text: string };
export type ReplyEvent = { type: 'user'; text: string } | ({ type: 'phrase' } & Phrase) | { type: 'done' | 'error' };

const pcServer = 'http://127.0.0.1:8765';

export async function checkPc(signal: AbortSignal) {
    const response = await fetch(pcServer + '/ready', {
        credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
    });
    if (!response.ok) throw new Error('Local AI unavailable');
    const info = await response.json();
    if (info.service !== 'yuna' || info.version !== 1) throw new Error('Unsupported local AI');
}

async function* streamReply(input: { text: string } | { audio: string }, history: Turn[], signal: AbortSignal, onPc = false) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (!onPc) {
        headers['X-XSRF-TOKEN'] = decodeURIComponent(document.cookie.match(/XSRF-TOKEN=([^;]+)/)?.[1] ?? '');
    }
    const response = await fetch(onPc ? pcServer + '/turn' : '/conversation', {
        method: 'POST',
        headers,
        credentials: onPc ? 'omit' : 'same-origin',
        redirect: 'error',
        body: JSON.stringify({ ...input, history, sound: true }),
        signal,
    });
    if (!response.ok || !response.body) throw new Error('Could not connect');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            pending += value;
            const lines = pending.split('\n');
            pending = lines.pop()!;
            for (const line of lines) {
                if (line) yield JSON.parse(line) as ReplyEvent;
            }
        }
    } finally {
        reader.releaseLock();
    }
}

export function useConversation(reply: typeof streamReply = streamReply, onPc = false) {
    const [state, setState] = useState<Motion['state']>('idle');
    const [voice, setVoice] = useState(false);
    const [muted, setMuted] = useState(false);
    const [subtitle, setSubtitle] = useState('');
    const [error, setError] = useState('');
    const motion = useRef<Motion>({
        state: 'idle',
        face: null,
        audio: null,
    }).current;
    const player = useRef<Playback | null>(null);
    const request = useRef<AbortController | null>(null);
    const microphone = useRef<MediaStream | null>(null);
    const recording = useRef<Awaited<ReturnType<typeof listen>> | null>(null);
    const history = useRef<Turn[]>([]);
    const generation = useRef(0);

    function phase(value: Motion['state']) {
        motion.state = value;
        setState(value);
    }

    function stopReply() {
        request.current?.abort();
        request.current = null;
        player.current?.stop();
        setSubtitle('');
        motion.audio = null;
    }

    function release() {
        generation.current++;
        stopReply();
        recording.current?.cancel();
        recording.current = null;
        microphone.current?.getTracks().forEach(track => track.stop());
        microphone.current = null;
        phase('idle');
    }

    useEffect(() => {
        function onHide() {
            if (document.hidden && microphone.current) release();
        }
        document.addEventListener('visibilitychange', onHide);
        return () => {
            document.removeEventListener('visibilitychange', onHide);
            release();
            player.current?.close();
            player.current = null;
        };
    }, []);

    function prepare() {
        player.current ??= new Playback();
        player.current.volume.gain.value = muted ? 0 : 1;
        void player.current.context.resume();
        return player.current;
    }

    function append(turn: Turn) {
        history.current = [...history.current, turn].slice(-10);
    }

    async function send(input: { text: string } | { audio: string }) {
        stopReply();
        setError('');
        const output = prepare();
        const controller = new AbortController();
        request.current = controller;
        phase('thinking');
        const playing: Promise<void>[] = [];
        let complete = false;
        let heard = false;
        let received = false;
        try {
            for await (const event of reply(input, history.current, controller.signal, onPc)) {
                if (controller.signal.aborted) return;
                if (event.type === 'user') {
                    heard = true;
                    append({ role: 'user', text: event.text });
                } else if (event.type === 'phrase') {
                    received = true;
                    const start = () => {
                        if (controller.signal.aborted) return;
                        motion.face = event.face;
                        motion.audio = event.pcm ? output.analyser : null;
                        setSubtitle(event.text);
                        phase('speaking');
                    };
                    playing.push(output.play(event, start, () => {
                        if (controller.signal.aborted) return;
                        const last = history.current.at(-1);
                        if (event.continuation && last?.role === 'assistant') {
                            last.text += ' ' + event.text;
                        } else {
                            append({ role: 'assistant', text: event.text });
                        }
                        motion.audio = null;
                        setSubtitle('');
                    }));
                } else if (event.type === 'error') {
                    throw new Error('Conversation failed');
                } else {
                    complete = true;
                }
            }
            if (!complete || (heard && !received)) throw new Error('Incomplete response');
            await Promise.all(playing);
            if (controller.signal.aborted) return;
            if (!heard) setError('No speech detected. Try speaking a little closer.');
            phase(recording.current ? 'listening' : 'idle');
            motion.audio = null;
            request.current = null;
        } catch {
            if (controller.signal.aborted) return;
            release();
            setError(onPc ? 'Check that npm run companion is running, then try again.' : 'Yuna couldn’t reply. Please try again.');
        }
    }

    function interrupt() {
        stopReply();
        setError('');
        phase('listening');
    }

    async function startListening() {
        if (recording.current) {
            interrupt();
            return;
        }
        release();
        setError('');
        const current = generation.current;
        phase('listening');
        try {
            const output = prepare();
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
            });
            if (current !== generation.current) {
                stream.getTracks().forEach(track => track.stop());
                return;
            }
            microphone.current = stream;
            const input = await listen(output, stream, interrupt, audio => void send({ audio }), () => {
                release();
                setError('Couldn’t record audio. Please try again.');
            });
            if (current !== generation.current) {
                input.cancel();
                return;
            }
            recording.current = input;
        } catch {
            if (current !== generation.current) return;
            release();
            setError(window.isSecureContext
                ? 'Allow microphone access in your browser to use voice chat.'
                : 'Voice chat requires HTTPS or localhost.');
        }
    }

    function mode(useVoice: boolean) {
        release();
        setError('');
        setVoice(useVoice);
    }

    function toggleMute() {
        if (player.current) player.current.volume.gain.value = muted ? 1 : 0;
        setMuted(!muted);
    }

    function clear() {
        release();
        motion.face = null;
        history.current = [];
        setError('');
    }

    return {
        state, voice, muted, subtitle, error, motion, mode, send, toggleMute, clear,
        stop: release, startListening, finish: () => recording.current?.finish(),
    };
}
