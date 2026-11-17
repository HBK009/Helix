// Helix - External locations
// One owner for every binary, model and cache directory that lives outside this
// repository. Each entry can be relocated with an environment variable, so a
// different machine (or a test) never has to edit code, and `report()` gives the
// startup probe a single list to check.
const fs = require('fs');
const os = require('os');
const path = require('path');

const env = (name) => String(process.env[name] || '').trim();
const HOME = env('HELIX_HOME') || os.homedir();

// Where Helix keeps its own state. HELIX_DATA_DIR wins so tests and portable
// installs can point it somewhere else (memory, sessions, routines and runs all
// read it through here or through the same rule).
const dataDir = env('HELIX_DATA_DIR') || path.join(__dirname, '..', 'data');

// The local runtimes Helix was set up against: Lemonade ships llama.cpp,
// whisper.cpp and Kokoro; Hugging Face holds the model weights.
const LEMONADE = env('HELIX_LEMONADE_CACHE') || path.join(HOME, '.cache', 'lemonade');
const HF_HUB = env('HELIX_HF_CACHE') || path.join(HOME, '.cache', 'huggingface', 'hub');
const hfSnapshot = (repo, snapshot) => path.join(HF_HUB, repo, 'snapshots', snapshot);

// Newest first: an explicit override always wins, then the paths this machine
// actually uses. Vulkan comes before CPU because it measured faster for Whisper
// and llama.cpp on this PC; the CPU builds stay as fallbacks.
const llamaDirs = [env('HELIX_LLAMA_DIR'), path.join(LEMONADE, 'bin', 'llamacpp', 'vulkan'), path.join(LEMONADE, 'bin', 'llamacpp', 'cpu')].filter(Boolean);
const whisperDirs = [env('HELIX_WHISPER_DIR'), path.join(LEMONADE, 'bin', 'whispercpp', 'vulkan'), path.join(LEMONADE, 'bin', 'whispercpp', 'cpu')].filter(Boolean);

const llamaModels = [
  env('HELIX_LLAMA_MODEL'),
  hfSnapshot('models--lmstudio-community--dolphin-2.8-mistral-7b-v02-GGUF', '5c9e6a3a006e9facc8f0895d89ea8bff3cff622d/dolphin-2.8-mistral-7b-v02-Q4_K_M.gguf'),
  hfSnapshot('models--unsloth--Qwen3-0.6B-GGUF', '50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_0.gguf')
].filter(Boolean);

const whisperModels = [
  env('HELIX_WHISPER_MODEL'),
  hfSnapshot('models--ggerganov--whisper.cpp', '5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en.bin')
].filter(Boolean);

const kokoroSnapshot = hfSnapshot('models--mikkoph--kokoro-onnx', 'abf6e2a176872a599e992bd9cf38b370d0eea9e3');
const kokoro = {
  exe: env('HELIX_KOKORO_EXE') || path.join(LEMONADE, 'bin', 'kokoro', 'cpu', 'koko.exe'),
  model: env('HELIX_KOKORO_MODEL') || path.join(kokoroSnapshot, 'kokoro-v1.0.onnx'),
  data: env('HELIX_KOKORO_DATA') || path.join(kokoroSnapshot, 'voices-v1.0.bin')
};

const interpreter = env('HELIX_INTERPRETER') ||
  path.join(HOME, '.openinterpreter', 'packages', 'standalone', 'releases', '0.0.55-x86_64-pc-windows-msvc', 'bin', 'interpreter.exe');

// The Silero VAD model that decides when the user is speaking.
const vadDir = env('HELIX_VAD_DIR') || path.join(HOME, '.cache', 'helix', 'vad');
const vadModels = [env('HELIX_VAD_MODEL'), path.join(vadDir, 'silero_vad_v5.onnx')].filter(Boolean);

// The virtual environment Helix keeps its Python tools in.
const venvPython = env('HELIX_PYTHON') || path.join(HOME, '.venv', 'Scripts', 'python.exe');

// Where generated speech is written before a window plays it.
const audioDir = env('HELIX_AUDIO_DIR') || path.join(os.tmpdir(), 'helix_kokoro_audio');

// The characters Helix can wear: the ones that ship with it, and the ones the user
// adds. The library (backend/avatars.js) is the only module that reads them.
const avatarsDir = path.join(__dirname, '..', 'assets', 'avatars');
const userAvatarsDir = env('HELIX_AVATARS_DIR') || path.join(dataDir, 'avatars');

// The animation clips the humanoid can play, in the same shape: shipped, and the
// user's own. Read only through backend/motions.js.
const motionsDir = path.join(__dirname, '..', 'assets', 'motions');
const userMotionsDir = env('HELIX_MOTIONS_DIR') || path.join(dataDir, 'motions');

const exists = (p) => { try { return !!p && fs.existsSync(p); } catch { return false; } };
const firstExisting = (list) => list.find(exists) || '';

const llamaServerExe = () => firstExisting(llamaDirs.map((d) => path.join(d, 'llama-server.exe')));
const llamaModel = () => firstExisting(llamaModels);
const whisperDirsInOrder = (backend = '') => {
  const want = String(backend || env('HELIX_WHISPER_BACKEND')).toLowerCase();
  const dirs = want ? whisperDirs.filter((d) => d.toLowerCase().includes(want)) : whisperDirs;
  return dirs.length ? dirs : whisperDirs;
};
const whisperExe = (backend = '') => firstExisting(whisperDirsInOrder(backend).map((d) => path.join(d, 'whisper-cli.exe')));
const whisperModel = () => firstExisting(whisperModels);
const interpreterExe = () => (exists(interpreter) ? interpreter : '');
const kokoroPaths = () => ({ ...kokoro, available: exists(kokoro.exe) && exists(kokoro.model) && exists(kokoro.data) });
const vadModel = () => firstExisting(vadModels);

// One list for the startup probe: what Helix looked for, and what it found.
// Optional pieces are reported as `optional` so a missing one is not alarming.
function report() {
  const rows = [
    { key: 'llama-server', detail: 'local offline reasoning', candidates: llamaDirs.map((d) => path.join(d, 'llama-server.exe')), found: llamaServerExe(), optional: true },
    { key: 'llama model', detail: 'local offline reasoning', candidates: llamaModels, found: llamaModel(), optional: true },
    { key: 'whisper-cli', detail: 'local speech recognition', candidates: whisperDirs.map((d) => path.join(d, 'whisper-cli.exe')), found: whisperExe(), optional: false },
    { key: 'whisper model', detail: 'local speech recognition', candidates: whisperModels, found: whisperModel(), optional: false },
    { key: 'kokoro', detail: 'spoken replies', candidates: [kokoro.exe, kokoro.model, kokoro.data], found: kokoroPaths().available ? kokoro.exe : '', optional: true },
    { key: 'vad model', detail: 'knows when you are speaking', candidates: vadModels, found: vadModel(), optional: true }
  ];
  return { home: HOME, rows, missing: rows.filter((r) => !r.found && !r.optional).map((r) => r.key) };
}

module.exports = {
  HOME, dataDir, interpreter, kokoro, venvPython, audioDir, vadDir, vadModels, avatarsDir, userAvatarsDir, motionsDir, userMotionsDir,
  llamaDirs, whisperDirs, llamaModels, whisperModels,
  llamaServerExe, llamaModel, whisperExe, whisperModel, whisperDirsInOrder, interpreterExe, kokoroPaths, vadModel,
  report
};
