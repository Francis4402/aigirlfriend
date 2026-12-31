import { useEffect, useRef, useState } from 'react';
import { listen, Playback, type Phrase } from './audio';
import type { Motion } from './avatar';

type Turn = { role: 'user' | 'assistant'; text: string };
type Event = { type: 'user'; text: string } | ({ type: 'phrase' } & Phrase) | { type: 'done' | 'error' };

async function* streamReply(input: { text: string } | { audio: string }, history: Turn[], signal: AbortSignal) {
    const response = await fetch('/conversation', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-XSRF-TOKEN': decodeURIComponent(document.cookie.match(/XSRF-TOKEN=([^;]+)/)?.[1] ?? ''),
        },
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
                if (line) yield JSON.parse(line) as Event;
            }
        }
    } finally {
        reader.releaseLock();
    }
}

export function useConversation() {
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
    const recording = useRef<ReturnType<typeof listen> | null>(null);
    const history = useRef<Turn[]>([]);
    const generation = useRef(0);

    function phase(value: Motion['state']) {
        motion.state = value;
        setState(value);
    }

    function stop() {
        generation.current++;
        request.current?.abort();
        request.current = null;
        recording.current?.cancel();
        recording.current = null;
        player.current?.stop();
        setSubtitle('');
        motion.audio = null;
        phase('idle');
    }

    function release() {
        stop();
        microphone.current?.getTracks().forEach(track => track.stop());
        microphone.current = null;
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
        stop();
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
            for await (const event of streamReply(input, history.current, controller.signal)) {
                if (controller.signal.aborted) return;
                if (event.type === 'user') {
                    heard = true;
                    append({ role: 'user', text: event.text });
                } else if (event.type === 'phrase') {
                    received = true;
                    const start = () => {
                        if (controller.signal.aborted) return;
                        motion.face = event.face;
                        motion.audio = output.analyser;
                        setSubtitle(event.text);
                        phase('speaking');
                        append({ role: 'assistant', text: event.text });
                    };
                    playing.push(output.play(event, start, () => {
                        if (!controller.signal.aborted) setSubtitle('');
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
            phase('idle');
            motion.audio = null;
            request.current = null;
            if (microphone.current) startListening();
        } catch {
            if (controller.signal.aborted) return;
            release();
            setError('Yuna couldn’t reply. Please try again.');
        }
    }

    async function startListening() {
        stop();
        setError('');
        const current = generation.current;
        phase('listening');
        try {
            const output = prepare();
            const stream = microphone.current ?? await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
            if (current !== generation.current) {
                stream.getTracks().forEach(track => track.stop());
                return;
            }
            microphone.current = stream;
            recording.current = listen(output.context, stream, audio => void send({ audio }), () => {
                release();
                setError('Couldn’t record audio. Please try again.');
            });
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
        if (useVoice) void startListening();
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
