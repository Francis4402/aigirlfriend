import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { localAddress, previewOrigin } from './preview.mjs';

async function status() {
    let response;
    try {
        response = await fetch(localAddress + '/ready', {
            headers: { Origin: previewOrigin },
            redirect: 'error',
            signal: AbortSignal.timeout(3000),
        });
    } catch (error) {
        if (error.cause?.code === 'ECONNREFUSED') return 'offline';
        throw new Error('Could not check the local server on port 8765.');
    }
    if (response.status === 403) throw new Error('The preview requires a local GGUF model. Check the AI settings in .env.');
    const info = await response.json().catch(() => null);
    if (info?.service !== 'yuna' || info.version !== 1) {
        throw new Error('Port 8765 is in use. Stop the other server or update Yuna to the latest Rat branch.');
    }
    return response.status === 200 ? 'ready' : 'loading';
}

async function launch() {
    let state = await status();
    if (state === 'offline') {
        if (!existsSync('node_modules/sherpa-onnx-node')) {
            throw new Error('Run npm ci --omit=dev to install the local AI dependencies.');
        }
        console.log('Starting Yuna. Keep this window open while you chat.');
        try {
            await import('./server.mjs');
        } catch (error) {
            // A second launcher may have reserved the port after our first check.
            if (error.code !== 'EADDRINUSE') throw error;
        }
        state = await status();
    }
    if (state === 'loading') {
        console.log('Waiting for Yuna to finish loading the models...');
        const deadline = Date.now() + 120000;
        while (state === 'loading' && Date.now() < deadline) {
            await wait(500);
            state = await status();
        }
    }
    if (state !== 'ready') throw new Error('The local server did not become ready. Check the server window.');
    console.log('Opening Yuna in your default browser...');
    execFileSync(join(process.env.SystemRoot, 'System32', 'rundll32.exe'), [
        'url.dll,FileProtocolHandler', previewOrigin + '/?pc=1',
    ]);
}

try {
    await launch();
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
