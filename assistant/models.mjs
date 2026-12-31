import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const directory = fileURLToPath(new URL('../storage/app/ai/', import.meta.url));
mkdirSync(directory, { recursive: true });
const chat = 'unsloth/Qwen3-4B-Instruct-2507-GGUF';
const voice = 'abastian/kokoro-en-v0_19';
const speech = 'csukuangfj/sherpa-onnx-whisper-tiny.en';
const files = [
    [chat, 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf', 'chat.gguf', '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597'],
    [voice, 'model.onnx', 'model.onnx', '10ff414106a038ce7e9e0126c6461e4dc8a86efaa89dc91d2009d69fe635e339'],
    [voice, 'tokens.txt', 'tokens.txt', '4f31c71282d14af4e926cd12462078fe9d20d00c589e63fe2750a8f56d6d7f7b'],
    [voice, 'voices.bin', 'voices.bin', 'a372c67b056ef0b695c375d39b99630d23fb07ad4c8d87aa32a19a62fca523ad'],
    [speech, 'tiny.en-encoder.int8.onnx', 'tiny.en-encoder.int8.onnx', '0ce578b827c94a961aacb8fa14b02f096504b337e5c94be37c36238cbe3e8bc6'],
    [speech, 'tiny.en-decoder.int8.onnx', 'tiny.en-decoder.int8.onnx', '06c0e6ff6348d427e51839219d1c886c18cfdf411e629e33f5e1679bff9c1527'],
    [speech, 'tiny.en-tokens.txt', 'tiny.en-tokens.txt', '306cd27f03c1a714eca7108e03d66b7dc042abe8c258b44c199a7ed9838dd930'],
];

async function matches(path, expected) {
    if (!existsSync(path)) return false;
    const hash = createHash('sha256');
    for await (const data of createReadStream(path)) hash.update(data);
    return hash.digest('hex') === expected;
}

for (const [repo, source, name, hash] of files) {
    const path = join(directory, name);
    if (await matches(path, hash)) continue;
    const partial = path + '.download';
    if (!await matches(partial, hash)) {
        console.log('Downloading ' + name);
        const url = 'https://huggingface.co/' + repo + '/resolve/main/' + source;
        const result = spawnSync('curl', ['-fL', '--retry', '3', '-C', '-', '-o', partial, url], { stdio: 'inherit' });
        if (result.status !== 0 || !await matches(partial, hash)) {
            throw new Error('Could not verify ' + name);
        }
    }
    renameSync(partial, path);
}
console.log('All models verified.');
