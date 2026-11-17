# Real performance on THIS hardware

Measured 2026-10-04 on the actual target machine. All numbers are wall-clock seconds
observed live, not estimates.

> **Status of this report (2026-10-07).** The measurements below are kept as recorded,
> but most of the ranked fixes have since shipped, so read section 4 and the ranked list
> as *history*, not as open work: whisper now defaults to the Vulkan build with
> `ggml-base.en` (`backend/paths.js`), Kokoro's timeout is 20 s and its clips are trimmed
> (`backend/kokoro.js`), and TTS is streamed a sentence at a time
> (`backend/speech.js` + `desktop/src/speech.ts`) instead of synthesising the whole reply.
> The Moonshine swap and the Qwen3 default were not taken. Where this file says a bug
> exists, check the code before trusting it.

## Test rig (verified, not assumed)

| | |
|---|---|
| CPU | Intel Core i5-13420H, 8 cores / 12 logical (4P + 4E), 2.10 GHz base |
| RAM | 16,795,045,888 B = 15.64 GB |
| GPU | Intel(R) UHD Graphics, 2 GB, **no CUDA** |
| Disk | Samsung MZVL8512HELU-00BTW NVMe SSD, 512 GB |
| OS / Node | Windows, Node v24.15.0 |

`wmic` is absent on this box; hardware was read via `Win32_Processor` /
`Win32_ComputerSystem` / `Win32_VideoController` / `Win32_LogicalDisk` in PowerShell.

All stages were run **serially**. Running them concurrently on 8C/12T corrupts
these numbers, so the benchmarks were deliberately not fanned out in parallel.

---

## 1. llama-server cold start

Spawn to first successful `GET /health` -> 200.

| Model | Build | Cold start |
|---|---|---|
| Qwen3-0.6B Q4_0 (382 MB) | cpu | **1.44 s** |
| dolphin-2.8-mistral-7b-v02 Q4_K_M (4.37 GB) | cpu | **5.37 s** |
| dolphin-2.8-mistral-7b-v02 Q4_K_M (4.37 GB) | vulkan | **4.40 s** |

Cold start is *not* the problem. Even the 4.37 GB model is ready in ~5 s.

## 2. llama.cpp completion (warm, streaming, TTFT measured)

| Model | TTFT | Generation | Warm total |
|---|---|---|---|
| Qwen3-0.6B / cpu | **0.08 - 0.12 s** | **57 - 64 tok/s** | 4.0 - 4.5 s (250 tok) |
| dolphin 7B / cpu | 0.20 s (1.76 s on first) | **6.6 tok/s** | 7.6 - 7.8 s (50 tok) |
| dolphin 7B / vulkan | 0.35 s | 5.07 tok/s | 12.4 - 13.0 s |

Prompt eval: dolphin 33 tok @ 18.8 tok/s; Qwen3 30 tok @ 401 tok/s.

**Vulkan makes llama *slower*** for generation (5.07 vs 6.6 tok/s) - the exact
opposite of what it does for whisper. The CPU build is the right choice for llama.

Caveat found: Qwen3-0.6B is a hybrid reasoning model. On 1 of 3 calls it burned the
entire `max_tokens=256` budget inside `reasoning_content` and returned
`content: ""`. It needs `/no_think` or `chat_template_kwargs` before it can be trusted
to always speak.

## 3. whisper large-v3 transcription

Fixture: 7.55 s of 16 kHz mono PCM, real synthesized speech.

| Engine | Wall | RTF |
|---|---|---|
| whisper-cli cpu `-t 6` | **30.65 - 39.08 s** (avg 34.75) | 4.1 - 5.2x |
| whisper-cli cpu `-t 8` | 40.25 s | |
| whisper-server resident cpu | **30.70 - 39.39 s** | no better than cli |
| whisper-cli **vulkan** `-t 8` | **13.48 - 15.05 s** (avg 14.06) | 1.9x |
| **moonshine-server medium resident** | **3.77 - 4.61 s** | **0.50 - 0.61x** |

### Two findings that contradict the repo's current assumptions

**(a) A resident whisper-server does not help.** `Helix/_whisper_bench.js` claims the
resident server is "the single biggest available speedup". Measured directly:
whisper-server was 30.7 / 30.7 / 39.4 s versus whisper-cli at 30.7-39.1 s. **No gain.**
That premise is wrong and should not be acted on.

**(b) It is not model load, it is per-inference encoder cost.** Cost is nearly flat
against audio length, because whisper always runs a fixed 30 s encoder window:

| audio | wall |
|---|---|
| 0.50 s | 29.43 s |
| 1.00 s | 29.71 s |
| 2.00 s | 30.68 s |
| 4.00 s | 30.59 s |
| 7.55 s | 31.13 s |

A naive linear fit calls this "29.66 s fixed + 0.21 s per audio second", which reads
like a model-load cost. It is not - it is a constant 30 s encoder pass. This is why
caching the model changes nothing.

### The Vulkan build is real, and it is already installed

```
ggml_vulkan: Found 1 Vulkan devices:
ggml_vulkan: 0 = Intel(R) UHD Graphics (Intel Corporation)
uma: 1 | fp16: 1 | warp size: 32 | shared memory: 32768 | int dot: 1 | matrix cores: none
```

Transcripts were byte-identical to the CPU build, and it is **2.47x faster**.
`backend/whisperstt.js` only ever looks in the `cpu` directory and never tries Vulkan.

### Moonshine is the real fix

Already installed, already resident, and it serves the **same whisper-server
`/inference` multipart API** the repo already assumes on port 8090:

```
{"text": "I found three results about that topic. and the first one looks like the most reliable source. Want me to read it in full?"}
```

~8x faster than whisper large-v3 on CPU, ~3.5x faster than whisper on Vulkan, faster
than real time, and it also exposes WebSocket streaming on :8092 for partial results.

## 4. Kokoro TTS

| Text | Wall | Audio produced | RTF |
|---|---|---|---|
| 7 words | 2.67 s | 3.52 s | 0.76x |
| 24 words | 8.65 s | 7.55 s | 1.15x |
| 50 words | 18.17 s | 17.02 s | 1.07x |

Kokoro runs at roughly 1x real time, so **you wait about as long as the reply lasts
before the first audio byte**. Output is WAVE_FORMAT_EXTENSIBLE float32 stereo 24 kHz
(whisper accepted it directly despite no ffmpeg being installed).

**Bug found:** the 50-word reply *failed outright* through the real backend, because
`kokoro.js` hard-coded `exec(cmd, { timeout: 15000 })`. 18.17 s needed, 15 s allowed, so
any reply over roughly 40 words was silently dropped. **Fixed since:** the timeout is now
the `TIMEOUT_MS` constant (20 s) and no single call gets a whole reply anyway -
`backend/speech.js` cuts the text into sentences and `backend/kokoro.js` caps each clip at
`MAX_CHARS`.

## 5. web_search

| Query | Wall |
|---|---|
| llama.cpp | 0.98 s |
| what is the capital of Nepal | 1.06 s |
| best hiking boots 2026 | 1.35 s |

~1.0 - 1.4 s. **Not a bottleneck at all.** (Note: the "llama.cpp" query returned 0 HTML
results and fell back to the instant-answer only, so the HTML scrape path is fragile.)

---

## Which block blocks a conversational feel

**Whisper large-v3, by a wide margin.**

A 7.5 s utterance plus a ~24-word reply costs, end to end, with today's settings:

| Stage | Seconds |
|---|---|
| whisper-cli large-v3 (cpu) | 30.7 - 39.1 |
| web_search | 1.1 |
| dolphin 7B generation | ~4.0 |
| Kokoro TTS | 8.7 |
| **Total** | **~45 - 53 s** |

STT alone is 60-70% of the turn. Even a perfect LLM and TTS would not rescue it.

The LLM is fine - TTFT is 0.08-0.20 s, which is genuinely conversational. web_search is
fine. Kokoro is bad but bounded, and its 15 s timeout is a separate hard bug. The single
30-second block is the whole problem.

### Ranked fixes, best evidence first

1. **Swap STT to Moonshine** (`moonshine-server.exe`, already installed, same `/inference`
   API). 30.7-39.1 s -> **3.8-4.6 s**. Biggest win available, no download needed.
2. **Or, minimally, flip whisper to the Vulkan build.** Reorder `WHISPER_DIRS` in
   `backend/whisperstt.js` so `vulkan` precedes `cpu`. 30.7-39.1 s -> **13.5-15.1 s**.
   **Done:** `backend/paths.js` lists the Vulkan directories first, and the model is the
   141 MB `ggml-base.en` rather than the 2.9 GB `large-v3`.
3. **Raise the Kokoro timeout** past 15 s, otherwise long replies are dropped outright.
   **Done:** `TIMEOUT_MS = 20000` in `backend/kokoro.js`.
4. **Stream TTS per sentence** instead of synthesizing the whole reply, so the first
   audio starts at ~2.7 s instead of after the full text. **Done:** `backend/speech.js`
   (`SentenceStream`) feeds the clips and `desktop/src/speech.ts` queues the playback.
5. **Prefer Qwen3-0.6B over dolphin 7B** for a voice assistant: 57-64 tok/s vs 6.6 tok/s
   and 1.44 s vs 5.37 s cold start. Fix its `/no_think` empty-response issue first.
6. **Do not spend effort on a resident whisper-server.** Measured to give zero benefit.

With Moonshine + Qwen3 + streamed TTS, the same turn lands around **~10-14 s**, and with
a distilled whisper model instead of large-v3 it would be lower again.

## Exact paths used

**llama.cpp** - `C:\Users\admin\.cache\lemonade\bin\llamacpp\cpu\llama-server.exe`
(vulkan variant in `...\llamacpp\vulkan\llama-server.exe`)
- `C:\Users\admin\.cache\huggingface\hub\models--lmstudio-community--dolphin-2.8-mistral-7b-v02-GGUF\snapshots\5c9e6a3a006e9facc8f0895d89ea8bff3cff622d\dolphin-2.8-mistral-7b-v02-Q4_K_M.gguf` (4,368,450,688 B)
- `C:\Users\admin\.cache\huggingface\hub\models--unsloth--Qwen3-0.6B-GGUF\snapshots\50968a4468ef4233ed78cd7c3de230dd1d61a56b\Qwen3-0.6B-Q4_0.gguf` (382,156,480 B)

**whisper.cpp** - `C:\Users\admin\.cache\lemonade\bin\whispercpp\cpu\whisper-cli.exe`
(vulkan variant `...\whispercpp\vulkan\whisper-cli.exe`; server `...\whispercpp\cpu\whisper-server.exe`)
- `C:\Users\admin\.cache\huggingface\hub\models--ggerganov--whisper.cpp\snapshots\5359861c739e955e79d9a303bcbc70fb988958b1\ggml-large-v3.bin` (3,095,033,483 B)

**Moonshine** - `C:\Users\admin\.cache\lemonade\bin\moonshine\cpu\moonshine-server\moonshine-server.exe`
- `C:\Users\admin\.cache\huggingface\hub\models--UsefulSensors--moonshine-streaming\snapshots\da30bae714913eb0057e733bccb4700104afb1b0\onnx\medium`

**Kokoro** - `C:\Users\admin\.cache\lemonade\bin\kokoro\cpu\koko.exe`
- `C:\Users\admin\.cache\huggingface\hub\models--mikkoph--kokoro-onnx\snapshots\abf6e2a176872a599e992bd9cf38b370d0eea9e3\kokoro-v1.0.onnx`
- `...\voices-v1.0.bin`

## Exact commands used

llama-server (mirrors `startLlamaServer()` in `backend/localllm.js`):
```
llama-server.exe -m <gguf> --port 8082 -c 4096 -t 8 --host 127.0.0.1 -np 1
```

whisper-cli (mirrors the spawn in `backend/whisperstt.js`; the model now defaults to
`ggml-base.en.bin`):
```
whisper-cli.exe -m <ggml-large-v3.bin> -f <clip.wav> -nt -l en -t 6 -pc -np -sow
```

Moonshine:
```
moonshine-server.exe --model-path <onnx\medium> --port 8091
```

Kokoro (mirrors `synthesize()` in `backend/kokoro.js`):
```
koko.exe -m <kokoro-v1.0.onnx> -d <voices-v1.0.bin> -s af_heart text "<text>" -o <out.wav>
```

## Reproducing

Scripts written into `C:\Users\admin\Helix\` (delete freely, they only read the stack):
`_bench_stage.js`, `_bench_kokoro2.js`, `_bench_wavinfo.js`, `_bench_whisper2.js`,
`_bench_whisper_scaling.js`, `_bench_whisper_server.js`, `_bench_whisper_threads.js`,
`_bench_whisper_repeat.js`, `_bench_whisper_vulkan_confirm.js`, `_bench_llama.js`,
`_bench_llama2.js`, `_bench_moonshine.js`. Fixtures in `Helix\bench-fixtures\`.

## Honest limits of these numbers

- Single machine, single session, no other load. Repeat runs of the same whisper config
  varied by up to ~8 s (30.65 - 39.08 s), so treat ranges, not single values, as real.
  Free RAM was 7.2-9.4 GB throughout, so this is thermal/scheduling noise, not paging.
- All STT fixtures were Kokoro-synthesized clean speech. No real microphone, no noise,
  no accents, no overlap. Real dictation is likely worse, not better.
- Completion speed was measured with an empty KV cache each call. A long multi-turn
  conversation history will degrade prompt eval further.
- Kokoro RTF was measured on `af_heart` only; other voices may differ.
