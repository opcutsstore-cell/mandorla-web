// SPDX-License-Identifier: GPL-3.0-or-later
// Mandorla — Copyright (C) 2026 あにもふ (Animofu)
// AudioWorklet: 音源（WebAssembly か、その JavaScript 版）を 2 つのノードから使う。
//   mandorla-synth  : 弦と胴 → 出力 0 = 直接音（L/R）、出力 1 = ホールへの送り（モノ）
//   mandorla-master : 入力 0 = 直接音、入力 1 = ホール（ConvolverNode）の返り → コンプとリミッター
// 2 つのノードは同じグローバル領域にいるので、1 つの音源を共有する。

let M = null;
const stub = { fd_close: () => 0, fd_seek: () => 0, fd_write: () => 0 };

function boot(opts) {
  if (M) return true;
  try {
    if (opts.asm) M = globalThis.MandorlaAsmFactory();
    else M = new WebAssembly.Instance(new WebAssembly.Module(opts.wasm), { wasi_snapshot_preview1: stub }).exports;
    M._initialize();
    return true;
  } catch (e) {
    M = null;
    return String((e && e.message) || e);
  }
}

const view = (ptr, n) => new Float32Array(M.memory.buffer, ptr, n);

class Synth extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const opts = (o && o.processorOptions) || {};
    const r = boot(opts);
    this.ok = r === true;
    if (!this.ok) { this.port.postMessage({ t: 'fail', err: r }); return; }
    for (const [id, v] of opts.params || []) M.mw_set(id, v);
    M.mw_init(sampleRate);
    this.frames = 0;
    this.port.onmessage = (e) => this.message(e.data);
    this.sendHall(opts.room || 2.2);
    this.port.postMessage({ t: 'ready', asm: !!opts.asm });
  }

  sendHall(room) {
    const n = M.mw_hall_ir(room);
    const L = view(M.mw_hall_ptr(0), n).slice(), R = view(M.mw_hall_ptr(1), n).slice();
    this.port.postMessage({ t: 'hall', L, R }, [L.buffer, R.buffer]);
  }

  message(d) {
    if (!this.ok) return;
    if (d.t === 'p') M.mw_set(d.id, d.v);
    else if (d.t === 'm') M.mw_event(-1, d.b0, d.b1, d.b2, -1);
    else if (d.t === 'seq') {
      // デモ: 時刻は今からのサンプル数。少し先から始める
      const base = M.mw_time() + Math.round(0.08 * sampleRate);
      for (const e of d.ev) M.mw_event(base + e[0], e[1], e[2], e[3], e[4] >= 0 ? base + e[4] : -1);
    } else if (d.t === 'clear') M.mw_clear();
  }

  process(inputs, outputs) {
    if (!this.ok) return true;
    const o = outputs[0], s = outputs[1], n = o[0].length;
    M.mw_render(n);
    o[0].set(view(M.mw_buf(0), n));
    if (o[1]) o[1].set(view(M.mw_buf(1), n));
    if (s && s[0]) s[0].set(view(M.mw_buf(2), n));
    // 画面用の状態（30 回/秒ほど）
    this.frames += n;
    if (this.frames >= sampleRate / 30) {
      this.frames = 0;
      const v = { t: 'v', note: [], fret: [], trem: [], hits: [], players: M.mw_players() };
      for (let c = 0; c < 4; c++) {
        v.note.push(M.mw_vis_note(c)); v.fret.push(M.mw_vis_fret(c));
        v.trem.push(M.mw_vis_trem(c)); v.hits.push(M.mw_vis_hits(c));
      }
      this.port.postMessage(v);
    }
    return true;
  }
}

class Master extends AudioWorkletProcessor {
  process(inputs, outputs) {
    const out = outputs[0];
    if (!M) return true;
    const n = out[0].length, d = inputs[0], h = inputs[1];
    const ml = view(M.mw_buf(3), n), mr = view(M.mw_buf(4), n);
    const hl = view(M.mw_buf(5), n), hr = view(M.mw_buf(6), n);
    if (d && d.length) { ml.set(d[0]); mr.set(d[1] || d[0]); } else { ml.fill(0); mr.fill(0); }
    if (h && h.length) { hl.set(h[0]); hr.set(h[1] || h[0]); } else { hl.fill(0); hr.fill(0); }
    M.mw_master(n);
    out[0].set(view(M.mw_buf(3), n));
    if (out[1]) out[1].set(view(M.mw_buf(4), n));
    return true;
  }
}

registerProcessor('mandorla-synth', Synth);
registerProcessor('mandorla-master', Master);
