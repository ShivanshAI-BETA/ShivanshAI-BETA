import {
  AutoProcessor, env, InterruptableStoppingCriteria, Qwen3VLForConditionalGeneration,
  RawImage, Tensor, TextStreamer, type Message, type ProgressCallback,
} from '@huggingface/transformers';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import type { ModelState, Prompt, Reply, Request } from './protocol';

const MODEL = 'onnx-community/Qwen3-VL-2B-Instruct-ONNX';
const revision = '5dc9194ba42fa62c2f1440d98a71f7cd5280afe2';

// MV3 loads executable code only from the extension. Only model data comes from the Hub.
env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = false;
const wasm = env.backends.onnx.wasm!;
wasm.wasmPaths = { wasm: wasmUrl };
wasm.numThreads = 1;
wasm.proxy = false;

const reply = (message: Reply) => self.postMessage(message);
const state = (state: ModelState) => reply({ type: 'state', state });
const stop = new InterruptableStoppingCriteria();
let processor: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
let model: Awaited<ReturnType<typeof Qwen3VLForConditionalGeneration.from_pretrained>>;

async function load(cpu: boolean) {
  const { gpu } = navigator as Navigator & {
    gpu?: { requestAdapter(options: { powerPreference: string }): Promise<{ features: Set<string> } | null> };
  };
  const adapter = cpu ? null : await gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  const device = adapter ? 'GPU' : 'CPU';
  const dtype = adapter?.features.has('shader-f16') ? 'q4f16' : 'q4';
  const loaded = new Map<string, number>();
  let previous = 0;
  const progress_callback: ProgressCallback = (event) => {
    if (event.status !== 'progress') return;
    loaded.set(event.file, event.loaded);
    const bytes = [...loaded.values()].reduce((a, b) => a + b, 0);
    const progress = Math.min(99, Math.floor(100 * bytes / (dtype === 'q4' ? 1.54e9 : 1.39e9)));
    if (progress > previous) {
      previous = progress;
      state({ phase: 'loading', progress });
    }
  };
  [processor, model] = await Promise.all([
    AutoProcessor.from_pretrained(MODEL, { revision, progress_callback }),
    Qwen3VLForConditionalGeneration.from_pretrained(MODEL, {
      revision, progress_callback, device: adapter ? 'webgpu' : 'wasm', dtype,
    }),
  ]);
  state({ phase: 'warming', device });
  // Exercise both prompt processing and cached token decoding before accepting messages.
  await generate({ messages: [{ role: 'user', content: 'Count to three.' }], maxTokens: 2 }, true);
  state({ phase: 'ready', device });
}

async function generate({ messages, screenshot, maxTokens = 768 }: Prompt, warmup = false) {
  stop.reset();
  const turns: Message[] = messages.map(({ role, content }) => ({
    role, content: content.replaceAll('<|', '< |'),
  }));
  let image: RawImage | undefined;
  if (screenshot) {
    const last = turns[turns.length - 1];
    last.content = [{ type: 'image' }, { type: 'text', text: String(last.content) }];
    const original = await RawImage.read(screenshot);
    const scale = Math.min(1, 768 / Math.max(original.width, original.height));
    image = await original.resize(Math.round(original.width * scale), Math.round(original.height * scale));
  }
  const text = processor.apply_chat_template(turns, { add_generation_prompt: true, tokenize: false });
  const inputs = await processor(text, image);
  const streamer = warmup ? undefined : new TextStreamer(processor.tokenizer!, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (text) => { if (text) reply({ type: 'delta', text }); },
  });
  const output = await model.generate({
    ...inputs, streamer, stopping_criteria: [stop], do_sample: false,
    max_new_tokens: maxTokens, repetition_penalty: 1.06,
  });
  if (output instanceof Tensor) output.dispose();
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data.type === 'stop') stop.interrupt();
    if (data.type === 'load') await load(data.cpu);
    if (data.type === 'generate') {
      await generate(data.prompt);
      reply({ type: 'end' });
    }
  } catch (err) {
    state({ phase: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
