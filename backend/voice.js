// Helix - Native Windows Speech Recognition Engine
// Uses .NET System.Speech.Recognition via PowerShell for offline Windows mic capture.

const { spawn } = require('child_process');
const EventEmitter = require('events');

class WindowsVoiceEngine extends EventEmitter {
  constructor() {
    super();
    this.process = null;
    this.isListening = false;
    this.mode = 'idle';
    this.wakeLoopEnabled = false;
    this.wakeTimer = null;
    this.wakeWords = ['wake up helix', 'hi helix', 'hey helix', 'greeting helix'];
  }

  configure(config = {}) {
    if (Array.isArray(config.wakeWords) && config.wakeWords.length) {
      this.wakeWords = config.wakeWords.map(w => String(w).toLowerCase().trim()).filter(Boolean);
    }
  }

  startListening(timeoutSeconds = 8) {
    this._clearWakeTimer();
    this._killCurrent();
    this.mode = 'command';
    this.isListening = true;
    this.emit('start');
    this._spawnRecognizer(timeoutSeconds);
  }

  stopListening() {
    this._killCurrent();
    this.isListening = false;
    this.mode = 'idle';
    this.emit('end');
    if (this.wakeLoopEnabled) this._scheduleWakeCycle(700);
  }

  startWakeLoop(configOrWakeWords = null) {
    if (Array.isArray(configOrWakeWords)) {
      this.wakeWords = configOrWakeWords.map(w => String(w).toLowerCase().trim()).filter(Boolean);
    } else if (configOrWakeWords && typeof configOrWakeWords === 'object') {
      this.configure(configOrWakeWords);
    }
    this.wakeLoopEnabled = true;
    if (!this.isListening) this._scheduleWakeCycle(150);
    return true;
  }

  stopWakeLoop() {
    this.wakeLoopEnabled = false;
    this._clearWakeTimer();
    if (this.mode === 'wake') this._killCurrent();
    this.emit('wake_stopped');
    return true;
  }

  _scheduleWakeCycle(delayMs = 1000) {
    this._clearWakeTimer();
    if (!this.wakeLoopEnabled || this.isListening) return;
    this.wakeTimer = setTimeout(() => this._runWakeCycle(), delayMs);
  }

  _runWakeCycle() {
    if (!this.wakeLoopEnabled || this.isListening) return;
    this.mode = 'wake';
    this.isListening = true;
    this.emit('wake_listening');
    this._spawnRecognizer(7);
  }

  _spawnRecognizer(timeoutSeconds) {
    const psScript = `
Add-Type -AssemblyName System.Speech
$engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine
try {
    $engine.SetInputToDefaultAudioDevice()
    $grammar = New-Object System.Speech.Recognition.DictationGrammar
    $engine.LoadGrammar($grammar)
    Write-Output "JCODE_VOICE_READY"
    $res = $engine.Recognize((New-Object System.TimeSpan(0, 0, ${Number(timeoutSeconds) || 8})))
    if ($res -and $res.Text) {
        Write-Output ("JCODE_VOICE_TEXT:" + $res.Text)
    } else {
        Write-Output "JCODE_VOICE_SILENCE"
    }
} catch {
    Write-Output ("JCODE_VOICE_ERROR:" + $_.Exception.Message)
} finally {
    $engine.Dispose()
}
`;

    const currentMode = this.mode;
    let sawWake = false;
    let wakeHadCommand = false;

    this.process = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
      windowsHide: true
    });

    this.process.stdout.on('data', (data) => {
      const text = data.toString();

      if (text.includes('JCODE_VOICE_READY')) {
        this.emit(currentMode === 'wake' ? 'wake_ready' : 'ready');
      }

      const match = text.match(/JCODE_VOICE_TEXT:(.+)/);
      if (match) {
        const recognized = match[1].trim();
        if (currentMode === 'wake') {
          const handled = this._handleWakeText(recognized);
          sawWake = handled.sawWake;
          wakeHadCommand = handled.hadCommand;
        } else {
          this.emit('result', recognized);
        }
      }

      if (text.includes('JCODE_VOICE_SILENCE')) {
        if (currentMode === 'wake') this.emit('wake_silence');
        else this.emit('silence');
      }

      const errMatch = text.match(/JCODE_VOICE_ERROR:(.+)/);
      if (errMatch) {
        this.emit('error', errMatch[1].trim());
      }
    });

    this.process.on('close', () => {
      this.process = null;
      this.isListening = false;
      const finishedMode = this.mode;
      this.mode = 'idle';

      if (finishedMode === 'wake') {
        if (sawWake && !wakeHadCommand) {
          this.emit('wake_detected');
          setTimeout(() => this.startListening(10), 250);
        } else if (this.wakeLoopEnabled) {
          this._scheduleWakeCycle(900);
        }
      } else {
        this.emit('end');
        if (this.wakeLoopEnabled) this._scheduleWakeCycle(900);
      }
    });

    this.process.on('error', (err) => {
      this.process = null;
      this.isListening = false;
      this.mode = 'idle';
      this.emit('error', err.message);
      if (this.wakeLoopEnabled) this._scheduleWakeCycle(1500);
    });
  }

  _handleWakeText(text) {
    const lower = String(text || '').toLowerCase();
    const wakeWord = this.wakeWords.find(w => lower.includes(w));
    if (!wakeWord) return { sawWake: false, hadCommand: false };

    const idx = lower.indexOf(wakeWord);
    const after = text.slice(idx + wakeWord.length).replace(/^[,.;:!?\s-]+/, '').trim();
    this.emit('wake_detected', text);

    if (after.length >= 2) {
      this.emit('result', after);
      return { sawWake: true, hadCommand: true };
    }
    return { sawWake: true, hadCommand: false };
  }

  _killCurrent() {
    if (this.process) {
      try { this.process.kill(); } catch {}
      this.process = null;
    }
  }

  _clearWakeTimer() {
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
  }
}

module.exports = new WindowsVoiceEngine();
