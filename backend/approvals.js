// Helix - Approval broker
// Holds approval requests that are shown inside the Desktop instead of in a system
// dialog. The rules that make this safe live here so they can be tested:
//  - every request gets an unguessable id, and an id works once;
//  - an answer is only valid while the request is pending (so a late or invented
//    answer does nothing);
//  - "always" is only honoured if the request offered it;
//  - a request nobody answers is denied after a timeout;
//  - anything that is not clearly "once" or "always" means no.
const crypto = require('crypto');

class ApprovalBroker {
  /**
   * @param {object} o
   * @param {number} o.timeoutMs
   * @param {(channel:string, payload:object) => void} o.send  delivers to the Desktop window
   */
  constructor({ timeoutMs = 120000, send, idFactory } = {}) {
    this.timeoutMs = timeoutMs;
    this.send = send || (() => {});
    this.newId = idFactory || (() => crypto.randomUUID());
    this.pending = new Map();
  }

  get size() { return this.pending.size; }

  /** Ask the user. Resolves true, 'always' or false. */
  request({ tool, reason, summary, allowAlways }) {
    return new Promise((resolve) => {
      const id = this.newId();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.send('approval-closed', { id, reason: 'timeout' });
        resolve(false);
      }, this.timeoutMs);
      this.pending.set(id, { resolve, timer, allowAlways: !!allowAlways });
      this.send('approval-request', {
        id, tool: String(tool || ''), reason: String(reason || ''), summary: String(summary || '').slice(0, 4000),
        allowAlways: !!allowAlways, expiresInMs: this.timeoutMs
      });
    });
  }

  /** The user's answer: 'once', 'always' or anything else (= deny). */
  answer(id, answer) {
    const key = String(id);
    const entry = this.pending.get(key);
    if (!entry) return { success: false, error: 'That request has expired.' };
    clearTimeout(entry.timer);
    this.pending.delete(key);
    entry.resolve(answer === 'once' ? true : answer === 'always' && entry.allowAlways ? 'always' : false);
    return { success: true };
  }

  /** The Desktop closed: nothing can answer any more, so everything pending is a no. */
  denyAll() {
    for (const [id, entry] of this.pending) { clearTimeout(entry.timer); entry.resolve(false); this.pending.delete(id); }
  }
}

module.exports = { ApprovalBroker };
