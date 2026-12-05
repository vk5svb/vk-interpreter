// Small fetch helper shared by the engines: timeout, JSON, readable errors (never includes the key).
export async function call(fetchImpl, url, { method = 'GET', headers = {}, body, timeout = 7000, raw = false } = {}) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetchImpl(url, { method, headers, body, signal: ctl.signal });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 300); } catch { /* ignore */ }
      throw new Error(`HTTP ${res.status} ${detail}`.trim());
    }
    return raw ? Buffer.from(await res.arrayBuffer()) : await res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`timed out after ${timeout} ms`);
    throw err;
  } finally { clearTimeout(t); }
}
