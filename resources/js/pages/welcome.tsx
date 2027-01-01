import { Head } from '@inertiajs/react';
import {
    ArrowUp, Check, Maximize2, MessageCircle, Mic, Minimize2, RotateCcw,
    Square, Volume2, VolumeX, FolderOpen, Cpu,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useConversation } from '../companion/conversation';
import type { loadBrowserModel } from '../companion/browser-model';

export default function Welcome({ browserMode = false }: { browserMode?: boolean }) {
    const [model, setModel] = useState<Awaited<ReturnType<typeof loadBrowserModel>> | null>(null);
    const [progress, setProgress] = useState('');
    const [modelError, setModelError] = useState('');
    const chat = useConversation(model?.reply);
    const picker = useRef<HTMLInputElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [draft, setDraft] = useState('');
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);
    const [fullscreen, setFullscreen] = useState(false);
    const busy = chat.state === 'speaking' || chat.state === 'thinking';
    const listening = chat.state === 'listening';
    const status = { idle: 'Online', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking…' };
    const needsModel = browserMode && !model;

    useEffect(() => () => model?.dispose(), [model]);

    async function choose(files: File[]) {
        if (!files.length || progress) return;
        setModelError('');
        setProgress('Starting local AI…');
        try {
            const { loadBrowserModel } = await import('../companion/browser-model');
            setModel(await loadBrowserModel(files, setProgress));
        } catch (error) {
            setModelError(error instanceof Error ? error.message : 'Could not load the model.');
        } finally {
            setProgress('');
        }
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
                    {model && <button className="glass icon" title="Change model" aria-label="Change model" onClick={() => {
                        chat.clear();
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
                            void choose(files);
                        }} />
                        <div className="model-actions">
                            <button disabled={!!progress} className="voice-action" onClick={() => {
                                picker.current!.removeAttribute('webkitdirectory');
                                picker.current!.accept = '.gguf';
                                picker.current!.click();
                            }}><Cpu />Choose GGUF</button>
                            <button disabled={!!progress} className="glass" onClick={() => {
                                picker.current!.setAttribute('webkitdirectory', '');
                                picker.current!.accept = '';
                                picker.current!.click();
                            }}><FolderOpen />Model folder</button>
                        </div>
                        <p role="status">{progress || 'Runs on this device. Choose a folder with the voice files to skip downloads.'}</p>
                        {modelError && <p role="alert">{modelError}</p>}
                    </div>
                ) : (<>
                {chat.error && <div className="error" role="alert">{chat.error}</div>}
                {chat.subtitle && <p className="subtitle" aria-live="polite">{chat.subtitle}</p>}
                <div className="modes glass" aria-label="Chat mode" role="group">
                    <button aria-pressed={!chat.voice} onClick={() => chat.mode(false)}>
                        <MessageCircle />Text
                    </button>
                    <button aria-pressed={chat.voice} onClick={() => chat.mode(true)}>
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
