# Yuna on each developer’s PC

The [Render preview](https://yuna-rat-preview.onrender.com/) can use a local Node server for speech recognition, chat and speech synthesis. Each developer runs the server on the same computer as their browser. Only the preview origin can use the browser connection, and the server listens on `127.0.0.1:8765`.

## First setup

Use Git and Node.js 24. On Windows, these PowerShell commands keep the project, model files, npm cache and temporary files on G. Use your existing checkout if you already have one.

```powershell
git clone --branch Rat https://github.com/Francis4402/aigirlfriend.git G:\AIGF
Set-Location G:\AIGF
New-Item -ItemType Directory -Force -Path G:\AIGF-tools\temp
$env:TEMP = 'G:\AIGF-tools\temp'
$env:TMP = $env:TEMP
$env:npm_config_cache = 'G:\AIGF-tools\npm'
npm ci --omit=dev
npm run models
```

The model command verifies or downloads the default Qwen, Kokoro and Whisper files into `storage/app/ai`. Skip that command if the folder already contains your complete model set. For a custom GGUF, set `AI_CHAT_GGUF` to its path or put the single GGUF in that folder alongside the voice files. The preview connection requires a local model.

## Each session

1. In the project folder, run `npm run companion` and leave the terminal open. If `npm start` already has Yuna running on port 8765, use that server.
2. Open the [preview](https://yuna-rat-preview.onrender.com/). If the browser already loaded a GGUF, select **Change model** in the top bar. Choose **Use this PC** and allow local network access when prompted.
3. **On this PC** confirms the connection. The browser remembers your choice. For voice, select **Voice** and **Start talking**, then allow microphone access.

If the connection fails, check the terminal for “Yuna is ready on port 8765” and the preview’s site permissions. **Choose GGUF** and **Model folder** run the models in the browser instead. Stop the local server with Ctrl+C.
