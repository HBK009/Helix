// Helix - Vision Pipeline
// Takes a screenshot and sends it to a vision-capable provider. When that fails
// or there is no key, local OCR is the fallback so the screen is still readable
// without the cloud.
const fs = require('fs');
const path = require('path');
const { visionCompletion } = require('./providers');
const ocr = require('./ocr');

const DEFAULT_VISION_QUESTION = (
  'What do you see on this screen? Describe any windows, text, or UI elements visible.'
);

async function analyzeScreenshot(filePath, question, config) {
  question = question || DEFAULT_VISION_QUESTION;
  config = config || {};
  // Use real-file screenshot-desktop capture only for the one-shot path.
  const ocrResult = await ocr.recognize(filePath);

  // The user asked something specific ("what error is this?"). Reading the text out is not
  // an answer to that, so ask the vision model when there is one, and give it the text we
  // already recognised as a hint. Only the default "describe the screen" keeps the cheap path.
  if (question !== DEFAULT_VISION_QUESTION && config.useLocalLlm !== true && (await canUseVision(config))) {
    const hint = ocrResult.ok && ocrResult.lines.length
      ? `\n\nText already recognised on the screen (may be incomplete):\n${ocrResult.lines.slice(0, 30).map((l) => l.trim()).join('\n')}`
      : '';
    try {
      const answer = await visionCompletion(fs.readFileSync(filePath).toString('base64'), question + hint, { maxTokens: 512, config });
      if (answer && answer.content) return answer.content;
    } catch (err) { /* fall through to the text we have */ }
  }

  if (ocrResult.ok && ocrResult.lines.length) {
    const hasText = ocrResult.lines.some((l) => l.trim().length >= 3);
    const linesText = `OCR recognized ${ocrResult.lines.length} lines on the screen.\n` +
      ocrResult.lines.slice(0, 20).map((l) => '• ' + l.trim()).join('\n');
    if (hasText) {
      return linesText + '\n\nThe screen contains visible text. OCR cannot recognize images or shapes.';
    }
    return linesText + '\n\nOCR found no readable text on the screen.';
  }

  // OCR found nothing useful; fall back to the cloud provider if one is
  // set and the user asked a question that implies a real visual ask.
  if (config.useLocalLlm !== true && (await canUseVision(config))) {
    const base64Image = fs.readFileSync(filePath).toString('base64');
    const result = await visionCompletion(base64Image, question, { maxTokens: 512, config });
    return result.content || 'Nothing useful from the vision provider.';
  }

  return 'The screen could not be read: no cloud vision key is set, or every provider was unavailable, and local OCR found no readable text.';
}

// True when at least one provider can read images and has a key. (describePlan returns
// { ready, skipped }. This used to read a `chosen` field that does not exist, so it threw
// every time and the cloud fallback below could never run. It also refused to use vision
// whenever ANY provider was missing a key, instead of when none was usable.)
async function canUseVision(config) {
  const { ready } = require('./providers').describePlan(config, { vision: true });
  return ready.length > 0;
}

// Take a screenshot and analyze it in one step.
async function screenshotAndAnalyze(question, config) {
  const filePath = path.join(require('os').tmpdir(), `helix-vision-${Date.now()}.png`);
  try {
    await require('./screen').screenshotDesktopFile(filePath);
    return await analyzeScreenshot(filePath, question, config);
  } finally {
    try { fs.unlinkSync(filePath); } catch { /* temp file already gone */ }
  }
}

async function analyzeImage(filePath, question, config) {
  if (!fs.existsSync(filePath)) throw new Error(`Image not found: ${filePath}`);
  return analyzeScreenshot(filePath, question || 'Describe this image.', config);
}

// A photo (for example from the camera) is not a screen full of text, so the vision
// model comes first. Text recognition is only the fallback when no vision key is set.
async function describeImage(filePath, question, config) {
  if (!fs.existsSync(filePath)) throw new Error(`Image not found: ${filePath}`);
  config = config || {};
  question = question || 'Describe what you see in this image.';
  if (config.useLocalLlm !== true && (await canUseVision(config))) {
    const base64Image = fs.readFileSync(filePath).toString('base64');
    const result = await visionCompletion(base64Image, question, { maxTokens: 512, config });
    if (result && result.content) return result.content;
  }
  const ocrResult = await ocr.recognize(filePath);
  if (ocrResult.ok && ocrResult.lines.some((l) => l.trim().length >= 3)) {
    return 'No vision model is available, so this is only the text I could read in the picture:\n' + ocrResult.lines.slice(0, 20).map((l) => '• ' + l.trim()).join('\n');
  }
  return 'I could not look at that picture: no vision model is available (add an API key) and no text was readable.';
}

module.exports = { analyzeScreenshot, screenshotAndAnalyze, analyzeImage, describeImage };
