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

1. Double-click **Launch Yuna.cmd** in the project folder. It starts the local server and opens the preview in your default browser when the models are ready. If a server is already running, the launcher uses it and closes its own window.
2. Keep the server window open. Allow local network access if prompted. **On this PC** confirms the connection.
3. For voice, select **Voice** and **Start talking**, then allow microphone access.

To launch manually, run `npm run companion` and open the [preview](https://yuna-rat-preview.onrender.com/?pc=1). If the connection fails, check the terminal for “Yuna is ready on port 8765” and the preview’s site permissions. **Choose GGUF** and **Model folder** run the models in the browser instead. Stop the local server with Ctrl+C or close its window.
