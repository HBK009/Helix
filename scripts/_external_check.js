// Verify the two external bridges the README advertises actually exist.
// Claiming an integration that is not installed is exactly the kind of
// overstatement this audit exists to catch.
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = os.homedir();

const claimed = [
  {
    name: 'Open Interpreter',
    path: path.join(home, '.openinterpreter', 'packages', 'standalone', 'releases', '0.0.55-x86_64-pc-windows-msvc', 'bin', 'interpreter.exe'),
  },
  { name: 'CrewAI project', path: path.join(home, 'crewai-projects', 'demo_crew') },
];

let missing = 0;
for (const c of claimed) {
  const ok = fs.existsSync(c.path);
  if (!ok) missing++;
  console.log(`${ok ? 'PRESENT' : 'MISSING'}  ${c.name.padEnd(20)} ${c.path}`);
}

// Does the code actually gate on them being present?
const commands = fs.readFileSync(path.join(__dirname, 'backend', 'commands.js'), 'utf8');
const refsInterpreter = /interpreter/i.test(commands);
const refsCrewai = /crewai/i.test(commands);
console.log('');
console.log('backend/commands.js references interpreter:', refsInterpreter);
console.log('backend/commands.js references crewai:    ', refsCrewai);

console.log('');
if (missing) {
  console.log(`RESULT: ${missing} advertised external tool(s) are NOT installed on this PC.`);
  console.log('The README should describe these as optional, not as working features.');
} else {
  console.log('RESULT: every advertised external tool is present.');
}