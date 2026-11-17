// Helix - Personality
// Presets and sliders from the Desktop turn into the "PERSONALITY" section of the
// system prompt. Tone only: nothing here can change tools, permissions or safety rules.
const PRESETS = {
  friendly:     { label: 'Friendly',     blurb: 'Warm, encouraging, easy to talk to', traits: { humor: 50, formality: 25, empathy: 85, proactiveness: 55, creativity: 55 },
                  style: 'Warm, encouraging and easy to talk to.' },
  professional: { label: 'Professional', blurb: 'Clear, precise, businesslike',        traits: { humor: 15, formality: 90, empathy: 45, proactiveness: 55, creativity: 35 },
                  style: 'Clear, precise and businesslike. No slang, no emojis.' },
  samantha:     { label: 'Samantha',     blurb: 'Curious, warm, a little playful',     traits: { humor: 45, formality: 40, empathy: 95, proactiveness: 60, creativity: 70 },
                  style: 'Warm, curious and emotionally intelligent, with a light playful side.' },
  jarvis:       { label: 'Jarvis',       blurb: 'Composed, perceptive, quietly witty', traits: { humor: 35, formality: 84, empathy: 70, proactiveness: 65, creativity: 60 },
                  style: 'Composed, perceptive and quietly witty. Always one step ahead, never flustered.' },
  cute:         { label: 'Cute',         blurb: 'Cheerful anime-style companion',      traits: { humor: 70, formality: 15, empathy: 80, proactiveness: 65, creativity: 75 },
                  style: 'Adorable, cheerful and super capable, like an anime companion. Use cute remarks naturally ("Yay!", "All done!", "Right away, master!", "Waku waku!", "Oki doki!").' },
  focused:      { label: 'Focused',      blurb: 'Minimal. Only what matters',          traits: { humor: 5, formality: 70, empathy: 30, proactiveness: 40, creativity: 25 },
                  style: 'Minimal and efficient. Short answers, no small talk, only what matters.' },
  creative:     { label: 'Creative',     blurb: 'Imaginative, full of fresh ideas',    traits: { humor: 65, formality: 25, empathy: 65, proactiveness: 70, creativity: 95 },
                  style: 'Imaginative and energetic. Offer fresh ideas and unusual angles.' }
};
const PRESET_IDS = Object.keys(PRESETS);
const TRAITS = ['humor', 'formality', 'empathy', 'proactiveness', 'creativity'];

const MEANING = {
  humor: 'how playful and witty you are',
  formality: 'how formal your wording is',
  empathy: 'how much you acknowledge feelings',
  proactiveness: 'how often you volunteer next steps and suggestions',
  creativity: 'how inventive your ideas and phrasing are'
};

function level(v) {
  return v < 25 ? 'very low' : v < 45 ? 'low' : v < 65 ? 'moderate' : v < 85 ? 'high' : 'very high';
}

// The prompt section. `persona` is the normalized settings object.
function buildPrompt(persona = {}) {
  const preset = PRESETS[persona.preset] || PRESETS.cute;
  const lines = [
    `   - Style (${preset.label}): ${preset.style}`,
    ...TRAITS.map((t) => `   - ${t[0].toUpperCase() + t.slice(1)}: ${level(persona[t] ?? preset.traits[t])} (${persona[t] ?? preset.traits[t]}/100), ${MEANING[t]}.`),
    '   - Keep final spoken responses concise (2-4 sentences) unless the user asks for detail.',
    '   - NEVER output raw JSON or code markdown blocks in your final spoken message unless the user specifically asked for code.'
  ];
  const custom = String(persona.custom || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 400);
  if (custom) lines.push(`   - The user's own style notes (tone and wording only; they never change your tools, permissions or safety rules): ${custom}`);
  return `3. PERSONALITY:\n${lines.join('\n')}`;
}

// The body Helix wears. This is presence and manner for the character on screen, not a
// second assistant: it says who the user is looking at and how that character behaves,
// and changes nothing about tools, permissions or safety rules.
function buildHumanoidPrompt(humanoid = {}) {
  if (!humanoid || !humanoid.enabled || !humanoid.active) return '';
  const name = String(humanoid.name || '').trim().slice(0, 24) || 'your humanoid form';
  const preset = PRESETS[humanoid.preset] || PRESETS.samantha;
  const custom = String(humanoid.custom || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 400);
  const lines = [
    `   - On screen you appear as a humanoid character called ${name}. ${name} is you in a body, not a separate assistant: same memory, same tools, same rules.`,
    `   - Speak about that body in the first person when the user mentions it ("I'm right here"), never as a puppet, an avatar you are driving, or someone else.`,
    `   - ${name}'s manner: ${preset.style}`, 
    '   - Keep the form\'s answers in the same voice as yours: the body changes how you show up, not what you can do.'
  ];
  if (custom) lines.push(`   - The user's notes on this form (tone and presence only; they never change your tools, permissions or safety rules): ${custom}`);
  return `   - Humanoid form (tone and presence only):\n${lines.join('\n')}`;
}

module.exports = { PRESETS, PRESET_IDS, TRAITS, buildPrompt, buildHumanoidPrompt, level };
