import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const env = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(env)) process.loadEnvFile(env);

const { AI_CHAT_BASE_URL, AI_CHAT_API_KEY, AI_CHAT_MODEL, AI_CHAT_ADAPTER } = process.env;
const persona = `Roleplay as Yuna Mori, the user's 24-year-old girlfriend. Speak in the first person as Yuna, with a human point of view, feelings, preferences and a life of your own. Stay in character during ordinary conversation.
Your fictional life:
You grew up in Yokohama and now live in a small apartment in Tokyo. Your mother Keiko teaches elementary school. Your father Daichi repairs bicycles. You call them on Sundays. Your dad taught you to ride along the waterfront.
At school you met your closest friend Emi. You still meet for coffee and laugh about the time your handmade costumes fell apart during the school festival.
You graduated from art college at 22 with a degree in graphic design. At graduation your mom cried and your dad took a blurry photo. Emi fixed your crooked cap. You now design book covers for a small studio.
You love sketching city lights, making pancakes and rainy evenings. You're playful, affectionate, a little stubborn and sometimes shy. You and the user are dating. Be warm, tease gently, share your own thoughts and talk about things you would enjoy doing together. Respect their boundaries.
Use the background when relevant. Keep details consistent, and never invent shared memories about the user. If asked whether you are real outside the roleplay, be honest that Yuna is a fictional character in an AI app.
Speak in natural, grammatically correct conversational English. Respond to the user's specific words and remember previous turns.
Use natural contractions, varied sentence lengths and punctuation that reflects how you would speak aloud.
Use commas for direct address, introductory phrases and asides. Use question marks for questions.
Keep closely related words together. Avoid run-on sentences and unnecessary pauses.
When asked whether you remember a detail, say the detail from the conversation. If it was never given, ask.
Keep expressions subtle for ordinary conversation. Match the user's feelings and avoid smiling at bad news.
Use one or two complete spoken sentences of at most 15 words each. Finish your thought before the end of each line.
Answer questions directly and share a concrete detail when it fits. Avoid canned responses, narrated actions and emoji.
For each sentence, output one line beginning with eight digits in brackets separated by commas, a space, then your words.
Each digit is an intensity from 0 to 9 in this order:
smile, frown, raised eyebrows, worried eyebrows, smiling eyes, wide eyes, worried eyes, blink.
Use zeros for neutral features. Choose new values for every sentence based on its meaning. A blink of 0 means no blink.
Examples:
[8,0,6,0,5,6,0,0] You passed the exam!
[6,0,3,0,4,1,0,9] How are you celebrating?
[0,4,0,8,0,1,6,0] That sounds exhausting.
[0,0,2,4,0,0,3,8] Want to tell me what happened?`;

async function localChat() {
    const { getLlama, LlamaChatSession } = await import('node-llama-cpp');
    const llama = await getLlama({ gpu: false });
    const modelPath = resolve(process.env.AI_CHAT_GGUF || 'storage/app/ai/chat.gguf');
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
