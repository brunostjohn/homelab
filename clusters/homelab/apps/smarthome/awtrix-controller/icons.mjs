// Zero-dependency GIF89a animated 8x8 pixel-art icon synthesizer for AWTRIX 3.
// Every icon is defined declaratively as 8x8 character grids + hex RGB palette,
// compiled to tiny (<1 KiB) valid GIF89a buffers and uploaded to /ICONS/<name>.gif.

function hexToRgb(hex) {
  const clean = hex.replace(/^#/, "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

// Standard GIF89a LZW encoder (variable code size, LSB-first bit packing)
function lzwEncode(indices, minCodeSize) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  let dict = new Map();

  function resetDict() {
    dict = new Map();
    for (let i = 0; i < clearCode; i++) {
      dict.set(String(i), i);
    }
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  }

  const outBytes = [];
  let bitBuf = 0;
  let bitCount = 0;

  function emit(code) {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      outBytes.push(bitBuf & 0xff);
      bitBuf >>= 8;
      bitCount -= 8;
    }
  }

  resetDict();
  emit(clearCode);

  if (indices.length > 0) {
    let prefix = String(indices[0]);
    for (let i = 1; i < indices.length; i++) {
      const k = String(indices[i]);
      const combined = `${prefix},${k}`;
      if (dict.has(combined)) {
        prefix = combined;
      } else {
        emit(dict.get(prefix));
        if (nextCode < 4096) {
          dict.set(combined, nextCode++);
          if (nextCode > (1 << codeSize) && codeSize < 12) {
            codeSize++;
          }
        } else {
          emit(clearCode);
          resetDict();
        }
        prefix = k;
      }
    }
    emit(dict.get(prefix));
  }

  emit(eoiCode);
  if (bitCount > 0) {
    outBytes.push(bitBuf & 0xff);
  }

  // Split into GIF sub-blocks (max 255 bytes each) + zero terminator
  const blocks = [];
  for (let i = 0; i < outBytes.length; i += 255) {
    const chunk = outBytes.slice(i, i + 255);
    blocks.push(chunk.length, ...chunk);
  }
  blocks.push(0x00);
  return Buffer.from(blocks);
}

/**
 * Encodes an 8x8 multi-frame sprite into an animated GIF89a Buffer.
 * @param {{ palette: Record<string, string>, frames: string[][], delayMs?: number }} spec
 * @returns {Buffer}
 */
export function encodeAnimatedGif8x8(spec) {
  const width = 8;
  const height = 8;
  const delayCs = Math.max(2, Math.round((spec.delayMs ?? 250) / 10));

  // Index 0 is always pure black (#000000) for clean off-LED background on WS2812 matrix
  const colorMap = new Map([[".", 0]]);
  const colors = [[0, 0, 0]];
  for (const [sym, hex] of Object.entries(spec.palette)) {
    if (sym === ".") continue;
    colorMap.set(sym, colors.length);
    colors.push(hexToRgb(hex));
  }

  // Global Color Table size must be a power of 2 (min 4 entries -> minCodeSize 2)
  let colorBits = 2;
  while ((1 << colorBits) < colors.length && colorBits < 8) {
    colorBits++;
  }
  const tableSize = 1 << colorBits;
  const gct = Buffer.alloc(tableSize * 3);
  for (let i = 0; i < colors.length; i++) {
    gct[i * 3] = colors[i][0];
    gct[i * 3 + 1] = colors[i][1];
    gct[i * 3 + 2] = colors[i][2];
  }

  const parts = [];

  // Header
  parts.push(Buffer.from("GIF89a", "ascii"));

  // Logical Screen Descriptor (7 bytes)
  const lsd = Buffer.alloc(7);
  lsd.writeUInt16LE(width, 0);
  lsd.writeUInt16LE(height, 2);
  // Global Color Table Flag (0x80) | Color Resolution (7<<4) | Size of GCT (colorBits - 1)
  lsd[4] = 0x80 | (7 << 4) | (colorBits - 1);
  lsd[5] = 0; // Background color index
  lsd[6] = 0; // Pixel aspect ratio
  parts.push(lsd);

  // Global Color Table
  parts.push(gct);

  // NETSCAPE2.0 Application Extension for infinite looping (if animated)
  if (spec.frames.length > 1) {
    parts.push(
      Buffer.from([
        0x21, 0xff, 0x0b,
        ...Buffer.from("NETSCAPE2.0", "ascii"),
        0x03, 0x01, 0x00, 0x00, // loop forever (0)
        0x00,
      ]),
    );
  }

  const minCodeSize = Math.max(2, colorBits);

  for (const frame of spec.frames) {
    if (frame.length !== height) {
      throw new Error(`Expected ${height} rows in 8x8 frame, got ${frame.length}`);
    }
    const indices = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      const row = frame[y];
      if (row.length !== width) {
        throw new Error(`Expected ${width} cols in row ${y}, got ${row.length}`);
      }
      for (let x = 0; x < width; x++) {
        const idx = colorMap.get(row[x]);
        indices[y * width + x] = idx !== undefined ? idx : 0;
      }
    }

    // Graphic Control Extension (8 bytes)
    const gce = Buffer.alloc(8);
    gce[0] = 0x21;
    gce[1] = 0xf9;
    gce[2] = 0x04;
    gce[3] = 0x04; // disposal method 1 (do not dispose; full opaque 8x8 overwrite avoids flicker)
    gce.writeUInt16LE(delayCs, 4);
    gce[6] = 0x00;
    gce[7] = 0x00;
    parts.push(gce);

    // Image Descriptor (10 bytes)
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c;
    desc.writeUInt16LE(0, 1);
    desc.writeUInt16LE(0, 3);
    desc.writeUInt16LE(width, 5);
    desc.writeUInt16LE(height, 7);
    desc[9] = 0x00; // no local color table, not interlaced
    parts.push(desc);

    // Image Data
    parts.push(Buffer.from([minCodeSize]));
    parts.push(lzwEncode(indices, minCodeSize));
  }

  // Trailer
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

export const ICON_SPECS = {
  // 1. Zefir — blinking white cat with pink nose & cyan eyes + ear twitch
  zefir_cat: {
    delayMs: 320,
    palette: { w: "#f8fafc", p: "#f472b6", c: "#38bdf8", d: "#94a3b8" },
    frames: [
      [
        ".w....w.",
        ".ww..ww.",
        "wwwwwwww",
        "wcwwwwcw",
        "wwwppwww",
        "wwwwwwww",
        ".wddddw.",
        "..wwww..",
      ],
      [
        ".w....w.",
        ".ww..ww.",
        "wwwwwwww",
        "wcwwwwcw",
        "wwwppwww",
        "wwwwwwww",
        ".wddddw.",
        "..wwww..",
      ],
      [
        "w......w",
        ".ww..ww.",
        "wwwwwwww",
        "wdwwwwdw",
        "wwwppwww",
        "wwwwwwww",
        ".wddddw.",
        "..wwww..",
      ],
      [
        ".w....w.",
        ".ww..ww.",
        "wwwwwwww",
        "wcwwwwcw",
        "wwwppwww",
        "wwwwwwww",
        ".wddddw.",
        "..wwww..",
      ],
    ],
  },

  // 2. Bambu Lab X1C — sweeping orange hotend building a green print layer by layer
  bambu_x1c: {
    delayMs: 240,
    palette: { s: "#94a3b8", o: "#fb923c", y: "#facc15", g: "#22c55e", l: "#4ade80" },
    frames: [
      [
        "ssssssss",
        "so......",
        "sy.....s",
        "s......s",
        "s......s",
        "s......s",
        "sggggggs",
        "ssssssss",
      ],
      [
        "ssssssss",
        "s..oo..s",
        "s...y..s",
        "s......s",
        "s......s",
        "s.gggg.s",
        "sggggggs",
        "ssssssss",
      ],
      [
        "ssssssss",
        "s....oos",
        "s....y.s",
        "s......s",
        "s..ll..s",
        "s.gggg.s",
        "sggggggs",
        "ssssssss",
      ],
      [
        "ssssssss",
        "s..oo..s",
        "s..y...s",
        "s..ll..s",
        "s.llll.s",
        "s.gggg.s",
        "sggggggs",
        "ssssssss",
      ],
      [
        "ssssssss",
        "s.oo...s",
        "s..y...s",
        "s...l..s",
        "s..ll..s",
        "s.gggg.s",
        "sggggggs",
        "ssssssss",
      ],
      [
        "ssssssss",
        "s..oo..s",
        "s..y...s",
        "s..ll..s",
        "s.llll.s",
        "sggggggs",
        "sggggggs",
        "ssssssss",
      ],
    ],
  },

  // 3. Weather: Sunny (twinkling golden sun rays)
  wx_sun: {
    delayMs: 380,
    palette: { y: "#facc15", o: "#f97316", w: "#fef08a" },
    frames: [
      [
        "...o....",
        ".y.o.y..",
        "..yyyy..",
        "ooywwyoo",
        "..ywwy..",
        "..yyyy..",
        ".y.o.y..",
        "...o....",
      ],
      [
        "...y....",
        ".o.y.o..",
        "..oyyo..",
        "yyowwoyy",
        "..ywwy..",
        "..oyyo..",
        ".o.y.o..",
        "...y....",
      ],
    ],
  },

  // 4. Weather: Cloudy / Partly cloudy (drifting cloud + sun peek)
  wx_cloud: {
    delayMs: 420,
    palette: { y: "#facc15", w: "#e2e8f0", s: "#94a3b8" },
    frames: [
      [
        "..yy....",
        ".yyyy...",
        "..yyww..",
        ".wwwwww.",
        "wwwwwwww",
        ".ssssss.",
        "........",
        "........",
      ],
      [
        ".yy.....",
        "yyyy....",
        ".yywww..",
        "wwwwwww.",
        "wwwwwwww",
        "sssssss.",
        "........",
        "........",
      ],
    ],
  },

  // 5. Weather: Rainy (cloud + falling animated blue drops)
  wx_rain: {
    delayMs: 220,
    palette: { w: "#cbd5e1", s: "#64748b", b: "#38bdf8", d: "#0284c7" },
    frames: [
      [
        "..wwww..",
        ".wwwwww.",
        "wwwwwwww",
        ".ssssss.",
        "..b..b..",
        ".d..d...",
        "....b...",
        "..d.....",
      ],
      [
        "..wwww..",
        ".wwwwww.",
        "wwwwwwww",
        ".ssssss.",
        "....b...",
        "..b..b..",
        ".d..d...",
        "....b...",
      ],
      [
        "..wwww..",
        ".wwwwww.",
        "wwwwwwww",
        ".ssssss.",
        ".b...d..",
        "....b...",
        "..b..b..",
        ".d..d...",
      ],
    ],
  },

  // 6. Weather: Storm / Lightning
  wx_storm: {
    delayMs: 240,
    palette: { s: "#64748b", d: "#334155", y: "#facc15", w: "#fef9c3" },
    frames: [
      [
        "..ssss..",
        ".ssssss.",
        "dddddddd",
        "...yy...",
        "..yw....",
        "...yy...",
        "..y.....",
        "........",
      ],
      [
        "..ssss..",
        ".ssssss.",
        "dddddddd",
        "........",
        "........",
        "........",
        "........",
        "........",
      ],
      [
        "..ssss..",
        ".ssssss.",
        "dddddddd",
        "...ww...",
        "..wy....",
        "...ww...",
        "..y.....",
        ".y......",
      ],
    ],
  },

  // 7. Weather: Night / Ember Crescent Moon (zero harsh blue for eye-safe nights)
  ember_moon: {
    delayMs: 700,
    palette: { r: "#dc2626", o: "#ea580c", d: "#7f1d1d" },
    frames: [
      [
        "...oo...",
        "..oo....",
        ".oo...d.",
        ".oo.....",
        ".oo..r..",
        "..oo....",
        "...ooo..",
        "........",
      ],
      [
        "...oo...",
        "..oo....",
        ".oo.....",
        ".oo...r.",
        ".oo.....",
        "..oo.d..",
        "...ooo..",
        "........",
      ],
    ],
  },

  // 8. Multi-Room Now Playing — smooth 4-bar bouncing neon equalizer
  music_eq: {
    delayMs: 160,
    palette: { c: "#38bdf8", p: "#a855f7", m: "#f472b6", b: "#60a5fa" },
    frames: [
      [
        "......m.",
        "..c...m.",
        "..c...m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
      ],
      [
        "........",
        "p...b...",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
      ],
      [
        "....b...",
        "....b...",
        "p...b...",
        "p.c.b...",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
      ],
      [
        "..c.....",
        "..c...m.",
        "..c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
        "p.c.b.m.",
      ],
    ],
  },

  // 9. Minecraft grass block with emerald XP shimmer
  mc_block: {
    delayMs: 360,
    palette: { g: "#22c55e", l: "#4ade80", b: "#92400e", d: "#78350f", s: "#d97706", e: "#bef264" },
    frames: [
      [
        "gllggllg",
        "gggggggg",
        "gglgglgg",
        "gbggggbg",
        "dbbbssbd",
        "bbdbbbdb",
        "dbsbdbbd",
        "dddddddd",
      ],
      [
        "gllegglg",
        "gggegggg",
        "gglgglgg",
        "gbggggbg",
        "dbbbssbd",
        "bbdbbbdb",
        "dbsbdbbd",
        "dddddddd",
      ],
    ],
  },

  // 10. Palworld Pal Sphere with pulsing cyan core
  pal_sphere: {
    delayMs: 320,
    palette: { b: "#2563eb", c: "#38bdf8", w: "#f8fafc", d: "#1e293b", l: "#7dd3fc" },
    frames: [
      [
        "..bbbb..",
        ".bbbbbb.",
        "bbccccbb",
        "dddllldd",
        "dddccddd",
        "wwwwwwww",
        ".wwwwww.",
        "..wwww..",
      ],
      [
        "..bbbb..",
        ".bbbbbb.",
        "bbccccbb",
        "dddwwddd",
        "dddllldd",
        "wwwwwwww",
        ".wwwwww.",
        "..wwww..",
      ],
    ],
  },

  // 11. AI / Bazel Build Farm Pulse — spinning cyber gear / neural core
  ai_farm: {
    delayMs: 200,
    palette: { c: "#38bdf8", a: "#f59e0b", p: "#c084fc", w: "#f8fafc" },
    frames: [
      [
        "...cc...",
        ".a.cc.a.",
        "..cccc..",
        "cccwwccc",
        "cccwwccc",
        "..cccc..",
        ".a.cc.a.",
        "...cc...",
      ],
      [
        ".p....p.",
        "..cccc..",
        ".ccwwcc.",
        "a.cwwc.a",
        "a.cwwc.a",
        ".ccwwcc.",
        "..cccc..",
        ".p....p.",
      ],
    ],
  },

  // 12. Fiber WAN Speedometer — streaming green ↓ / cyan ↑ arrows
  wan_net: {
    delayMs: 200,
    palette: { g: "#22c55e", l: "#4ade80", c: "#38bdf8", b: "#0284c7" },
    frames: [
      [
        ".g...c..",
        ".g..ccc.",
        ".g.ccbcc",
        ".l...c..",
        "ggg..c..",
        ".g...c..",
        ".....b..",
        "........",
      ],
      [
        ".....b..",
        ".g...c..",
        ".g..ccc.",
        ".l.ccbcc",
        ".l...c..",
        "lll..c..",
        ".l......",
        "........",
      ],
      [
        ".g...c..",
        ".l..ccc.",
        ".l.ccbcc",
        ".l...c..",
        "lll..b..",
        ".l......",
        ".g...c..",
        "........",
      ],
    ],
  },

  // 13. Seerr Available — purple/gold sparkling movie star
  seerr_pop: {
    delayMs: 280,
    palette: { p: "#a855f7", m: "#c084fc", y: "#facc15", w: "#fef9c3" },
    frames: [
      [
        "...yy...",
        "...yy...",
        ".p.yw.p.",
        "ppyyyypp",
        ".ppyppp.",
        "..pmmp..",
        ".p....p.",
        "........",
      ],
      [
        "...ww...",
        "..yyyy..",
        ".m.yy.m.",
        "mmywwymm",
        ".mmyymm.",
        "..pppp..",
        "........",
        "........",
      ],
    ],
  },
};

let cachedGifs = null;

export function getAllIcons() {
  if (!cachedGifs) {
    cachedGifs = {};
    for (const [name, spec] of Object.entries(ICON_SPECS)) {
      cachedGifs[name] = encodeAnimatedGif8x8(spec);
    }
  }
  return cachedGifs;
}
