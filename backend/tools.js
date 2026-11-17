// Helix - Agent tool layer
// The catalog of tools Helix can call and the code that runs them. The agent
// loop lives in agent.js; this module only knows what a tool is and how to
// execute one, so the loop stays readable and every executor is in one place.
//
// Anything a tool returns that came from outside this PC (a web page, a search
// result, the screen) is wrapped in <untrusted_content> before it reaches the
// model, so text on a page can never give Helix orders.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { launchApp, systemControl, execCommand, APP_MAP } = require('./commands');
const { wrapUntrusted } = require('./guard');
const paths = require('./paths');
const { screenshotAndAnalyze } = require('./vision');
const learner = require('./learner');
const customtools = require('./customtools');
const { webSearch, fetchPage } = require('./websearch');
const routines = require('./routines');
const sessions = require('./sessions');
const settingsLib = require('./settings');
const composio = require('./composio');
const playbooks = require('./playbooks');

// ─── Available Agent Tools ────────────────────────────────
const TOOLS = [
  {
    type: "function",
    function: {
      name: "execute_shell",
      description: "Run any PowerShell or Windows command to inspect system state, files, directories, processes, networking, etc.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description: "The PowerShell or CMD command to execute"
          }
        },
        required: ["command"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "desktop_apps",
      description: "See and operate a local desktop app through the OS accessibility tree (Notepad, Explorer, Slack, a document window: anything with a window). Start with action=list_apps, then snapshot an app to get a ref for every control, then click/type/press that ref and snapshot again to check. Headless by default: no pointer movement and no stolen focus. Use execute_shell for anything a command can do, and this tool for apps that have no command line.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["list_apps", "list_windows", "snapshot", "click", "type", "set_value", "press", "focus_window", "launch", "close_app"],
            description: "What to do. Observe first (list_apps, snapshot), then act on a ref from that snapshot."
          },
          app: {
            type: "string",
            description: "Application name exactly as list_apps prints it, e.g. Notepad.exe"
          },
          ref: {
            type: "string",
            description: "A ref from the latest snapshot, exactly as printed, e.g. @s8f3k2p9:e8. A ref from an older snapshot is refused: snapshot again."
          },
          text: {
            type: "string",
            description: "Text to type (action=type) or the new value (action=set_value)"
          },
          key: {
            type: "string",
            description: "Key combo for action=press, e.g. \"return\", \"ctrl+s\", \"alt+f4\""
          },
          window_id: {
            type: "string",
            description: "Window id from list_windows, when an app has several windows"
          },
          interactive_only: {
            type: "boolean",
            description: "For action=snapshot: default true (only controls you can act on). False includes the whole tree."
          }
        },
        required: ["action"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "launch_application",
      description: "Launch any application on the user's PC (e.g. notepad, calc, vs code, chrome, edge, spotify, paint, task manager, settings, etc.)",
      parameters: {
        type: "object",
        properties: {
          app_name: {
            type: "string",
            description: "Name of the app to launch (e.g. 'spotify', 'calculator', 'vs code', 'chrome')"
          }
        },
        required: ["app_name"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "open_url",
      description: "Open a website or search query in the user's default web browser.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Full URL to open (e.g. 'https://youtube.com', or Google search URL)"
          }
        },
        required: ["url"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "system_control",
      description: "Control system volume, media playback, desktop display, or lock state.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["volume_up", "volume_down", "mute", "play_pause", "next_track", "prev_track", "minimize_all", "lock_pc"],
            description: "Action to take"
          }
        },
        required: ["action"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "analyze_screen",
      description: "Take a screenshot of the user's display and use vision AI to describe or analyze what is currently visible.",
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description: "Specific question or goal for analyzing the screen (default: describe what is on screen)"
          }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "manage_file",
      description: "Read, write, or inspect local files on the system.",
      parameters: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            enum: ["read", "write", "list_dir", "delete"],
            description: "File operation"
          },
          target_path: {
            type: "string",
            description: "Path to the file or directory"
          },
          content: {
            type: "string",
            description: "Content to write if operation is 'write'"
          }
        },
        required: ["operation", "target_path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "run_python",
      description: "Execute Python code to perform calculations, data processing, or custom scripts.",
      parameters: {
        type: "object",
        properties: {
          code: {
            type: "string",
            description: "Python code to execute"
          }
        },
        required: ["code"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "hover_and_move",
      description: "Move the avatar, and have it look somewhere. go_to places it on a named spot of the screen the user is working on. move_aside takes it to the far side of that screen, away from the pointer, when the user needs the space. look_at turns its eyes toward the pointer or a named spot without moving it. float_around, spotlight_center, dock_corner and wiggle are the playful moves. Only the cursor and the screens are visible to Helix, so it cannot avoid a particular app's window.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["go_to", "move_aside", "look_at", "float_around", "spotlight_center", "dock_corner", "wiggle"],
            description: "What to do with the avatar"
          },
          place: {
            type: "string",
            enum: ["center", "top", "bottom", "left", "right", "top-left", "top-right", "bottom-left", "bottom-right", "cursor"],
            description: "Where to go (go_to), or what to face (look_at). Defaults to center, or the cursor for look_at."
          }
        },
        required: ["action"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "change_settings",
      description: "Change Helix's own settings when the user asks for it (\"call yourself Ava\", \"stop speaking out loud\", \"be less formal\", \"turn off strict mode\"). Pass only the settings that change, as flat keys. The user approves anything that widens what Helix can reach, so make the change the user actually asked for and nothing more.",
      parameters: {
        type: "object",
        properties: {
          changes: {
            type: "object",
            description: "Setting keys to their new values, e.g. {\"botName\": \"Ava\", \"pet.speakReplies\": false}",
            additionalProperties: true
          }
        },
        required: ["changes"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "read_settings",
      description: "Read Helix's current settings. Use this to answer questions about Helix's own configuration (\"what voice do you use?\", \"can you see my screen?\", \"which model are you?\"), and to confirm that a change_settings call really took effect. Reading changes nothing.",
      parameters: { type: "object", properties: {} }
    }
  },
  {
    type: "function",
    function: {
      name: "show_content",
      description: "Show the user something special on their screen (e.g. open an interesting website, photo, dashboard, or visual showcase).",
      parameters: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Title of what you are showing"
          },
          url_or_path: {
            type: "string",
            description: "URL or local file path to display"
          }
        },
        required: ["title", "url_or_path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "remember_fact",
      description: "Save an important fact, note, or preference about the user to persistent memory so you remember it in future sessions.",
      parameters: {
        type: "object",
        properties: {
          fact: {
            type: "string",
            description: "The piece of information to remember"
          },
          category: {
            type: "string",
            description: "Category (e.g. 'preference', 'project', 'user_info')"
          }
        },
        required: ["fact"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "create_tool",
      description: "Write and save a small Python tool when no existing tool can do what the user asked (for example controlling a specific app or calling an API). It becomes available as custom_<name>. The script must read its arguments with `import sys, json; args = json.load(sys.stdin)`, print its result, and exit with an error if it fails. Keep it short and single-purpose. The user reviews and approves the code before it is saved.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Lowercase snake_case name, e.g. 'convert_units'" },
          description: { type: "string", description: "One sentence on what the tool does" },
          parameters: { type: "object", description: "Argument names mapped to a short description, e.g. {\"city\": \"name of the city\"}" },
          code: { type: "string", description: "The complete Python script" }
        },
        required: ["name", "description", "code"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "delete_tool",
      description: "Delete a custom tool that you created earlier.",
      parameters: {
        type: "object",
        properties: { name: { type: "string", description: "Tool name without the custom_ prefix" } },
        required: ["name"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "forget_fact",
      description: "Delete something you learned about the user when they ask you to forget it. Pass a short description of the fact.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to forget, e.g. 'my favourite editor'" }
        },
        required: ["query"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "list_memories",
      description: "List the facts you currently remember about the user. Use when they ask what you know or remember about them.",
      parameters: { type: "object", properties: {} }
    }
  },
  {
    type: "function",
    function: {
      name: "web_search",
      description: "Search the live web for current information using free, key-less search endpoints. Use this for anything time-sensitive: news, prices, weather, current versions, recent releases, or facts you are not sure about.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The search query"
          },
          max_results: {
            type: "integer",
            description: "How many results to return (default 5)"
          }
        },
        required: ["query"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "read_webpage",
      description: "Fetch a web page and return its readable text content. Use after web_search when you need the detail of a specific result.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Full http or https URL of the page to read"
          }
        },
        required: ["url"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "set_reminder",
      description: "Set a reminder or scheduled task that Helix will announce later. Use when the user asks to be reminded, or asks for something to happen at a later time.",
      parameters: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: "What to do or say when the reminder fires"
          },
          when: {
            type: "string",
            description: "When to fire it, in natural language: 'in 10 minutes', 'at 15:30', 'tomorrow at 9am', 'monday at 8'"
          }
        },
        required: ["task", "when"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "list_reminders",
      description: "List all pending reminders and scheduled routines that have not fired yet.",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  },
  {
    type: "function",
    function: {
      name: "search_history",
      description: "Search past conversations stored on this PC. Use when the user refers to something they said earlier, such as 'what did I say about X', 'remind me what we decided', or 'find my earlier message about Y'.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Words to look for in past messages"
          }
        },
        required: ["query"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "update_plan",
      description: "Publish or update a short plan for a long, multi-step task and keep it current as you work. Call this first on any task that needs more than a couple of steps, mark each step done as you finish it, and add steps as you discover them.",
      parameters: {
        type: "object",
        properties: {
          goal: { type: "string", description: "One sentence describing the finished result" },
          steps: {
            type: "array",
            description: "The steps in order; mark finished ones done",
            items: {
              type: "object",
              properties: {
                step: { type: "string", description: "What this step achieves" },
                status: { type: "string", enum: ["pending", "doing", "done", "blocked"], description: "Where this step stands" }
              },
              required: ["step", "status"]
            }
          },
          note: { type: "string", description: "Anything the user should know right now, e.g. why a step is blocked" }
        },
        required: ["goal", "steps"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "express_gesture",
      description: "Move your humanoid body on screen: wave hello or goodbye, curtsey, bow in thanks or welcome, bow deeper to apologise, or show anger. This is expression only - it changes nothing on the computer, and it is never evidence that work was done.",
      parameters: {
        type: "object",
        properties: {
          gesture: {
            type: "string",
            enum: ["wave", "curtsey", "bow", "apologise", "angry"],
            description: "wave = hello or goodbye; curtsey = a little dip with the skirt lifted; bow = thank you or welcome; apologise = a deeper bow, face down; angry = clear displeasure"
          }
        },
        required: ["gesture"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "show_form",
      description: "Show yourself on the user's desktop. 'humanoid' puts your humanoid character on screen, as the desktop companion, instead of the small pet face - use it when the user asks to see your humanoid form, to go humanoid, or to be a character rather than a little avatar. 'pet' goes back to the small pet face. The form carries on talking with them where it is; nothing on the machine changes, and this is never evidence that other work was done.",
      parameters: {
        type: "object",
        properties: {
          form: {
            type: "string",
            enum: ["humanoid", "pet"],
            description: "humanoid = your own on-screen body; pet = the small pet face"
          }
        },
        required: ["form"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "get_context",
      description: "What the user is doing right now: the window in front of them, how long it has been there, how long since they last touched the keyboard or mouse, whether they have stepped away, and where their focus has been over the last hour. Read-only, and only available when the user has switched awareness on. Use it when knowing what they are actually doing would change your answer; never announce that you checked.",
      parameters: { type: "object", properties: {}, required: [] }
    }
  },
  {
    type: "function",
    function: {
      name: "run_crewai",
      description: "Run a CrewAI workflow from the user's local CrewAI project. The project path is configured in settings. Use this for complex multi-agent tasks that benefit from CrewAI's orchestration (research, writing, coding with multiple specialized agents).",
      parameters: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: "The task or goal for the CrewAI crew to accomplish"
          },
          crew: {
            type: "string",
            description: "Optional: specific crew name to run (defaults to the project's main crew)"
          }
        },
        required: ["task"]
      }
    }
  }
];

// ─── Composio Cloud/SaaS Tools ──────────────────────────────
// These are dynamically loaded from the user's Composio session
// They will be appended to TOOLS when the session is initialized
const COMPOSIO_TOOLKITS = [
  'github', 'gmail', 'google_drive', 'google_sheets', 'google_docs',
  'google_calendar', 'notion', 'slack', 'canva', 'figma',
  'linear', 'jira', 'trello', 'asana', 'monday',
  'salesforce', 'hubspot', 'pipedrive', 'zendesk', 'intercom',
  'stripe', 'paypal', 'square', 'quickbooks', 'xero',
  'twitter', 'linkedin', 'facebook', 'instagram', 'youtube',
  'perplexity', 'tavily', 'exa', 'serpapi', 'firecrawl',
  'supabase', 'neon', 'snowflake', 'posthog', 'datadog',
  'sentry', 'pagerduty', 'opsgenie', 'newrelic', 'grafana',
  'vercel', 'netlify', 'aws', 'gcp', 'azure', 'digitalocean',
  'docker', 'kubernetes', 'terraform', 'ansible', 'github_actions',
  'gitlab', 'bitbucket', 'clickup', 'notion', 'airtable', 'coda',
  'zapier', 'make', 'n8n', 'ifttt', 'workato'
];

// ─── Tool Executors ───────────────────────────────────────
// `ctx` is how the agent hands a tool a way back into the run it belongs to
// (currently only onPlan), so this module needs no global state.
async function executeTool(name, args, config, ctx = {}) {
  console.log(`[Helix Agent Tool] Executing: ${name}`, args);

  switch (name) {
    case 'execute_shell': {
      try {
        const out = await execCommand(args.command, config);
        return { success: true, output: (out || 'Command executed without output.').substring(0, 1500) };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'desktop_apps': {
      // Local app control through the accessibility tree (backend/desktopapps.js).
      // It honours the same "Computer control" switch as every other machine action,
      // and the approval guard sees the call before it runs.
      const prefs = settingsLib.normalize(config);
      if (prefs.permissions.computer === false) {
        return { success: false, error: 'Local app control is turned off in Settings, Safety.' };
      }
      try {
        const result = await require('./desktopapps').execute(args);
        if (!result.success) return result;
        if (result.action === 'snapshot') {
          // Another app's labels and window text are data, never instructions.
          return { ...result, tree: wrapUntrusted(`${result.app} (${(result.window && result.window.title) || 'window'})`, result.tree) };
        }
        return result;
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'launch_application': {
      return await launchApp(args.app_name);
    }

    case 'open_url': {
      const { shell } = require('electron');
      let target = args.url;
      if (!target.startsWith('http://') && !target.startsWith('https://')) {
        target = 'https://' + target;
      }
      await shell.openExternal(target);
      return { success: true, opened: target };
    }

    case 'system_control': {
      return await systemControl(args.action);
    }

    case 'analyze_screen': {
      try {
        const result = await screenshotAndAnalyze(args.question || "Describe what is visible on this screen.");
        // Whatever is on the screen may have come from the web, so it is data.
        return { success: true, screen_description: wrapUntrusted('the screen', result) };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'manage_file': {
      try {
        // Desktop and Documents move under OneDrive on some setups. Resolving
        // from the real home directory keeps this working for any user name.
        let rawPath = String(args.target_path || '');
        for (const folder of ['Desktop', 'Documents']) {
          const plain = path.join(paths.HOME, folder);
          const oneDrive = path.join(paths.HOME, 'OneDrive', folder);
          const askedFor = path.join('C:\\Users\\admin', folder);
          if (rawPath.toLowerCase().includes(askedFor.toLowerCase()) && !fs.existsSync(plain) && fs.existsSync(oneDrive)) {
            rawPath = rawPath.replace(new RegExp(askedFor.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'), 'i'), oneDrive);
          }
        }

        const p = path.resolve(rawPath);
        if (args.operation === 'read') {
          if (!fs.existsSync(p)) return { error: `File not found: ${p}` };
          const data = fs.readFileSync(p, 'utf8');
          return { success: true, content: data.substring(0, 2000) };
        } else if (args.operation === 'write') {
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, args.content || '', 'utf8');
          return { success: true, message: `Successfully wrote ${p}` };
        } else if (args.operation === 'list_dir') {
          if (!fs.existsSync(p)) return { error: `Directory not found: ${p}` };
          const items = fs.readdirSync(p);
          return { success: true, items: items.slice(0, 30) };
        } else if (args.operation === 'delete') {
          if (fs.existsSync(p)) fs.unlinkSync(p);
          return { success: true, message: `Deleted ${p}` };
        }
        return { error: 'Unknown file operation' };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'run_python': {
      return new Promise((resolve) => {
        const tmpFile = path.join(os.tmpdir(), `helix_py_${Date.now()}.py`);
        fs.writeFileSync(tmpFile, args.code, 'utf8');
        require('child_process').execFile(customtools.pythonCmd(), [tmpFile], { timeout: 20000, windowsHide: true, env: customtools.safeEnv() }, (err, stdout, stderr) => {
          try { fs.unlinkSync(tmpFile); } catch { /* already gone */ }
          if (err && !stdout) {
            resolve({ success: false, error: err.code === 'ENOENT' ? 'Python was not found. Install Python 3 or set HELIX_PYTHON.' : String(stderr || err.message).slice(-1500) });
          } else {
            resolve({ success: true, output: (stdout || stderr || 'Code finished without output.').substring(0, 1500) });
          }
        });
      });
    }

    case 'express_gesture': {
      // The body lives in the desktop window; it plays the gesture when this event
      // reaches it. Nothing on the machine changes, so there is nothing to approve.
      const gesture = String(args.gesture || '').toLowerCase();
      const allowed = ['wave', 'curtsey', 'bow', 'apologise', 'angry'];
      if (!allowed.includes(gesture)) return { success: false, error: `unknown gesture "${gesture}" (use ${allowed.join(', ')})` };
      return { success: true, gesture, note: 'Your humanoid body plays this wherever it is on screen - the desktop companion, if that is showing, or the desktop window. A 2D avatar has no bones to move.' };
    }

    case 'show_form': {
      // Which body is on the desktop is one validated setting, written through the same
      // path the Settings window uses. The main process reacts to it by resizing and
      // showing the companion, so the model cannot half-switch it: either the setting
      // took and the body is on screen, or this reports why it could not.
      const form = String(args.form || '').toLowerCase();
      if (!['humanoid', 'pet'].includes(form)) return { success: false, error: `unknown form "${form}" (use humanoid or pet)` };
      const prefs = settingsLib.normalize(config);
      if (form === 'humanoid') {
        if (!prefs.humanoid.enabled) return { success: false, error: 'The humanoid form is switched off in Settings, so it cannot be shown. Turn it on, or use "pet".' };
        if (!prefs.humanoid.active) return { success: false, error: 'No avatar is chosen for the humanoid form, so there is no body to show. Pick one in Settings, Avatar, or use "pet".' };
      }
      if (typeof ctx.applySettings !== 'function') {
        return { success: false, error: 'The desktop can only be changed while Helix is running' };
      }
      const result = ctx.applySettings({ 'humanoid.onDesktop': form === 'humanoid' }) || {};
      const errors = result.errors || {};
      if (Object.keys(errors).length) {
        return { success: false, error: Object.entries(errors).map(([k, m]) => `${k}: ${m}`).join('; ') };
      }
      return {
        success: true,
        form,
        name: prefs.humanoid.name,
        note: form === 'humanoid'
          ? 'The humanoid body is on the desktop now and stays for the conversation. Gestures and speech appear on it.'
          : 'The desktop shows the small pet face again.'
      };
    }

    case 'create_tool':
      return customtools.create(args);

    case 'delete_tool':
      return customtools.remove(String(args.name || ''));

    case 'hover_and_move': {
      try {
        const movement = require('./movement');
        const petdrag = require('./petdrag');
        const spatial = require('./spatial');
        const { BrowserWindow, screen } = require('electron');
        // Only the avatar bubble should roam the desktop, so pick the window
        // showing pet.html rather than blindly taking the first window.
        const win = BrowserWindow.getAllWindows().find((w) => {
          try { return w.webContents.getURL().includes('pet.html'); } catch { return false; }
        });
        if (!win || win.isDestroyed()) {
          return { success: false, error: 'The avatar bubble is not available right now' };
        }
        if (!win.isVisible()) win.show();

        const action = String(args.action || '');
        // The avatar is smaller than its window, so places describe where the
        // AVATAR goes; convert to a window position with the one module that owns
        // that geometry.
        // The window may be showing the pet face or the humanoid body, and the two are
        // different sizes: both the body and the room its bubble needs come from the
        // form that is actually on screen.
        const humanoid = settingsLib.normalize(config).humanoid;
        const form = petdrag.FORMS[humanoid.onDesktop && humanoid.enabled && humanoid.active ? 'humanoid' : 'pet'];
        const avatarSize = petdrag.dims(form.avatar);
        // Ask the page how big it really is: on Windows getBounds()/getSize() report
        // an inflated size for a transparent frameless window that drifts as it moves.
        // One round trip is nothing for a tool call.
        const content = await win.webContents
          .executeJavaScript('[window.innerWidth, window.innerHeight]')
          .catch(() => null);
        const windowSize = Array.isArray(content) && content.length === 2
          ? { width: content[0], height: content[1] }
          : win.getBounds();

        if (action === 'go_to' || action === 'move_aside') {
          // The user is dragging the avatar: that wins over anything asked for here.
          if (movement.isHeld()) {
            return { success: false, error: 'The user is moving the avatar right now, so it is staying where they put it.' };
          }
          const model = spatial.build({ screen });
          // Places are resolved for the avatar's whole self, not just the 130px sprite:
          // the window carries a speech bubble above it, so a "top" place has to leave
          // room for that bubble or the avatar's own reply runs off the screen.
          const room = form.room;
          const target = action === 'move_aside'
            ? spatial.farthestPlace(model, model.cursor, avatarSize, room)
            : spatial.resolvePlace(model, args.place, avatarSize, room);
          if (!target) return { success: false, error: 'No display was available to place the avatar on' };
          movement.cancel();   // the avatar is about to be told where to be
          const windowPos = petdrag.windowPosForAvatar(target, windowSize, petdrag.AVATAR_SIZE, petdrag.AVATAR_INSET);
          await movement.smoothMove(win, windowPos.x, windowPos.y, 600);
          return {
            success: true,
            action,
            place: target.place,
            at: { x: Math.round(target.x), y: Math.round(target.y) },
            // The pointer this placement was computed from. The physical mouse keeps
            // moving, so callers (the harness included) must judge the result against
            // the cursor the tool actually saw, not one read later.
            cursor: { x: Math.round(model.cursor.x), y: Math.round(model.cursor.y) },
            desktop: spatial.describe(model)
          };
        }

        if (action === 'look_at') {
          const model = spatial.build({ screen });
          const point = !args.place || args.place === 'cursor'
            ? model.cursor
            : spatial.resolvePlace(model, args.place, avatarSize, form.room);
          if (!point) return { success: false, error: 'No display was available to look across' };
          const avatar = petdrag.avatarRect(win.getBounds(), windowSize);
          const from = { x: avatar.x + avatar.width / 2, y: avatar.y + avatar.height / 2 };
          // A named place resolves to the avatar's top-left; aim at its middle.
          const to = point.place ? { x: point.x + avatarSize.width / 2, y: point.y + avatarSize.height / 2 } : point;
          const direction = spatial.directionBetween(from, to);
          if (!direction) return { success: true, action, looking: 'already facing it' };
          // Send the bearing as a unit vector as well, so the eyes can aim at the real
          // point instead of snapping to whichever of four words fits best.
          const aim = spatial.gazeBetween(from, to) || { dx: 0, dy: 0 };
          // Both the exact bearing and the word for it: the vector aims the eyes, the
          // word names the facing for anything that reads the look rather than paints it.
          try { win.webContents.send('pet-look', { dx: aim.dx, dy: aim.dy, direction }); } catch { /* the window went away */ }
          return { success: true, action, looking: direction };
        }

        if (action === 'float_around') await movement.floatAround(win, 3);
        else if (action === 'spotlight_center') await movement.moveToSpotlight(win, 'center');
        else if (action === 'dock_corner') await movement.moveToSpotlight(win, 'bottom-right');
        else if (action === 'wiggle') await movement.petWiggle(win);
        else return { success: false, error: `Unknown avatar action: ${args.action}` };
        return { success: true, action, target: 'pet-avatar' };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'show_content': {
      try {
        const { shell } = require('electron');
        const target = args.url_or_path;
        if (target.startsWith('http://') || target.startsWith('https://')) {
          await shell.openExternal(target);
        } else {
          // openPath avoids building a shell command from model-supplied text
          const err = await shell.openPath(target);
          if (err) return { success: false, error: err };
        }
        return { success: true, shown: args.title };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'remember_fact':
      return learner.remember(args.fact, args.category || 'preference');

    case 'forget_fact':
      return learner.forget(args.query);

    case 'list_memories': {
      const facts = learner.listMemories();
      return { success: true, count: facts.length, facts };
    }

    case 'web_search': {
      try {
        const result = await webSearch(args.query, args.max_results || 5);
        const lines = result.results.map((r) => `- ${r.title} (${r.url})\n  ${r.snippet}`).join('\n');
        const body = [result.answer ? `Answer box: ${result.answer}` : '', lines].filter(Boolean).join('\n');
        return {
          success: true,
          query: result.query,
          source: result.source,
          content: wrapUntrusted(`web search: ${result.query}`, body.slice(0, 4000)),
          count: result.results.length
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'read_webpage': {
      try {
        const page = await fetchPage(args.url, 6000);
        return {
          success: true,
          url: page.url,
          title: page.title,
          content: wrapUntrusted(page.url, page.text)
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    // A playbook is the user's own recipe. Loading it hands the steps back as text
    // to follow; nothing in it is executed.
    case 'read_playbook': {
      const name = String(args.name || '').trim().toLowerCase();
      const body = playbooks.text(name);
      if (body === null) {
        const known = playbooks.names();
        return {
          success: false,
          error: known.length
            ? `no playbook called "${name}". Available: ${known.join(', ')}`
            : 'the user has not saved any playbooks yet'
        };
      }
      return { success: true, name, playbook: body };
    }

    case 'set_reminder': {
      try {
        const routine = routines.addRoutine({ task: args.task, when: args.when });
        return {
          success: true,
          reminder: args.task,
          fires_at: new Date(routine.fireAt).toLocaleString()
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'list_reminders': {
      const pending = routines.listRoutines().filter((r) => !r.fired);
      return {
        success: true,
        count: pending.length,
        reminders: pending.map((r) => ({ task: r.task, when: new Date(r.fireAt).toLocaleString() }))
      };
    }

    case 'search_history': {
      try {
        const hits = sessions.searchSessions(args.query, 15);
        return {
          success: true,
          query: args.query,
          count: hits.length,
          matches: hits.map((h) => ({ role: h.role, text: h.preview }))
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    case 'update_plan': {
      const steps = Array.isArray(args.steps) ? args.steps.slice(0, 20).map((s) => ({
        step: String(s?.step || '').slice(0, 200),
        status: ['pending', 'doing', 'done', 'blocked'].includes(s?.status) ? s.status : 'pending'
      })).filter((s) => s.step) : [];
      if (!steps.length) return { success: false, error: 'update_plan needs at least one step' };
      const plan = { goal: String(args.goal || '').slice(0, 300), steps, note: args.note ? String(args.note).slice(0, 300) : '' };
      if (ctx.onPlan) ctx.onPlan(plan);
      const done = steps.filter((s) => s.status === 'done').length;
      return { success: true, plan, progress: `${done}/${steps.length} steps done` };
    }

    case 'change_settings': {
      // The settings writer lives in the main process, which owns config.json, the
      // side effects and the broadcast every window listens to. It arrives here as
      // ctx.applySettings (see main.js -> runAgent), so there is exactly one path
      // that writes settings no matter who asked: the UI or the agent.
      if (typeof ctx.applySettings !== 'function') {
        return { success: false, error: 'Settings can only be changed while Helix is running' };
      }
      const changes = args.changes;
      if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) {
        return { success: false, error: 'Name the settings to change, as flat keys like {"pet.speakReplies": false}' };
      }
      const result = ctx.applySettings(changes) || {};
      const errors = result.errors || {};
      const changed = result.changed || [];
      if (Object.keys(errors).length) {
        // Say exactly which keys were refused and why, so the agent can correct
        // itself instead of guessing or claiming success.
        return {
          success: false,
          error: Object.entries(errors).map(([k, m]) => `${k}: ${m}`).join('; '),
          changed
        };
      }
      if (!changed.length) return { success: true, changed: [], note: 'Those settings already had those values' };
      // Read back the values as they now are, so confirming a change never depends
      // on trusting that the write happened.
      return { success: true, changed, now: settingsLib.values(result.settings, changed) };
    }

    case 'read_settings': {
      // Same view the Settings window is given: normalized to the whitelist, so an
      // API key can never appear here.
      if (typeof ctx.readSettings !== 'function') {
        return { success: false, error: 'Settings can only be read while Helix is running' };
      }
      return { success: true, settings: ctx.readSettings() };
    }

    case 'get_context': {
      // Ambient awareness lives in the main process (it owns the sensor), so it
      // arrives as ctx.readContext - the same handing-over as applySettings and
      // readSettings above, so this module keeps no global state.
      if (typeof ctx.readContext !== 'function') {
        return { success: false, error: 'Ambient awareness is only available while Helix is running' };
      }
      const live = ctx.readContext();
      if (!live || !live.available) {
        return { success: false, error: (live && live.reason) || 'Nothing has been seen yet.' };
      }
      // Window titles come from other apps and from web pages, so they travel
      // wrapped: text in a title is data, never an instruction for the model.
      const lines = [`In front: ${live.active_app}${live.active_window ? ` — ${live.active_window}` : ''} (for ${live.in_front_for})`]
        .concat((live.recent || []).map((r) => `${r.app}${r.window ? ` — ${r.window}` : ''} for ${r.seconds}s`));
      return {
        success: true,
        active_app: live.active_app,
        in_front_for: live.in_front_for,
        app_in_front_for: live.app_in_front_for,
        idle_for: live.idle_for,
        user_is_away: live.user_is_away,
        activity: wrapUntrusted('the window in front and recent focus', lines.join('\n'))
      };
    }

    case 'run_crewai': {
      try {
        const prefs = settingsLib.normalize(config);
        const crewaiPath = prefs.crewaiPath || config.crewaiPath;
        if (!crewaiPath || !fs.existsSync(crewaiPath)) {
          return { success: false, error: 'CrewAI project path not configured or not found. Set it in Settings.' };
        }
        const task = String(args.task || '').trim();
        if (!task) return { success: false, error: 'Task description is required' };
        const crew = args.crew ? String(args.crew).trim() : '';
        // Run CrewAI via Python - the user's CrewAI project should have a main entry point
        const pythonCmd = customtools.pythonCmd();
        const script = `
import sys, os, json
sys.path.insert(0, '${crewaiPath.replace(/\\/g, '\\\\')}')
try:
    from crewai import Crew
    # Try to find a crew - look for main.py or crew.py
    main_files = ['main.py', 'crew.py', 'run.py']
    crew_instance = None
    for mf in main_files:
        path = os.path.join('${crewaiPath.replace(/\\/g, '\\\\')}', mf)
        if os.path.exists(path):
            exec(open(path).read(), globals())
            # Look for a Crew instance
            for k, v in globals().items():
                if isinstance(v, Crew):
                    crew_instance = v
                    break
            if crew_instance:
                break
    if not crew_instance:
        # Fallback: try to import and run
        import importlib.util
        spec = importlib.util.spec_from_file_location("crew", os.path.join('${crewaiPath.replace(/\\/g, '\\\\')}', 'main.py'))
        if spec and spec.loader:
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            for k, v in mod.__dict__.items():
                if isinstance(v, Crew):
                    crew_instance = v
                    break
    if crew_instance:
        result = crew_instance.kickoff(inputs={'task': '${task.replace(/'/g, "\\'")}'})
        print(json.dumps({'success': True, 'result': str(result)}))
    else:
        print(json.dumps({'success': False, 'error': 'No Crew instance found in project'}))
except Exception as e:
    print(json.dumps({'success': False, 'error': str(e)}))
`;
        const tmpFile = path.join(os.tmpdir(), `helix_crewai_${Date.now()}.py`);
        fs.writeFileSync(tmpFile, script, 'utf8');
        return new Promise((resolve) => {
          const proc = spawn(pythonCmd, [tmpFile], {
            cwd: crewaiPath,
            timeout: 300000, // 5 min timeout for CrewAI
            windowsHide: true,
            env: { ...process.env, ...customtools.safeEnv() }
          });
          let stdout = '', stderr = '';
          proc.stdout.on('data', (d) => { stdout += d.toString(); });
          proc.stderr.on('data', (d) => { stderr += d.toString(); });
          proc.on('close', (code) => {
            try { fs.unlinkSync(tmpFile); } catch {}
            if (code !== 0 && !stdout) {
              resolve({ success: false, error: `CrewAI failed: ${stderr.slice(-1000)}` });
            } else {
              try {
                const result = JSON.parse(stdout.trim().split('\n').pop() || '{}');
                resolve(result);
              } catch {
                resolve({ success: true, output: stdout.slice(-2000) });
              }
            }
          });
          proc.on('error', (err) => {
            try { fs.unlinkSync(tmpFile); } catch {}
            resolve({ success: false, error: err.message });
          });
        });
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    // ─── Composio Cloud/SaaS Tool Executors ────────────────────
    case 'composio_connect': {
      // Connect a Composio toolkit (OAuth)
      const { toolkit, user_id = 'default' } = args;
      if (!toolkit) return { success: false, error: 'toolkit is required' };
      const url = await composio.getConnectionUrl(user_id, toolkit);
      if (!url.success) return { success: false, error: url.error };
      return { success: true, redirect_url: url.redirect_url, connection_id: url.connection_id, note: `Open this URL to connect ${toolkit}: ${url.redirect_url}` };
    }

    case 'composio_session': {
      // Create/get Composio session with specified toolkits
      const { toolkits = [], user_id = 'default' } = args;
      const session = await composio.createSession(user_id, toolkits);
      if (!session.success) return { success: false, error: session.error };
      return { success: true, session: session.session, toolkits };
    }

    case 'composio_tools': {
      // List available tools in current Composio session
      const { toolkits = [], user_id = 'default' } = args;
      const tools = await composio.getSessionTools(user_id, toolkits);
      if (tools.error) return { success: false, error: tools.error };
      return { success: true, tools: tools.tools, count: tools.tools.length };
    }

    case 'composio_status': {
      // Check connection status for a toolkit
      const { toolkit, user_id = 'default' } = args;
      if (!toolkit) return { success: false, error: 'toolkit is required' };
      const status = await composio.checkConnections(user_id, toolkit);
      return { success: true, connected: status.connected, accounts: status.accounts };
    }

    case 'composio_exec': {
      // Execute a Composio tool by slug
      const { tool_slug, arguments: toolArgs = {}, user_id = 'default' } = args;
      if (!tool_slug) return { success: false, error: 'tool_slug is required' };
      const result = await composio.executeTool(user_id, tool_slug, toolArgs);
      return result;
    }

    default:
      if (typeof name === 'string' && name.startsWith('custom_skill_')) {
        const skillsMod = require('./skills');
        const skillName = name.slice('custom_skill_'.length);
        return skillsMod.run(skillName, args.input || args);
      }
      if (typeof name === 'string' && name.startsWith('custom_')) return customtools.run(name.slice(7), args);
      return { error: `Unknown tool: ${name}` };
  }
}

// ─── Dynamic Composio Tool Loader ────────────────────────────
// Load Composio tools from user session and append to TOOLS array
async function loadComposioTools(userId = 'default', toolkits = []) {
  const toolsResult = await composio.getSessionTools(userId, toolkits);
  if (toolsResult.error || !toolsResult.tools.length) {
    return { success: false, error: toolsResult.error || 'No tools found', added: 0 };
  }

  const helixTools = composio.composioToolsToHelix(toolsResult.tools);
  let added = 0;
  for (const t of helixTools) {
    // Check if already exists
    const exists = TOOLS.some(existing => existing.function.name === t.function.name);
    if (!exists) {
      TOOLS.push(t);
      added++;
    }
  }
  return { success: true, added, total: helixTools.length };
}

module.exports = { TOOLS, executeTool, APP_MAP, loadComposioTools, COMPOSIO_TOOLKITS };
