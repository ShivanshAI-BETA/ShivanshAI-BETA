# ShivanshAI Browser Chat

A Chrome side panel that runs Qwen3-VL 2B Instruct on the user’s device and can read or operate the active webpage.

## First run

Open the side panel and choose Download model. Chrome downloads approximately 1.4–1.6 GB from the pinned [Qwen3-VL ONNX model](https://huggingface.co/onnx-community/Qwen3-VL-2B-Instruct-ONNX). It saves those files in Chrome’s model cache and warms up the model. The extension asks Chrome to keep its storage when available. Later panel launches load the downloaded files and warm up automatically.

The extension bundles the JavaScript inference runtime and WebAssembly fallback, so Ollama is not needed. It uses WebGPU when available and offers a CPU fallback. The cache lets the model run without internet after the initial download, unless Chrome evicts site data. A CPU fallback may need additional quantized model files.

## Chat and browser access

Ordinary messages are answered by Qwen on the device. With Browser auto on, questions about the current page are read by the same local model. Explicit browser requests are handled one step at a time, with a fresh page read after each step and a 12-step limit. The assistant returns a normal chat reply rather than an action log.

The extension stops before sensitive inputs, form submissions, or actions with labels such as Send, Delete, Buy, and Sign in. The local model can also use a screenshot for visual questions. Turn Browser auto off to keep the current tab out of the request.

Message text is checked by the existing server safety service when online. If the service is unreachable, the local model stays available, following the existing fail-open classifier behavior. Page content and screenshots are never included in the screening request. Image generation is an explicit online option. When signed in, chat history continues syncing with the ShivanshAI website account. Model inference and page observation stay local.

## Build

    npm install
    npm run typecheck
    npm test
    npm run build

Load dist/ as an unpacked extension from chrome://extensions.
