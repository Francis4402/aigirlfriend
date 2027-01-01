import { existsSync, readdirSync } from 'node:fs';
import { persona } from './persona.mjs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const env = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(env)) process.loadEnvFile(env);

const { AI_CHAT_BASE_URL, AI_CHAT_API_KEY, AI_CHAT_MODEL, AI_CHAT_ADAPTER } = process.env;
function localModelPath() {
    if (process.env.AI_CHAT_GGUF) return resolve(process.env.AI_CHAT_GGUF);
    const directory = fileURLToPath(new URL('../storage/app/ai/', import.meta.url));
    const defaultModel = resolve(directory, 'chat.gguf');
    if (existsSync(defaultModel)) return defaultModel;
    const models = readdirSync(directory, { withFileTypes: true })
        .filter(file => file.isFile() && file.name.toLowerCase().endsWith('.gguf'));
    if (models.length === 1) return resolve(directory, models[0].name);
    throw new Error('Set AI_CHAT_GGUF to the model path or place one GGUF in storage/app/ai.');
}

async function localChat() {
    const modelPath = localModelPath();
    const { getLlama, LlamaChatSession } = await import('node-llama-cpp');
    const llama = await getLlama({ gpu: false });
    const model = await llama.loadModel({ modelPath });
    const context = await model.createContext({ contextSize: 4096, threads: 6 });
    const sequence = context.getSequence();
    const grammar = await llama.createGrammar({
        grammar: String.raw`root ::= phrase ("\n" phrase)?
phrase ::= "[" [0-9] ("," [0-9]){7} "] " [a-zA-Z0-9' ,:;\-] ([a-zA-Z0-9' ,:;\-] | [0-9] "." [0-9]){1,199} [.!?]`,
    });
    return async ({ messages, signal, onText }) => {
        const session = new LlamaChatSession({ contextSequence: sequence, systemPrompt: persona });
        const history = session.getChatHistory();
        for (const turn of messages.slice(1, -1)) {
            history.push(turn.role === 'user'
                ? { type: 'user', text: turn.content }
                : { type: 'model', response: [turn.content] });
        }
        session.setChatHistory(history);
        try {
            await session.prompt(messages.at(-1).content, {
                grammar, signal, maxTokens: 128, temperature: 0.78, topP: 0.9, onTextChunk: onText,
            });
        } finally {
            session.dispose();
        }
    };
}

async function compatibleChat({ messages, signal, onText }) {
    const url = AI_CHAT_BASE_URL.replace(/\/+$/, '') + '/chat/completions';
    const headers = { 'Content-Type': 'application/json' };
    if (AI_CHAT_API_KEY) headers.Authorization = 'Bearer ' + AI_CHAT_API_KEY;
    const response = await fetch(url, {
        method: 'POST', headers, signal, redirect: 'error',
        body: JSON.stringify({ model: AI_CHAT_MODEL, messages }),
    });
    if (!response.ok) throw new Error('Chat provider returned HTTP ' + response.status);
    const result = await response.json();
    const text = result.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new Error('Missing chat response');
    onText(text);
}

export async function createChat() {
    let generate;
    if (AI_CHAT_ADAPTER) {
        const adapter = await import(pathToFileURL(resolve(AI_CHAT_ADAPTER)).href);
        generate = adapter.default;
    } else if (AI_CHAT_BASE_URL) {
        if (!AI_CHAT_MODEL) throw new Error('Set AI_CHAT_MODEL for the remote provider.');
        generate = compatibleChat;
    } else {
        generate = await localChat();
    }
    if (typeof generate !== 'function') throw new Error('The chat adapter must export a default function.');
    return (history, text, signal, onText) => generate({
        messages: [
            { role: 'system', content: persona },
            ...history.map(turn => ({ role: turn.role, content: turn.text })),
            { role: 'user', content: text },
        ],
        model: AI_CHAT_MODEL, signal, onText,
    });
}
