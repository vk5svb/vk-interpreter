// Keeps the few things that must survive a restart (who is in the venue, which rooms are muted,
// visitor entry counts) in one small JSON file. Writes are batched and atomic.
import fs from 'fs';
import path from 'path';

export class Store {
  constructor(dir, log = console) {
    this.dir = dir || null; this.file = dir ? path.join(dir, 'state.json') : null; this.log = log; this.timer = null; this.getter = null;
    this.pending = new Map(); this.appendTimer = null; // record lines waiting to be written, per space
  }
  // ---- the record of what was said: one file per space, one JSON line per phrase or translation, only ever added to
  recordFile(code) { return path.join(this.dir, `record-${String(code).replace(/[^a-z0-9.-]/gi, '_')}.jsonl`); }
  append(code, line) {
    if (!this.dir) return;
    if (!this.pending.has(code)) this.pending.set(code, []);
    this.pending.get(code).push(JSON.stringify(line));
    if (!this.appendTimer) { this.appendTimer = setTimeout(() => { this.appendTimer = null; this.flushRecord(); }, 1000); this.appendTimer.unref?.(); }
  }
  flushRecord() {
    for (const [code, lines] of this.pending) {
      if (!lines.length) continue;
      try { fs.mkdirSync(this.dir, { recursive: true }); fs.appendFileSync(this.recordFile(code), lines.join('\n') + '\n'); } catch (err) { this.log.warn?.(`[store] could not save the record: ${err.message}`); }
    }
    this.pending.clear();
  }
  lines(code) {
    if (!this.dir || !fs.existsSync(this.recordFile(code))) return [];
    const out = [];
    try { for (const l of fs.readFileSync(this.recordFile(code), 'utf8').split('\n')) { if (!l) continue; try { out.push(JSON.parse(l)); } catch { /* a line cut short by a crash: skip it */ } } }
    catch (err) { this.log.warn?.(`[store] could not read the record: ${err.message}`); }
    return out;
  }
  rewrite(code, lines) {
    try { const f = this.recordFile(code), tmp = f + '.tmp'; fs.writeFileSync(tmp, lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); fs.renameSync(tmp, f); } catch (err) { this.log.warn?.(`[store] could not tidy the record: ${err.message}`); }
  }
  get enabled() { return !!this.file; }
  load() {
    if (!this.file || !fs.existsSync(this.file)) return null;
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (err) { this.log.warn?.(`[store] could not read ${this.file}: ${err.message}`); return null; }
  }
  /** Asks for a save soon. get() is called at save time so the newest state is written. */
  request(get, delay = 1500) {
    if (!this.file) return; this.getter = get;
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, delay); this.timer.unref?.();
  }
  flush() {
    if (!this.file || !this.getter) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(this.getter())); fs.renameSync(tmp, this.file);
    } catch (err) { this.log.warn?.(`[store] could not save: ${err.message}`); }
  }
  close() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } if (this.appendTimer) { clearTimeout(this.appendTimer); this.appendTimer = null; } this.flush(); this.flushRecord(); }
}
