// Helix - Command Execution Engine v2
const { exec, execSync, execFile } = require('child_process');
const { isCatastrophic } = require('./guard');
const path = require('path');
const fs = require('fs');
const os = require('os');
const paths = require('./paths');

// Windows App Aliases & Protocols
const APP_MAP = {
  // Utilities
  'notepad': 'notepad.exe',
  'notes': 'notepad.exe',
  'calculator': 'calc.exe',
  'calc': 'calc.exe',
  'paint': 'mspaint.exe',
  'mspaint': 'mspaint.exe',
  'draw': 'mspaint.exe',
  'task manager': 'taskmgr.exe',
  'taskmgr': 'taskmgr.exe',
  'processes': 'taskmgr.exe',
  'snipping tool': 'snippingtool.exe',
  'snip': 'snippingtool.exe',
  'screenshot tool': 'snippingtool.exe',
  'control panel': 'control.exe',
  'settings': 'start ms-settings:',
  'windows settings': 'start ms-settings:',
  'camera': 'start microsoft.windows.camera:',
  
  // Browsers
  'edge': 'start msedge',
  'msedge': 'start msedge',
  'browser': 'start msedge',
  'internet': 'start msedge',
  'chrome': 'start chrome || start msedge',
  'google chrome': 'start chrome || start msedge',
  'brave': 'start brave || start msedge',
  'firefox': 'start firefox || start msedge',
  
  // Dev & Terminals
  'terminal': 'start wt || start powershell',
  'windows terminal': 'start wt || start powershell',
  'wt': 'start wt',
  'powershell': 'start powershell',
  'cmd': 'start cmd',
  'command prompt': 'start cmd',
  'vs code': 'code || start "" "C:\\Users\\admin\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe"',
  'vscode': 'code || start "" "C:\\Users\\admin\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe"',
  'code': 'code',

  // Media & Music
  'spotify': 'start spotify: || start spotify',
  'music': 'start spotify: || start wmplayer',
  'media player': 'start wmplayer',

  // File explorer shortcuts
  'explorer': 'explorer.exe',
  'file explorer': 'explorer.exe',
  'files': 'explorer.exe',
  'my computer': 'explorer.exe',
  'this pc': 'explorer.exe',
  'downloads': 'explorer.exe shell:Downloads',
  'documents': 'explorer.exe shell:Personal',
  'desktop': 'explorer.exe shell:Desktop',
  'pictures': 'explorer.exe shell:My Pictures',
  'recycle bin': 'start shell:RecycleBinFolder',

  // Office
  'word': 'start winword',
  'ms word': 'start winword',
  'excel': 'start excel',
  'ms excel': 'start excel',
  'powerpoint': 'start powerpnt',
  'ppt': 'start powerpnt'
};

/**
 * Launch an application smartly
 */
function launchApp(appName) {
  return new Promise((resolve) => {
    const key = appName.toLowerCase().trim();
    let commandToRun = APP_MAP[key];

    if (!commandToRun) {
      // Check partial match in map
      for (const [name, target] of Object.entries(APP_MAP)) {
        if (key.includes(name) || name.includes(key)) {
          commandToRun = target;
          break;
        }
      }
    }

    // Default fallback: only for plain names/paths. Quotes and shell operators
    // would let the text break out of the command.
    if (!commandToRun) {
      if (/["'&|<>^%`\r\n]/.test(appName)) {
        return resolve({ success: false, error: 'That app name contains characters I will not pass to the shell.' });
      }
      commandToRun = `start "" "${appName}"`;
    }

    exec(commandToRun, { shell: 'cmd.exe' }, (err) => {
      if (err) {
        // Fallback: try powershell Start-Process
        exec(`powershell -NoProfile -Command "Start-Process '${appName}'"`, (err2) => {
          if (err2) {
            resolve({ success: false, error: `Could not launch ${appName}: ${err.message}` });
          } else {
            resolve({ success: true, app: appName });
          }
        });
      } else {
        resolve({ success: true, app: appName });
      }
    });
  });
}

/**
 * Control system media / volume
 */
function systemControl(action) {
  return new Promise((resolve) => {
    let script = '';
    switch (action.toLowerCase()) {
      case 'vol_up':
      case 'volume_up':
        script = '(New-Object -ComObject WScript.Shell).SendKeys([char]175)';
        break;
      case 'vol_down':
      case 'volume_down':
        script = '(New-Object -ComObject WScript.Shell).SendKeys([char]174)';
        break;
      case 'mute':
      case 'unmute':
      case 'toggle_mute':
        script = '(New-Object -ComObject WScript.Shell).SendKeys([char]173)';
        break;
      case 'play_pause':
      case 'media_play':
        script = '(New-Object -ComObject WScript.Shell).SendKeys([char]179)';
        break;
      case 'next_track':
        script = '(New-Object -ComObject WScript.Shell).SendKeys([char]176)';
        break;
      case 'prev_track':
        script = '(New-Object -ComObject WScript.Shell).SendKeys([char]177)';
        break;
      case 'minimize_all':
      case 'show_desktop':
        script = '(New-Object -ComObject Shell.Application).MinimizeAll()';
        break;
      case 'lock_pc':
        script = 'rundll32.exe user32.dll,LockWorkStation';
        break;
      default:
        return resolve({ success: false, error: 'Unknown system action' });
    }

    if (action.toLowerCase() === 'lock_pc') {
      exec(script, (err) => {
        resolve({ success: !err, action });
      });
    } else {
      exec(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${script}"`, (err) => {
        resolve({ success: !err, action });
      });
    }
  });
}

/**
 * Execute a PowerShell command. Callers are responsible for approval (see guard.js);
 * the hard-deny list is enforced here as a last line of defence.
 */
async function execCommand(command, config = {}) {
  if (isCatastrophic(command)) {
    throw new Error("Whoa! That command looks dangerous! I won't run that for safety reasons. 😅");
  }

  const { file, args, verbatim } = pickShell(command);
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
      cwd: os.homedir()
    }, (error, stdout, stderr) => {
      if (error && !stdout) {
        reject(new Error(stderr || error.message));
      } else {
        resolve((stdout || stderr || 'Command executed successfully!').trim());
      }
    });
  });
}

// PowerShell by default. Classic cmd builtins that take /switches (e.g. `dir /b`)
// are not valid PowerShell, so those run under cmd.exe instead. Arguments are
// always passed as an array, so there is no quote-escaping to get wrong.
const CMD_BUILTINS = /^\s*(dir|del|erase|copy|move|ren|rename|rd|rmdir|md|mkdir|type|ver|vol|set|assoc|tasklist|taskkill|ipconfig|netstat)\b/i;
function pickShell(command) {
  if (CMD_BUILTINS.test(command) && /\s\/[a-zA-Z?]/.test(command)) {
    return { file: 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], verbatim: true };
  }
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', command], verbatim: false };
}

/**
 * Run complex agent task via Open Interpreter
 */
async function runViaInterpreter(prompt, config = {}) {
  const interpreterPath = config.interpreterPath || paths.interpreter;

  if (!fs.existsSync(interpreterPath)) {
    throw new Error('Open Interpreter is not installed at expected location.');
  }

  return new Promise((resolve, reject) => {
    const escapedPrompt = prompt.replace(/"/g, '\\"');
    const cmd = `"${interpreterPath}" exec --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check "${escapedPrompt}"`;

    exec(cmd, {
      timeout: 60000,
      maxBuffer: 5 * 1024 * 1024,
      cwd: process.env.USERPROFILE || paths.HOME
    }, (error, stdout, stderr) => {
      if (error && !stdout) {
        reject(new Error(stderr || error.message));
      } else {
        resolve(stdout || stderr || 'Task completed.');
      }
    });
  });
}

module.exports = {
  launchApp,
  systemControl,
  execCommand,
  pickShell,
  runViaInterpreter,
  APP_MAP
};
