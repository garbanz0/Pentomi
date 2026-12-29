var PentomiDial = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // <stdin>
  var stdin_exports = {};
  __export(stdin_exports, {
    STEP: () => STEP,
    engrave: () => engrave,
    startTurn: () => startTurn
  });

  // packages/vite-plugin/src/client/engraving.ts
  var turn = 2 * Math.PI;
  var mint = "#a2ffce";
  function arc(c, radius, color, width = 1, start = 0, end = turn) {
    c.beginPath();
    c.arc(0, 0, radius, start, end);
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
  }
  function stroke(c, color, width, ...points) {
    c.beginPath();
    c.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  }
  function flare(c, x, y, size) {
    c.save();
    c.translate(x, y);
    c.scale(size, size);
    const light = c.createRadialGradient(0, 0, 0, 0, 0, 24);
    light.addColorStop(0, "#edfff3");
    light.addColorStop(0.12, "#61ffb5ce");
    light.addColorStop(0.48, "#04e07851");
    light.addColorStop(1, "#00ff8700");
    c.fillStyle = light;
    c.fillRect(-24, -24, 48, 48);
    stroke(c, mint, 1.25, -15, 0, 15, 0);
    stroke(c, mint, 1, 0, -7, 0, 7);
    c.restore();
  }
  function randomSequence() {
    let seed = 45;
    return () => {
      seed = Math.imul(1664525, seed) + 1013904223 >>> 0;
      return seed / 2 ** 32;
    };
  }
  function outerRing(c, r) {
    const random = randomSequence();
    const divisions = 5 * Math.round(r / 12);
    arc(c, r, "#42fba5ad", 0.8);
    arc(c, r - 4, "#45ffa991", 0.8);
    arc(c, r - 17, "#78ffbee0", 1.25);
    arc(c, r - 20, "#38e485bf", 0.65);
    for (let i = 0; i < divisions; i++) {
      const major = i % (divisions / 5) === 0;
      for (let t = 0; t < 4; t++) {
        const strong = t === 0;
        const length = strong ? major ? 11 : 6 : 2 + random() * 1.6;
        stroke(c, strong ? mint : "#4effaf99", strong ? 1.2 : 0.7, 0, -r, 0, -r - length);
        c.rotate(turn / (divisions * 4));
      }
      c.save();
      c.translate(0, -r + 10.5);
      if (major) {
        stroke(c, mint, 1.1, -6, 0, 0, -5, 6, 0, 0, 5, -6, 0);
        stroke(c, mint, 1, -2, 0, 2, 0);
        flare(c, 0, -10, 0.74);
      } else {
        c.scale(random() < 0.5 ? -1 : 1, random() < 0.5 ? -1 : 1);
        stroke(c, "#86ffbcd4", 1.1, -3, 3.5, -3, -3.5, 3, 2.8, 3, -3);
        if (random() < 0.5) stroke(c, "#88ffcede", 0.9, -4, 3, 4, -2);
        else stroke(c, "#88ffcede", 0.9, 0, -3, 0, 3);
      }
      c.restore();
    }
  }
  function lattice(c, inner, outer) {
    const mid = (outer + inner) / 2;
    const count = outer > 145 ? 20 : 10;
    const step = turn / count;
    const x = Math.sin(step / 2) * outer;
    const y = Math.cos(step / 2) * outer;
    arc(c, mid, "#5bfdac73", 0.65);
    for (let i = 0; i < count; i++) {
      stroke(c, "#74ffc9da", 0.95, -x, -y, 0, -inner, x, -y);
      stroke(c, "#3eef9199", 0.85, -x, -y + 5, 0, -inner - 6, x, -y + 5);
      stroke(c, "#89ffd379", 0.7, -x, -mid, 0, -outer, x, -mid);
      stroke(c, "#6bffb8d4", 0.95, 0, -outer, -7, -mid, 0, -inner, 7, -mid, 0, -outer);
      stroke(c, "#adffcb", 0.9, 0, -mid - 4, -2, -mid, 0, -mid + 4, 2, -mid, 0, -mid - 4);
      arc(c, outer - 3, mint, 0.95, -Math.PI / 2 + 0.025, -Math.PI / 2 + step * 0.4);
      if (i % (count / 5) === 0) flare(c, 0, -outer + 2, 0.8);
      c.rotate(step);
    }
  }
  function innerRing(c, r) {
    arc(c, r, "#39ed8791", 1);
    arc(c, r + 3, "#afffd9", 1.5);
    arc(c, r + 6, "#5bffadbf", 0.7);
    arc(c, r + 11, "#62ffbfde", 1);
    const ticks = 5 * Math.round(r / 4);
    for (let i = 0; i < ticks; i++) {
      stroke(c, "#63ffb7da", 0.85, 0, -r - 10, 0, -r - (i % 5 ? 8 : 4));
      c.rotate(turn / ticks);
    }
    for (let i = 0; i < 5; i++) {
      arc(c, r - 2, "#42ffb3bd", 1.3, 0.05, 0.64);
      arc(c, r + 13, "#73ffce", 0.75, 0.5, 1.16);
      flare(c, 0, -r - 3, 0.86);
      c.rotate(turn / 5);
    }
  }
  function engrave(radius, bandWidth, size, pixels) {
    const inner = radius - bandWidth;
    function plate(paint) {
      const layer = document.createElement("canvas");
      layer.width = layer.height = pixels;
      const c = layer.getContext("2d");
      c.setTransform(pixels / size, 0, 0, pixels / size, pixels / 2, pixels / 2);
      c.lineCap = "round";
      c.lineJoin = "round";
      paint(c);
      return layer;
    }
    const aura = plate((c) => {
      const light = c.createRadialGradient(0, 0, inner - 18, 0, 0, radius + 23);
      light.addColorStop(0, "#09db7400");
      light.addColorStop(0.18, "#08ed885c");
      light.addColorStop(0.36, "#079a6338");
      light.addColorStop(0.71, "#0de88241");
      light.addColorStop(1, "#00db7c00");
      c.fillStyle = light;
      c.fillRect(-size / 2, -size / 2, size, size);
      const random = randomSequence();
      for (let i = 0; i < radius * 2; i++) {
        const angle = random() * turn;
        const length = inner - 12 + random() * (radius - inner + 36);
        const d = random() ** 3 * 1.6 + 0.3;
        const x = Math.sin(angle) * length;
        const y = Math.cos(angle) * length;
        c.fillStyle = "#71ffbeaa";
        c.fillRect(x, y, d, d);
        if (random() > 0.96) flare(c, x, y, d / 5);
      }
    });
    return {
      aura,
      wheel: plate((c) => outerRing(c, radius)),
      middle: plate((c) => lattice(c, inner + 12, radius - 20)),
      bezel: plate((c) => innerRing(c, inner))
    };
  }

  // packages/vite-plugin/src/client/turn.ts
  var STEP = Math.PI / 9;
  function startTurn(cx, cy, radius, x, y, index, last) {
    let px = x - cx;
    let py = y - cy;
    let position = index;
    return (x2, y2) => {
      const nx = x2 - cx;
      const ny = y2 - cy;
      const dx = nx - px;
      const dy = ny - py;
      if (!dx && !dy) return { index, position };
      const t = Math.max(0, Math.min(1, -(px * dx + py * dy) / (dx * dx + dy * dy)));
      if (Math.hypot(px + t * dx, py + t * dy) >= radius * 0.28) {
        const angle = Math.atan2(px * ny - py * nx, px * nx + py * ny);
        position = Math.max(0, Math.min(last, position + angle / STEP));
        const margin = 0.08;
        const distance = position - index;
        if (Math.abs(distance) > 0.5 + margin) {
          index = Math.round(position - Math.sign(distance) * margin);
        }
      }
      px = nx;
      py = ny;
      return { index, position };
    };
  }
  return __toCommonJS(stdin_exports);
})();
