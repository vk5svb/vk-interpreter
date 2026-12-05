// Offline test engine: no network. Marks the text with the target language so fan-out is easy to see.
export function mockTranslate({ delay = 0, fail = () => false } = {}) {
  const calls = [];
  return {
    name: 'mock', calls,
    async init() { return 0; },
    supports: () => true,
    async translate(text, src, tgt) {
      calls.push({ text, src: src.id, tgt: tgt.id });
      if (delay) await new Promise((r) => setTimeout(r, delay));
      if (fail(src, tgt)) throw new Error('mock failure');
      return `[${tgt.id}] ${text}`;
    },
  };
}
