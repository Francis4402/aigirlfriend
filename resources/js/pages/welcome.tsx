import { Head } from '@inertiajs/react';
import {
    ArrowUp, Check, Maximize2, MessageCircle, Mic, Minimize2, RotateCcw,
    Square, Volume2, VolumeX, FolderOpen, Cpu, Monitor,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { checkPc, useConversation } from '../companion/conversation';
import { modelFiles, pcPreference, pickModel, rememberModel, savedModel, type ModelHandle } from '../companion/model-picker';
import type { loadBrowserModel, VoiceStatus } from '../companion/browser-model';

export default function Welcome({ browserMode = false }: { browserMode?: boolean }) {
    const [model, setModel] = useState<Awaited<ReturnType<typeof loadBrowserModel>> | null>(null);
    const [onPc, setOnPc] = useState(false);
    const [progress, setProgress] = useState('');
    const [reconnect, setReconnect] = useState<ModelHandle | null>(null);
    const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>({ state: 'ready', message: '' });
    const [modelError, setModelError] = useState('');
    const chat = useConversation(model?.reply, onPc);
    const picker = useRef<HTMLInputElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [draft, setDraft] = useState('');
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);
    const [fullscreen, setFullscreen] = useState(false);
    const busy = chat.state === 'speaking' || chat.state === 'thinking';
    const listening = chat.state === 'listening';
    const status = { idle: onPc ? 'On this PC' : 'Online', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking…' };
    const needsModel = browserMode && !model && !onPc;

    useEffect(() => () => model?.dispose(), [model]);

    const connectPc = useCallback(async (signal = AbortSignal.timeout(30000)) => {
        setModelError('');
        setProgress('Connecting to this PC…');
        try {
            await checkPc(signal);
            if (signal.aborted) return;
            setOnPc(true);
            setVoiceStatus({ state: 'ready', message: '' });
            pcPreference(true);
        } catch {
            setModelError('Start npm run companion on this PC and allow local network access, then try again.');
        } finally {
            setProgress('');
        }
    }, []);

    const choose = useCallback(async (selection: File[] | ModelHandle) => {
        setModelError('');
        setProgress('Starting local AI…');
        try {
            const files = Array.isArray(selection) ? selection : await modelFiles(selection);
            const { loadBrowserModel } = await import('../companion/browser-model');
            setModel(await loadBrowserModel(files, setProgress, setVoiceStatus));
            setReconnect(null);
            pcPreference(false);
            void rememberModel(Array.isArray(selection) ? null : selection).catch(() => {});
        } catch (error) {
            setModelError(error instanceof DOMException && error.name === 'NotFoundError'
                ? 'The saved model moved. Choose its new location.'
                : error instanceof Error ? error.message : 'Could not load the model.');
        } finally {
            setProgress('');
        }
    }, []);

    useEffect(() => {
        if (!browserMode) return;
        const controller = new AbortController();
        if (new URLSearchParams(location.search).get('pc') === '1' || pcPreference()) {
            void connectPc(AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
            return () => controller.abort();
        }
        setProgress('Checking for a saved model…');
        void savedModel().then(async handle => {
            const allowed = handle && await handle.queryPermission() === 'granted';
            if (controller.signal.aborted) return;
            if (handle && allowed) void choose(handle);
            else {
                setReconnect(handle ?? null);
                setProgress('');
            }
        }).catch(() => {
            if (!controller.signal.aborted) setProgress('');
        });
        return () => controller.abort();
    }, [browserMode, choose, connectPc]);

    async function openModel(folder: boolean) {
        try {
            const handle = await pickModel(folder);
            if (handle) return choose(handle);
            const input = picker.current!;
            input.toggleAttribute('webkitdirectory', folder);
            input.accept = folder ? '' : '.gguf';
            input.click();
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') return;
            setModelError('Could not open the picker. Please try again.');
        }
    }

    async function reconnectModel(handle: ModelHandle) {
        setProgress('Requesting access…');
        try {
            if (await handle.requestPermission() === 'granted') return choose(handle);
        } catch {
            // The saved file may have moved or access may have been revoked.
        }
        setProgress('');
        setModelError('Allow access to the saved model or choose a new one.');
    }

    useEffect(() => {
        let disposed = false;
        let cleanup: (() => void) | undefined;
        void import('../companion/avatar').then(async ({ mountAvatar }) => {
            if (disposed) return;
            cleanup = await mountAvatar(canvas.current!, chat.motion);
            if (disposed) cleanup?.();
            else setLoaded(true);
        }).catch(() => setFailed(true));
        const change = () => setFullscreen(Boolean(document.fullscreenElement));
        document.addEventListener('fullscreenchange', change);
        return () => {
            disposed = true;
            cleanup?.();
            document.removeEventListener('fullscreenchange', change);
        };
    }, [chat.motion]);

    return (
        <main className="room">
            <Head title="Yuna" />
            <canvas ref={canvas} className="avatar" aria-label="Yuna, a 3D anime character" />
            <header>
                <div className="identity">
                    <div className="flower" aria-hidden="true">
                        <i /><i /><i /><i /><i />
                    </div>
                    <div>
                        <h1>Yuna</h1>
                        <span className="presence" role="status">
                            <i />{failed ? 'Voice only' : !loaded ? 'Loading…' : needsModel ? 'Choose a model' : status[chat.state]}
                        </span>
                    </div>
                </div>
                <nav aria-label="Conversation controls">
                    {(model || onPc) && <button className="glass icon" title="Change model" aria-label="Change model" onClick={() => {
                        chat.clear();
                        chat.mode(false);
                        if (model) void rememberModel(null).catch(() => {});
                        pcPreference(false);
                        setOnPc(false);
                        setModel(null);
                    }}><Cpu /></button>}
                    <button className="glass icon" aria-label={chat.muted ? 'Unmute Yuna' : 'Mute Yuna'}
                        title={chat.muted ? 'Unmute Yuna' : 'Mute Yuna'} onClick={chat.toggleMute}>
                        {chat.muted ? <VolumeX /> : <Volume2 />}
                    </button>
                    <button className="glass icon" aria-label="New conversation" title="New conversation" onClick={chat.clear}>
                        <RotateCcw />
                    </button>
                    {document.fullscreenEnabled && (
                        <button className="glass icon full" aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                            title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                            onClick={() => fullscreen ? document.exitFullscreen() : document.documentElement.requestFullscreen()}>
                            {fullscreen ? <Minimize2 /> : <Maximize2 />}
                        </button>
                    )}
                </nav>
            </header>
            <section className="controls" aria-label="Talk to Yuna">
                {needsModel ? (
                    <div className="model-picker">
                        <input ref={picker} type="file" hidden multiple onChange={event => {
                            const files = Array.from(event.target.files ?? []);
                            event.target.value = '';
                            if (files.length) void choose(files);
                        }} />
                        {reconnect && !progress && (
                            <button className="glass reconnect" onClick={() => void reconnectModel(reconnect)}>
                                Reopen {reconnect.name}
                            </button>
                        )}
                        <div className="model-actions">
                            <button disabled={!!progress} className="voice-action" onClick={() => void connectPc()}>
                                <Monitor />Use this PC
                            </button>
                            <button disabled={!!progress} className="glass" onClick={() => void openModel(false)}>
                                <Cpu />Choose GGUF
                            </button>
                            <button disabled={!!progress} className="glass" onClick={() => void openModel(true)}>
                                <FolderOpen />Model folder
                            </button>
                        </div>
                        <p role="status">{progress || 'Run npm run companion for faster replies, or select a model to use your browser.'}</p>
                        {modelError && <p role="alert">{modelError}</p>}
                    </div>
                ) : (<>
                {chat.error && <div className="error" role="alert">{chat.error}</div>}
                {chat.subtitle && <p className="subtitle" aria-live="polite">{chat.subtitle}</p>}
                {model && voiceStatus.state !== 'ready' && (
                    <div className="voice-status" role="status">
                        {voiceStatus.message}
                        {voiceStatus.state === 'error' && (
                            <button onClick={() => void model.prepareVoice()}>Retry voice</button>
                        )}
                    </div>
                )}
                <div className="modes glass" aria-label="Chat mode" role="group">
                    <button aria-pressed={!chat.voice} onClick={() => chat.mode(false)}>
                        <MessageCircle />Text
                    </button>
                    <button aria-pressed={chat.voice} disabled={voiceStatus.state !== 'ready'} onClick={() => {
                        chat.mode(true);
                        void model?.prepareRecognition().catch(() => {});
                    }}>
                        <Mic />Voice
                    </button>
                </div>
                {chat.voice ? (
                    <div className="voice-bar glass">
                        <button className="voice-action" onClick={() => listening ? chat.finish() : chat.startListening()}>
                            {listening ? <Check /> : <Mic />}
                            {listening ? 'Send now' : busy ? 'Interrupt and speak' : 'Start talking'}
                        </button>
                        {(listening || busy) && <button className="stop icon" aria-label="End voice chat" onClick={chat.stop}><Square /></button>}
                    </div>
                ) : (
                    <form className="composer glass" onSubmit={event => {
                        event.preventDefault();
                        if (!draft.trim()) return;
                        void chat.send({ text: draft.trim() });
                        setDraft('');
                    }}>
                        <input aria-label="Message Yuna" autoComplete="off" placeholder="Message Yuna…"
                            maxLength={600} value={draft} onChange={event => setDraft(event.target.value)} />
                        {busy && !draft.trim() ? (
                            <button type="button" className="action icon" aria-label="Stop reply" onClick={chat.stop}><Square /></button>
                        ) : (
                            <button type="submit" className="action icon" aria-label="Send message" disabled={!draft.trim()}><ArrowUp /></button>
                        )}
                    </form>
                )}
                </>)}
            </section>
        </main>
    );
}
