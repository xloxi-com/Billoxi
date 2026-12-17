import { inflateSync } from "node:zlib";

function inflatePdf(pdf) {
  const raw = Buffer.from(pdf).toString("latin1");
  let out = raw;
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      out += `\n${inflateSync(Buffer.from(match[1], "latin1")).toString("latin1")}`;
    } catch {
      out += `\n${match[1]}`;
    }
  }
  return out;
}

function parseToUnicodeMap(haystack) {
  const map = new Map();
  for (const block of haystack.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(pair[1].toLowerCase(), hexToText(pair[2]));
    }
  }
  for (const block of haystack.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of block[1].matchAll(
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g,
    )) {
      const start = Number.parseInt(range[1], 16);
      const end = Number.parseInt(range[2], 16);
      const dest = Number.parseInt(range[3], 16);
      const width = range[1].length;
      for (let code = start; code <= end; code += 1) {
        map.set(
          code.toString(16).padStart(width, "0"),
          String.fromCodePoint(dest + (code - start)),
        );
      }
    }
  }
  return map;
}

function hexToText(hex) {
  const clean = hex.replace(/\s+/g, "");
  let text = "";
  for (let i = 0; i < clean.length; i += 4) {
    const unit = clean.slice(i, i + 4);
    if (unit.length < 4) break;
    text += String.fromCharCode(Number.parseInt(unit, 16));
  }
  return text;
}

function decodeHexRun(hex, map) {
  const clean = hex.replace(/\s+/g, "").toLowerCase();
  if (map.size === 0) return hexToText(clean);
  const widths = [...new Set([...map.keys()].map((key) => key.length))].sort(
    (a, b) => b - a,
  );
  let text = "";
  let index = 0;
  while (index < clean.length) {
    let matched = false;
    for (const width of widths) {
      const slice = clean.slice(index, index + width);
      if (slice.length < width) continue;
      if (map.has(slice)) {
        text += map.get(slice);
        index += width;
        matched = true;
        break;
      }
    }
    if (!matched) {
      text += hexToText(clean.slice(index, index + 4));
      index += 4;
    }
  }
  return text;
}

export function extractPdfText(pdf) {
  const haystack = inflatePdf(pdf);
  const map = parseToUnicodeMap(haystack);
  const pieces = [];
  for (const match of haystack.matchAll(/<([0-9A-Fa-f\s]+)>\s*Tj/g)) {
    pieces.push(decodeHexRun(match[1], map));
  }
  for (const match of haystack.matchAll(/\[(.*?)\]\s*TJ/g)) {
    for (const hex of match[1].matchAll(/<([0-9A-Fa-f\s]+)>/g)) {
      pieces.push(decodeHexRun(hex[1], map));
    }
  }
  for (const match of haystack.matchAll(/\((?:\\.|[^\\)])*\)\s*Tj/g)) {
    pieces.push(match[0]);
  }
  return pieces.join("\n");
}
