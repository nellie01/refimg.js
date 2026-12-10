(() => {
  "use strict";
  if (typeof window.RochePlugin?.register !== "function") return;

  const lumaWeights = [0.2126, 0.7152, 0.0722];

  function linearize(value) {
    const channel = value / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  }

  function encodeSrgb(linear) {
    return 255 * (linear <= 0.0031308
      ? linear * 12.92
      : 1.055 * linear ** (1 / 2.4) - 0.055);
  }

  function luminance(linearRgb) {
    return linearRgb.reduce((sum, channel, index) => sum + channel * lumaWeights[index], 0);
  }

  function blendedLuminance(fill, wall, opacity) {
    return luminance(fill.map((channel, index) =>
      linearize(channel * opacity + wall[index] * (1 - opacity)),
    ));
  }

  function lightWallpaperPalette(wallpaperRgb, wallBrightness, darkestWall) {
    const wallGray = encodeSrgb(wallBrightness);
    const gray = 176 + 0.33 * (wallGray - encodeSrgb(0.70));
    const offsets = [-3, 3, 13];
    const rgb = wallpaperRgb.map((channel, index) =>
      Math.round(gray + offsets[index] + 0.40 * (channel - wallGray)),
    );

    // Keep near-white wallpaper legible through the glass while separating the
    // silhouette from the background and protecting black text over dark objects.
    let opacity = 0.58;
    for (let percent = 58; percent <= 76; percent++) {
      opacity = percent / 100;
      const textContrast = (blendedLuminance(rgb, darkestWall, opacity) + 0.05) / 0.05;
      const bubbleContrast = (wallBrightness + 0.05) /
        (blendedLuminance(rgb, wallpaperRgb, opacity) + 0.05);
      if (textContrast >= 4.5 && bubbleContrast >= 1.38) break;
    }
    return { rgb, opacity, foreground: "#000" };
  }

  function wallpaperPalette(pixels) {
    const total = [0, 0, 0];
    let weight = 0;
    let darkestWall = [255, 255, 255];
    let darkestBrightness = 1;
    for (let index = 0; index + 3 < pixels.length; index += 4) {
      const alpha = pixels[index + 3] / 255;
      if (alpha === 0) continue;

      const pixel = [pixels[index], pixels[index + 1], pixels[index + 2]];
      const linear = pixel.map(linearize);
      const brightness = luminance(linear);
      if (brightness < darkestBrightness) {
        darkestBrightness = brightness;
        darkestWall = pixel;
      }
      for (let channel = 0; channel < total.length; channel++) {
        total[channel] += linear[channel] * alpha;
      }
      weight += alpha;
    }
    if (weight === 0) return null;

    const sample = total.map(channel => channel / weight);
    const wallpaperRgb = sample.map(encodeSrgb);
    const wallBrightness = luminance(sample);
    let palette;
    if (wallBrightness >= 0.70) {
      palette = lightWallpaperPalette(wallpaperRgb, wallBrightness, darkestWall);
    } else {
      const rgb = wallpaperRgb.map(channel => Math.round(6 + 0.18 * channel));
      const opacity = Math.max(0.60, Math.ceil(100 * (255 - 117) / (255 - Math.max(...rgb))) / 100);
      palette = { rgb, opacity, foreground: "#fff" };
    }
    return {
      background: `rgba(${palette.rgb.join(", ")}, ${palette.opacity})`,
      foreground: palette.foreground,
    };
  }

  const pluginId = "roche-char-wallpaper-palette";
  const version = "1.3.6";
  const runtimeKey = Symbol.for("roche.char-wallpaper.runtime");
  const broadcastKey = pluginId + ".enabled";
  const paletteAttribute = "data-roche-adaptive-char-palette";
  const backgroundVariable = "--roche-adaptive-char-background";
  const foregroundVariable = "--roche-adaptive-char-foreground";
  const roomSelector = ".chat-viewport-root";
  const wallpaperHint = /wallpaper|(?:^|[\s_-])(?:background|bg|backdrop)(?:$|[\s_-])/i;
  const excludedLayer = ".chat-message-row, .chat-message-content, .chat-header, .legacy-bottom-bar";
  const originalReceived = ".chat-bubble--text.chat-bubble--received > .message-text";
  const translationSpan =
    ":has(> span:first-child > .translation-block):not(:has(strong,em,code,b,i,u,s,del,br)) > span:first-child";
  const chatScope = roomSelector + "[" + paletteAttribute + "] ";
  const css = [
    chatScope + originalReceived + " { color: var(" + foregroundVariable + ") !important; }",
    chatScope + originalReceived + "::before,",
    chatScope + originalReceived + "::after,",
    chatScope + originalReceived + translationSpan + "::before,",
    chatScope + originalReceived + translationSpan + "::after {",
    "  background: var(" + backgroundVariable + ") !important;",
    "}",
  ].join("\n");

  function isWallpaperLayer(element) {
    return element.hasAttribute("data-wallpaper") ||
      wallpaperHint.test((element.getAttribute("class") || "") + " " + element.id);
  }

  function coversRoom(element, roomBox) {
    const box = element.getBoundingClientRect();
    const width = Math.min(box.right, roomBox.right) - Math.max(box.left, roomBox.left);
    const height = Math.min(box.bottom, roomBox.bottom) - Math.max(box.top, roomBox.top);
    return width >= roomBox.width * 0.75 && height >= roomBox.height * 0.75;
  }

  function safeImageUrl(value) {
    if (!value) return null;
    try {
      const url = new URL(value, document.baseURI);
      if (url.protocol === "data:") return /^data:image\//i.test(url.href) ? url.href : null;
      if (["http:", "https:", "blob:"].includes(url.protocol)) return url.href;
    } catch {
      return null;
    }
    return null;
  }

  function firstBackgroundUrl(value) {
    const match = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/i.exec(value || "");
    return match ? safeImageUrl(match[1] ?? match[2] ?? match[3]) : null;
  }

  function readWallpaper(room) {
    const roomBox = room.getBoundingClientRect();
    const scroll = room.querySelector(".chat-scroll-area");
    const candidates = new Map([[room, 100]]);
    if (scroll) candidates.set(scroll, 95);

    // Wallpaper may be an inline background or a cover layer under the messages.
    for (const layer of room.querySelectorAll(
      ':scope > *, :scope > * > *, [data-wallpaper], [class*="wallpaper" i], [class*="background" i], [class*="-bg" i]',
    )) {
      if (layer.closest(excludedLayer) || !coversRoom(layer, roomBox)) continue;
      const named = isWallpaperLayer(layer);
      if (!named && !["absolute", "fixed"].includes(getComputedStyle(layer).position)) continue;
      candidates.set(layer, Math.max(candidates.get(layer) || 0, named ? 120 : 80));
    }

    const parent = room.parentElement;
    if (parent && /chat/i.test(parent.getAttribute("class") || "") && coversRoom(parent, roomBox)) {
      candidates.set(parent, 65);
      for (const layer of parent.children) {
        if (layer !== room && isWallpaperLayer(layer) && coversRoom(layer, roomBox)) {
          candidates.set(layer, 110);
        }
      }
    }

    let solid = null;
    for (const [layer] of [...candidates].sort((a, b) => b[1] - a[1])) {
      const style = getComputedStyle(layer);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      const raw = layer.style.backgroundImage || style.backgroundImage;
      const cssUrl = firstBackgroundUrl(raw);
      const url = cssUrl || (layer.tagName === "IMG"
        ? safeImageUrl(layer.currentSrc || layer.getAttribute("src"))
        : null);
      if (url) return { kind: "image", value: url, layer, objectImage: !cssUrl };

      const color = layer.style.backgroundColor ||
        (isWallpaperLayer(layer) ? style.backgroundColor : "");
      if (!solid && color && color !== "transparent" && color !== "rgba(0, 0, 0, 0)") solid = color;
    }
    return solid ? { kind: "color", value: solid } : null;
  }

  const initialPalette = { background: "rgba(236, 235, 229, .54)", foreground: "#111114" };

  async function sampleWallpaper(source) {
    const canvas = document.createElement("canvas");
    if (source.kind === "color") {
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.fillStyle = source.value;
      ctx.fillRect(0, 0, 1, 1);
      return { palette: wallpaperPalette(ctx.getImageData(0, 0, 1, 1).data) };
    }

    const image = new Image();
    const url = new URL(source.value);
    if (["http:", "https:"].includes(url.protocol) && url.origin !== location.origin) {
      image.crossOrigin = "anonymous";
      image.referrerPolicy = "no-referrer";
    }
    const loaded = new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
    });
    image.src = source.value;
    await loaded;
    if (!image.naturalWidth || !image.naturalHeight) return null;

    const scale = 84 / Math.max(image.naturalWidth, image.naturalHeight);
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const palette = wallpaperPalette(imageData.data);
    const light = imageBrightness(imageData.data) >= 0.48;
    if (!palette || typeof ctx.putImageData !== "function") return { palette };
    blurWallpaper(imageData);
    ctx.putImageData(imageData, 0, 0);
    const textureUrl = canvas.toDataURL("image/png");
    if (!await preloadTexture(textureUrl)) return { palette };
    return {
      palette,
      texture: {
        url: textureUrl,
        light,
        width: image.naturalWidth,
        height: image.naturalHeight,
        sampleWidth: imageData.width,
        sampleHeight: imageData.height,
        pixels: imageData.data,
        opacityField: light ? null : darkOpacityField(imageData.data),
      },
    };
  }

  async function preloadTexture(url) {
    const image = new Image();
    if (typeof image.decode === "function") {
      image.src = url;
      try { await image.decode(); return true; } catch { return false; }
    }
    return new Promise(resolve => {
      image.onload = () => resolve(true);
      image.onerror = () => resolve(false);
      image.src = url;
    });
  }

  const glassRoom = "data-roche-local-glass-room";
  const glassScope = roomSelector + "[" + glassRoom + "] ";
  const glassHost = "data-roche-local-glass-host";
  const textureVariable = "--roche-local-glass-texture";
  const glassVisible = "data-roche-local-glass-visible";
  const glassTone = "data-roche-local-glass-tone";
  const glassOutline = "data-roche-local-glass-outline";
  const glassFill = "data-roche-local-glass-fill";
  const veilOpacity = "--roche-local-glass-dark-opacity";

  const glassCss = `
    ${glassScope} [${glassHost}]::before {
      opacity: 0 !important;
    }
    [${glassOutline}] {
      position: absolute;
      display: block;
      z-index: -1;
      pointer-events: none;
      user-select: none;
      --roche-local-glass-rim: rgba(82, 71, 57, .57);
      filter: drop-shadow(.72px 0 0 var(--roche-local-glass-rim))
        drop-shadow(-.72px 0 0 var(--roche-local-glass-rim))
        drop-shadow(0 .72px 0 var(--roche-local-glass-rim))
        drop-shadow(0 -.72px 0 var(--roche-local-glass-rim));
    }
    [${glassTone}="dark"] [${glassOutline}] {
      --roche-local-glass-rim: rgba(238, 247, 251, .65);
    }
    [${glassFill}] {
      position: absolute;
      inset: 0;
      display: block;
      pointer-events: none;
      --roche-local-glass-veil: rgba(236, 235, 229, .54);
      background-image: linear-gradient(var(--roche-local-glass-veil), var(--roche-local-glass-veil)), var(${textureVariable});
      background-repeat: no-repeat;
    }
    [${glassTone}="dark"] [${glassFill}] {
      --roche-local-glass-veil: rgba(23, 29, 34, var(${veilOpacity}, .64));
    }
    ${glassScope}${originalReceived}[${glassVisible}][${glassTone}="light"] { color: #111114 !important; }
    ${glassScope}${originalReceived}[${glassVisible}][${glassTone}="dark"] { color: #fff !important; }
  `;

  const glassControls = [
    ".chat-header:has(.chat-header-title) .chat-header__inner",
    ".chat-header .chat-header-title",
    ".chat-header .chat-header-button--settings",
    ".legacy-bottom-bar .chat-input-plus",
    ".legacy-bottom-bar .chat-input-field",
  ].join(", ");
  const controlGlass = "data-roche-wallpaper-glass-control";
  const edgeGlass = "data-roche-wallpaper-glass-edges";
  const controlScope = roomSelector + " :is(" + glassControls + ")[" + controlGlass + "]";
  const controlTint = "--roche-glass-control-tint";
  const chromeCss = `
    ${controlScope} {
      --roche-control-text: #111114;
      --roche-control-muted: #3c424c;
      --roche-control-rim: rgba(88, 83, 74, .28);
      --roche-control-highlight: rgba(255, 255, 255, .35);
      color: var(--roche-control-text) !important;
      background: var(${controlTint}) !important;
      border-color: var(--roche-control-rim) !important;
      box-shadow: inset 0 1px 0 var(--roche-control-highlight), 0 3px 14px rgba(25, 32, 43, .10) !important;
    }
    ${controlScope}[${controlGlass}="dark"] {
      --roche-control-text: #fff;
      --roche-control-muted: #f3f6fc;
      --roche-control-rim: rgba(220, 237, 255, .41);
      --roche-control-highlight: rgba(238, 246, 255, .19);
    }
    ${controlScope} .chat-header-button--back,
    ${controlScope} .chat-input-textarea {
      color: var(--roche-control-text) !important;
    }
    ${controlScope} .chat-input-heart,
    ${controlScope}.chat-input-field::before {
      color: var(--roche-control-muted) !important;
    }
    ${controlScope}.chat-header-title::after,
    ${controlScope}.chat-input-plus::after {
      background: currentColor !important;
    }
    ${controlScope}.chat-header-title::after { opacity: .68; }
    ${controlScope}.chat-input-field:focus-within {
      border-color: rgba(105, 169, 249, .72) !important;
    }
    ${controlScope}:is(.chat-input-plus, .chat-input-field) {
      -webkit-backdrop-filter: blur(3px) !important;
      backdrop-filter: blur(3px) !important;
      box-shadow: inset 0 1px 0 var(--roche-control-highlight) !important;
    }
    ${roomSelector}[${edgeGlass}] .chat-header:has(.chat-header-title)::before,
    ${roomSelector} .legacy-bottom-bar.chat-glass-surface:has(.chat-input-field[${controlGlass}])::before {
      content: none !important;
    }
    ${roomSelector}[${edgeGlass}] .chat-scroll-area {
      --roche-header-mask-stops: transparent 0, rgba(0, 0, 0, .18)
        calc(env(safe-area-inset-top) + 24px), #000 var(--chat-header-space, 106px);
      --roche-bottom-mask-stops: #000 100%;
      --roche-chat-mask: linear-gradient(to bottom, var(--roche-header-mask-stops), var(--roche-bottom-mask-stops));
      -webkit-mask-image: var(--roche-chat-mask) !important;
      mask-image: var(--roche-chat-mask) !important;
    }
    ${roomSelector}[${edgeGlass}] .chat-scroll-area[data-roche-composer-fade] {
      --roche-bottom-mask-stops: #000 var(--roche-composer-fade-start),
        rgba(0, 0, 0, .46) var(--roche-composer-fade-mid), transparent var(--roche-composer-fade-end);
      padding-bottom: var(--roche-composer-scroll-padding) !important;
      scroll-padding-bottom: var(--roche-composer-scroll-padding) !important;
    }
    ${roomSelector} [data-roche-composer-overlap] {
      margin-bottom: calc(-1 * var(--roche-composer-overlap)) !important;
    }
  `;

  function blurWallpaper(imageData, radius = 2) {
    const { data, width, height } = imageData;
    const intermediate = new Uint8ClampedArray(data.length);
    for (const horizontal of [true, false]) {
      const source = horizontal ? data : intermediate;
      const target = horizontal ? intermediate : data;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const sum = [0, 0, 0, 0];
          for (let step = -radius; step <= radius; step++) {
            const sx = horizontal ? Math.min(width - 1, Math.max(0, x + step)) : x;
            const sy = horizontal ? y : Math.min(height - 1, Math.max(0, y + step));
            const origin = (sy * width + sx) * 4;
            for (let channel = 0; channel < 4; channel++) sum[channel] += source[origin + channel];
          }
          const point = (y * width + x) * 4;
          for (let channel = 0; channel < 4; channel++) target[point + channel] = sum[channel] / (2 * radius + 1);
        }
      }
    }
  }

  function imageBrightness(data) {
    let sum = 0;
    let weight = 0;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3] / 255;
      sum += luminance([linearize(data[i]), linearize(data[i + 1]), linearize(data[i + 2])]) * alpha;
      weight += alpha;
    }
    return weight ? sum / weight : 1;
  }

  function darkOpacityForPixel(rgb) {
    const peak = Math.max(...rgb);
    const previous = peak <= 115 ? 46 : Math.max(46, Math.ceil(100 * (peak - 115) / (peak - 34)));
    let low = Math.max(31, previous - 15);
    let high = previous;
    const veil = [23, 29, 34];
    const luminanceLimit = 1.05 / 4.6 - .05;

    while (low < high) {
      const mid = (low + high) >> 1;
      const alpha = mid / 100;
      const blended = rgb.map((value, i) => linearize(value * (1 - alpha) + veil[i] * alpha));
      if (luminance(blended) <= luminanceLimit) high = mid;
      else low = mid + 1;
    }
    return low;
  }

  function darkOpacityField(pixels) {
    const result = new Uint8Array(pixels.length / 4);
    for (let i = 0; i < result.length; i++) {
      const offset = i * 4;
      result[i] = pixels[offset + 3] < 254 ? 64
        : darkOpacityForPixel([pixels[offset], pixels[offset + 1], pixels[offset + 2]]);
    }
    return result;
  }

  function darkGlassOpacity(texture, wall, bubble) {
    const { sampleWidth, sampleHeight, opacityField } = texture;
    if (!opacityField || bubble.left < wall.left || bubble.top < wall.top ||
        bubble.right > wall.left + wall.width || bubble.bottom > wall.top + wall.height) return .64;

    const sx = sampleWidth / wall.width;
    const sy = sampleHeight / wall.height;
    const x0 = Math.max(0, Math.floor((bubble.left - wall.left) * sx) - 1);
    const y0 = Math.max(0, Math.floor((bubble.top - wall.top) * sy) - 1);
    const x1 = Math.min(sampleWidth - 1, Math.ceil((bubble.right - wall.left) * sx));
    const y1 = Math.min(sampleHeight - 1, Math.ceil((bubble.bottom - wall.top) * sy));
    let required = 31;
    for (let y = y0; y <= y1; y++) {
      const row = y * sampleWidth;
      for (let x = x0; x <= x1; x++) required = Math.max(required, opacityField[row + x]);
    }
    return required / 100;
  }

  function sizeLength(token, boxSize) {
    if (!token || token === "auto") return null;
    if (token.endsWith("%")) return boxSize * parseFloat(token) / 100;
    if (/^(?:0|[0-9.]+px)$/.test(token)) return parseFloat(token);
    return null;
  }

  function positionOffset(token, spare) {
    if (token === "left" || token === "top") return 0;
    if (token === "right" || token === "bottom") return spare;
    if (!token || token === "center") return spare / 2;
    if (token.endsWith("%")) return spare * parseFloat(token) / 100;
    if (token.endsWith("px") || token === "0") return parseFloat(token);
    return spare / 2;
  }

  function wallpaperPlacement(source, texture) {
    const layer = source.layer;
    if (!layer?.isConnected) return null;
    const style = getComputedStyle(layer);
    const rect = layer.getBoundingClientRect();
    let box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    if (!box.width || !box.height) return null;
    const objectImage = source.objectImage;
    if (!objectImage && style.backgroundAttachment === "fixed") {
      box = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    } else if (!objectImage && style.backgroundAttachment === "local") {
      box.left -= layer.scrollLeft;
      box.top -= layer.scrollTop;
      box.width = Math.max(box.width, layer.scrollWidth);
      box.height = Math.max(box.height, layer.scrollHeight);
    }

    const size = objectImage ? style.objectFit : (style.backgroundSize || "auto").split(",")[0].trim();
    const positions = (objectImage ? style.objectPosition : style.backgroundPosition || "").split(",")[0].trim();
    const sourceWidth = texture.width;
    const sourceHeight = texture.height;
    let width;
    let height;
    if (size === "cover" || size === "contain" || size === "scale-down") {
      const x = box.width / sourceWidth;
      const y = box.height / sourceHeight;
      const scale = size === "cover" ? Math.max(x, y)
        : Math.min(x, y, size === "scale-down" ? 1 : Infinity);
      width = sourceWidth * scale;
      height = sourceHeight * scale;
    } else if (objectImage && (!size || size === "fill")) {
      width = box.width;
      height = box.height;
    } else {
      const [a, b] = size.split(/\s+/);
      const w = sizeLength(a, box.width);
      const h = sizeLength(b, box.height);
      width = w ?? (h === null ? sourceWidth : h * sourceWidth / sourceHeight);
      height = h ?? (w === null ? sourceHeight : w * sourceHeight / sourceWidth);
    }
    if (!(width > 0 && height > 0)) return null;

    if (positions.startsWith("calc(") || positions.split(/\s+/).length > 2) return null;
    const [x, y] = positions.split(/\s+/);
    return {
      left: box.left + positionOffset(x, box.width - width),
      top: box.top + positionOffset(y, box.height - height),
      width,
      height,
    };
  }

  function wallpaperPixel(texture, wall, x, y) {
    const { sampleWidth, sampleHeight, pixels } = texture;
    const column = Math.floor((x - wall.left) * sampleWidth / wall.width);
    const row = Math.floor((y - wall.top) * sampleHeight / wall.height);
    if (!pixels || column < 0 || row < 0 || column >= sampleWidth || row >= sampleHeight) return null;
    const offset = (row * sampleWidth + column) * 4;
    return pixels[offset + 3] >= 250 ? Array.from(pixels.subarray(offset, offset + 3)) : null;
  }

  function controlTintAt(wallPixel, tone, isFooterControl) {
    const light = tone === "light";
    const base = light ? [244, 242, 235] : [22, 32, 45];
    let rgb = base;
    if (wallPixel) {
      rgb = isFooterControl && !light
        ? wallPixel.map(channel => Math.round(8 + channel * .24))
        : base.map((channel, i) => Math.round(channel * .72 + wallPixel[i] * .28));
    }
    if (light) return `rgba(${rgb.join(", ")}, ${isFooterControl ? .28 : .54})`;
    if (!wallPixel) return `rgba(${rgb.join(", ")}, ${isFooterControl ? .32 : .55})`;

    // Leave dark wallpaper visible while protecting white labels over bright patches.
    const step = isFooterControl ? 2 : 4;
    let opacity = isFooterControl ? 12 : 30;
    while (opacity < 82 && blendedLuminance(rgb, wallPixel, opacity / 100) > .17) opacity += step;
    return `rgba(${rgb.join(", ")}, ${(opacity / 100).toFixed(2)})`;
  }

  function clearControl(control) {
    control.removeAttribute(controlGlass);
    control.style.removeProperty(controlTint);
  }

  function paintControls(controls, texture, wall, tone) {
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const fractions = box.width > 110 ? [.05, .25, .5, .75, .95] : [.15, .85];
      const isFooterControl = control.matches(".chat-input-field, .chat-input-plus");
      const pixels = fractions.map(fraction =>
        wallpaperPixel(texture, wall, box.left + box.width * fraction, box.top + box.height / 2),
      );
      const stops = pixels.map(pixel => controlTintAt(pixel, tone, isFooterControl));
      putStyle(control, controlTint, `linear-gradient(90deg, ${stops.join(", ")})`);
      if (control.getAttribute(controlGlass) !== tone) control.setAttribute(controlGlass, tone);
    }
  }

  const fadeAttribute = "data-roche-composer-fade";
  const overlapAttribute = "data-roche-composer-overlap";
  const overlapVariable = "--roche-composer-overlap";

  function clearComposerOverlap(layout) {
    if (!layout.lane) return;
    layout.lane.removeAttribute(overlapAttribute);
    layout.lane.style.removeProperty(overlapVariable);
    layout.lane = null;
  }

  function clearComposerFade(scroll, layout) {
    clearComposerOverlap(layout);
    if (!scroll) return;
    scroll.removeAttribute(fadeAttribute);
    for (const property of [
      "--roche-composer-fade-start", "--roche-composer-fade-mid",
      "--roche-composer-fade-end", "--roche-composer-scroll-padding",
    ]) scroll.style.removeProperty(property);
  }

  function composerScrollLane(scroll, footer, room) {
    // The scrolling element and footer can be wrapped in separate containers.
    for (let lane = scroll; lane && lane !== room; lane = lane.parentElement) {
      const parent = lane.parentElement;
      if (!parent || parent === footer || !parent.contains(footer)) continue;
      const parentStyle = getComputedStyle(parent);
      if (!parentStyle.display.endsWith("flex") || parentStyle.flexDirection !== "column" ||
          Number(getComputedStyle(lane).flexGrow) <= 0) return null;
      let footerBranch = footer;
      while (footerBranch.parentElement !== parent) footerBranch = footerBranch.parentElement;
      if (footerBranch === lane || ["absolute", "fixed"].includes(getComputedStyle(footerBranch).position)) return null;
      return { lane, footerBranch, gap: parseFloat(parentStyle.rowGap) || 0 };
    }
    return null;
  }

  function fitComposerFade(scroll, input, room, layout) {
    const field = input?.hasAttribute(controlGlass) ? input.getBoundingClientRect() : null;
    let scrollBox = scroll?.getBoundingClientRect();
    if (!field?.height || !scrollBox?.height) {
      clearComposerFade(scroll, layout);
      return;
    }
    const fadeStart = field.top + field.height * .08;
    const fadeEnd = field.top + field.height * .88;
    const footer = input.closest(".legacy-bottom-bar");
    const flow = footer && (layout.lane || scrollBox.bottom < fadeEnd)
      ? composerScrollLane(scroll, footer, room)
      : null;

    if (layout.lane && layout.lane !== flow?.lane) {
      clearComposerOverlap(layout);
      scrollBox = scroll.getBoundingClientRect();
    }
    if (flow && (layout.lane || scrollBox.bottom < fadeEnd)) {
      const overlap = Math.max(0, Math.ceil(fadeEnd - flow.footerBranch.getBoundingClientRect().top + flow.gap));
      putStyle(flow.lane, overlapVariable, overlap + "px");
      if (!flow.lane.hasAttribute(overlapAttribute)) flow.lane.setAttribute(overlapAttribute, "");
      layout.lane = flow.lane;
      scrollBox = scroll.getBoundingClientRect();
    }

    // Never pull the fade upward to fit an early clipping boundary.
    const start = Math.round(fadeStart - scrollBox.top);
    const end = Math.round(fadeEnd - scrollBox.top);
    if (start <= 0 || end <= start) {
      clearComposerFade(scroll, layout);
      return;
    }
    putStyle(scroll, "--roche-composer-fade-start", start + "px");
    putStyle(scroll, "--roche-composer-fade-mid", Math.round(start + (end - start) * .53) + "px");
    putStyle(scroll, "--roche-composer-fade-end", end + "px");
    const bottomPadding = Math.max(34, Math.ceil(scrollBox.bottom - field.top + 18));
    putStyle(scroll, "--roche-composer-scroll-padding", bottomPadding + "px");
    if (!scroll.hasAttribute(fadeAttribute)) scroll.setAttribute(fadeAttribute, "");
  }

  function removeGlass(decor) {
    decor.text.removeAttribute(glassVisible);
    decor.text.removeAttribute(glassTone);
    decor.host.removeAttribute(glassHost);
    decor.outline.remove();
  }

  const translatedText = translationSpan.slice(0, translationSpan.lastIndexOf(" > span:first-child"));

  function getGlassHost(text) {
    return text.matches(translatedText) ? text.firstElementChild : text;
  }

  function putStyle(element, name, value) {
    if (value && element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
  }

  function mirrorGlassShape(decor, original) {
    const mask = original.maskImage || original.webkitMaskImage;
    if (original.content === "none" || !mask || mask === "none" ||
        !original.getPropertyValue("--im-joined-shape").trim()) return false;
    for (const property of ["top", "right", "bottom", "left", "grid-area"]) {
      putStyle(decor.outline, property, original.getPropertyValue(property));
    }
    for (const property of [
      "mask-image", "mask-position", "mask-size", "mask-repeat", "mask-origin", "mask-clip",
      "mask-composite", "-webkit-mask-image", "-webkit-mask-position", "-webkit-mask-size",
      "-webkit-mask-repeat", "-webkit-mask-origin", "-webkit-mask-clip", "-webkit-mask-composite",
      "border-radius",
    ]) {
      putStyle(decor.fill, property, original.getPropertyValue(property));
    }
    return true;
  }

  function createGlass(text) {
    const host = getGlassHost(text);
    if (!host) return null;
    const outline = document.createElement("span");
    outline.setAttribute("aria-hidden", "true");
    outline.setAttribute(glassOutline, "");
    const fill = document.createElement("span");
    fill.setAttribute(glassFill, "");
    outline.append(fill);
    const decor = { text, host, outline, fill, position: "", size: "" };
    if (!mirrorGlassShape(decor, getComputedStyle(host, "::before"))) return null;
    host.append(outline);
    return decor;
  }

  function preserveManualScroll(scroll, room) {
    if (!scroll) return null;
    const maxNearBottom = 96;
    const minManualDistance = 5;
    const releaseWindow = 750;
    let gesture = null;
    let released = null;

    function clear() {
      gesture = null;
      released = null;
    }

    function scrollOffset() {
      return Math.max(0, Math.min(scroll.scrollTop, scroll.scrollHeight - scroll.clientHeight));
    }

    function onTouchStart(event) {
      clear();
      if (event.touches.length !== 1 || !scroll.hasAttribute(fadeAttribute)) return;
      const top = scrollOffset();
      const maximum = scroll.scrollHeight - scroll.clientHeight;
      if (maximum <= 0 || maximum - top > maxNearBottom) return;
      gesture = { y: event.touches[0].clientY, startTop: top, top, away: false };
    }

    function onTouchMove(event) {
      if (!gesture) return;
      if (event.touches.length !== 1) {
        clear();
        return;
      }
      const y = event.touches[0].clientY;
      const movement = y - gesture.y;
      if (Math.abs(movement) < 2) return;
      gesture.y = y;
      gesture.away = movement > 0;
      const top = scrollOffset();
      gesture.top = gesture.away ? Math.min(gesture.top, top) : top;
    }

    function onScroll() {
      const top = scrollOffset();
      if (gesture?.away) gesture.top = Math.min(gesture.top, top);
      if (!released) return;
      if (Date.now() > released.until || scroll.clientHeight !== released.height ||
          scroll.scrollHeight !== released.contentHeight) {
        released = null;
        return;
      }
      // Let inertia carry the list farther up. Correct only movement toward
      // the composer after a real move away from the bottom.
      if (top < released.top) {
        released.top = top;
        return;
      }
      if (released.startTop - released.top < minManualDistance || top - released.top < 2) return;
      const desiredTop = released.top;
      if (--released.corrections === 0) released = null;
      scroll.scrollTo({ top: desiredTop, behavior: "instant" });
    }

    function onTouchEnd() {
      if (!gesture?.away) {
        clear();
        return;
      }
      released = {
        startTop: gesture.startTop,
        top: Math.min(gesture.top, scrollOffset()),
        until: Date.now() + releaseWindow,
        height: scroll.clientHeight,
        contentHeight: scroll.scrollHeight,
        corrections: 4,
      };
      gesture = null;
      onScroll();
    }

    const listeners = {
      touchstart: onTouchStart,
      touchmove: onTouchMove,
      touchend: onTouchEnd,
      touchcancel: clear,
      scroll: onScroll,
      wheel: clear,
    };
    for (const [event, listener] of Object.entries(listeners)) {
      scroll.addEventListener(event, listener, { passive: true });
    }
    room.addEventListener("pointerdown", clear, { capture: true, passive: true });
    room.addEventListener("focusin", clear);
    return {
      clear,
      dispose() {
        clear();
        for (const [event, listener] of Object.entries(listeners)) scroll.removeEventListener(event, listener);
        room.removeEventListener("pointerdown", clear, true);
        room.removeEventListener("focusin", clear);
      },
    };
  }

  function createGlassController(room, state) {
    const decorations = new Map();
    const visible = new Set();
    const observed = new Set();
    let controls = new Set();
    let inputField = null;
    const composerLayout = { lane: null };
    let frame = null;
    let mode = "";
    let paused = false;
    const fallbackAfter = Date.now() + 500;
    const scroll = room.querySelector(".chat-scroll-area");
    const manualScroll = preserveManualScroll(scroll, room);

    function setMode(next) {
      if (mode === next) return;
      mode = next;
      if (next === "local") {
        clearPalette(room);
        room.setAttribute(glassRoom, "");
      } else {
        room.removeAttribute(glassRoom);
        applyPalette(room, state.palette);
      }
    }

    function render() {
      frame = null;
      if (paused || !room.isConnected || document.visibilityState === "hidden") return;
      const wall = wallpaperPlacement(state.source, state.texture);
      for (const [text, decor] of decorations) {
        if (visible.has(text) && wall && text.isConnected && text.contains(decor.host)) continue;
        removeGlass(decor);
        decorations.delete(text);
      }
      if (!wall) {
        if (visible.size && Date.now() >= fallbackAfter) setMode("fallback");
        return;
      }

      const tone = state.texture.light ? "light" : "dark";
      if (controls.size) {
        paintControls(controls, state.texture, wall, tone);
        fitComposerFade(scroll, inputField, room, composerLayout);
        if (room.getAttribute(edgeGlass) !== tone) room.setAttribute(edgeGlass, tone);
      }
      for (const text of visible) {
        if (!text.isConnected) continue;
        let decor = decorations.get(text);
        if (!decor) {
          decor = createGlass(text);
          if (!decor) continue;
          decorations.set(text, decor);
        }
        const box = decor.outline.getBoundingClientRect();
        if (!box.width || !box.height) {
          removeGlass(decor);
          decorations.delete(text);
          continue;
        }
        const position = `0 0, ${Math.round(wall.left - box.left)}px ${Math.round(wall.top - box.top)}px`;
        const size = `100% 100%, ${Math.round(wall.width)}px ${Math.round(wall.height)}px`;
        if (decor.position !== position || decor.size !== size) {
          decor.fill.style.backgroundPosition = position;
          decor.fill.style.backgroundSize = size;
          decor.position = position;
          decor.size = size;
        }
        if (tone === "dark") {
          const opacity = darkGlassOpacity(state.texture, wall, box);
          putStyle(decor.fill, veilOpacity, String(opacity));
        }
        if (!text.hasAttribute(glassVisible)) {
          text.setAttribute(glassVisible, "");
          text.setAttribute(glassTone, tone);
          decor.host.setAttribute(glassHost, "");
        }
      }
      if (decorations.size) setMode("local");
      else if (visible.size && Date.now() >= fallbackAfter) setMode("fallback");
    }

    function schedule() {
      if (paused || frame !== null) return;
      frame = window.requestAnimationFrame(render);
    }

    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) visible.add(target);
        else visible.delete(target);
      }
      schedule();
    }, { root: scroll, rootMargin: "48px" }) : null;

    function sync(immediate = false) {
      if (paused) return;
      const themed = getComputedStyle(room).getPropertyValue("--im-glass").trim();
      const currentControls = new Set(themed ? room.querySelectorAll(glassControls) : []);
      for (const control of controls) {
        if (!currentControls.has(control)) clearControl(control);
      }
      controls = currentControls;
      inputField = [...controls].find(control => control.matches(".chat-input-field"));
      if (!inputField && scroll?.hasAttribute(fadeAttribute)) clearComposerFade(scroll, composerLayout);
      if (!controls.size) room.removeAttribute(edgeGlass);
      const all = new Set(room.querySelectorAll(originalReceived));
      const bounds = (scroll || room).getBoundingClientRect();
      for (const [text, decor] of decorations) {
        if (all.has(text) && getGlassHost(text) === decor.host &&
            mirrorGlassShape(decor, getComputedStyle(decor.host, "::before"))) continue;
        removeGlass(decor);
        decorations.delete(text);
      }
      for (const text of observed) {
        if (all.has(text)) continue;
        observer?.unobserve(text);
        observed.delete(text);
        visible.delete(text);
      }
      for (const text of all) {
        if (observed.has(text)) continue;
        observed.add(text);
        if (observer) observer.observe(text);
        const box = text.getBoundingClientRect();
        if (!observer || (box.width && box.height && box.bottom > bounds.top - 48 &&
            box.top < bounds.bottom + 48 && box.right > bounds.left && box.left < bounds.right)) {
          visible.add(text);
        }
      }
      if (immediate) {
        if (frame !== null) window.cancelAnimationFrame(frame);
        render();
      } else {
        schedule();
      }
    }

    room.style.setProperty(textureVariable, `url("${state.texture.url}")`);
    room.addEventListener("scroll", schedule, { passive: true, capture: true });
    window.addEventListener("resize", schedule, { passive: true });
    return {
      sync,
      pause() {
        paused = true;
        manualScroll?.clear();
        if (frame !== null) window.cancelAnimationFrame(frame);
        frame = null;
      },
      dispose() {
        if (frame !== null) window.cancelAnimationFrame(frame);
        observer?.disconnect();
        manualScroll?.dispose();
        room.removeEventListener("scroll", schedule, true);
        window.removeEventListener("resize", schedule);
        for (const decor of decorations.values()) removeGlass(decor);
        for (const control of controls) clearControl(control);
        clearComposerFade(scroll, composerLayout);
        room.removeAttribute(edgeGlass);
        room.removeAttribute(glassRoom);
        room.style.removeProperty(textureVariable);
      },
    };
  }

  function clearPalette(room) {
    room.removeAttribute(paletteAttribute);
    room.style.removeProperty(backgroundVariable);
    room.style.removeProperty(foregroundVariable);
  }

  function applyPalette(room, palette) {
    if (!palette) return;
    room.style.setProperty(backgroundVariable, palette.background);
    room.style.setProperty(foregroundVariable, palette.foreground);
    room.setAttribute(paletteAttribute, "");
  }

  function cacheWallpaper() {
    const entries = new Map();
    return function sample(source, key) {
      const cached = entries.get(key);
      if (cached) {
        entries.delete(key);
        entries.set(key, cached);
        return cached;
      }

      const entry = { result: null, pending: null };
      entry.pending = sampleWallpaper(source).catch(() => null).then(result => {
        entry.result = result;
        entry.pending = null;
        if (!result?.palette && entries.get(key) === entry) entries.delete(key);
        return result;
      });
      entries.set(key, entry);
      if (entries.size > 3) entries.delete(entries.keys().next().value);
      return entry;
    };
  }

  function startPlugin() {
    window[runtimeKey]?.dispose();
    document.getElementById(pluginId)?.remove();
    const sheet = document.createElement("style");
    sheet.id = pluginId;
    sheet.textContent = css + glassCss + chromeCss;
    document.head.append(sheet);

    const activeRooms = new Map();
    const listeners = new Set();
    const sample = cacheWallpaper();
    let enabled = true;
    let lastStatus = "";
    try { enabled = localStorage.getItem(broadcastKey) !== "off"; } catch { /* no persistence */ }

    function status(text) {
      lastStatus = text;
      for (const listener of listeners) listener(text);
    }

    async function update(room, source, key) {
      const state = { key, source, glass: activeRooms.get(room)?.glass, status: "正在读取当前壁纸" };
      state.glass?.pause();
      activeRooms.set(room, state);
      status(state.status);
      const entry = sample(source, key);
      if (entry.pending && !state.glass && !room.hasAttribute(paletteAttribute) && source.kind === "image") {
        applyPalette(room, initialPalette);
      }
      const result = entry.pending ? await entry.pending : entry.result;

      if (activeRooms.get(room) !== state || !room.isConnected) return;
      state.glass?.dispose();
      state.glass = null;
      state.palette = result?.palette;
      if (!state.palette) {
        clearPalette(room);
        state.status = "当前壁纸无法取色，已使用主题原色";
        status(state.status);
        return;
      }
      if (result.texture) {
        state.texture = result.texture;
        state.glass = createGlassController(room, state);
        state.glass.sync(true);
      } else {
        applyPalette(room, state.palette);
      }
      state.status = state.glass ? "正在使用当前壁纸的局部玻璃效果" : "已按当前壁纸取色";
      status(state.status);
    }

    function refresh() {
      if (!enabled || document.visibilityState === "hidden") return;
      const visibleRooms = new Set([...document.querySelectorAll(roomSelector)].filter(room => {
        const box = room.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && getComputedStyle(room).visibility !== "hidden";
      }));
      for (const room of activeRooms.keys()) {
        if (!visibleRooms.has(room)) clearRoom(room);
      }
      if (visibleRooms.size === 0) status("等待打开聊天室");
      for (const room of visibleRooms) {
        const source = readWallpaper(room);
        if (!source) {
          if (activeRooms.has(room)) clearRoom(room);
          status("未检测到聊天壁纸，使用主题原色");
          continue;
        }
        const key = source.kind + ":" + source.value;
        const active = activeRooms.get(room);
        if (active?.key !== key || active.source.layer !== source.layer) void update(room, source, key);
        else active.glass?.sync();
      }
    }

    function clearRoom(room) {
      activeRooms.get(room)?.glass?.dispose();
      clearPalette(room);
      activeRooms.delete(room);
    }

    function setEnabled(next) {
      enabled = next;
      try { localStorage.setItem(broadcastKey, next ? "on" : "off"); } catch { /* no persistence */ }
      if (next) {
        status("等待打开聊天室");
        refresh();
      } else {
        for (const room of activeRooms.keys()) clearRoom(room);
        status("已关闭，使用主题原色");
      }
    }

    const refreshTimer = window.setInterval(refresh, 750);
    document.addEventListener("visibilitychange", refresh);
    const roomObserver = typeof MutationObserver === "function" ? new MutationObserver(records => {
      const selector = roomSelector + ", .chat-scroll-area";
      const roomAdded = records.some(record => [...record.addedNodes].some(node =>
        node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector)),
      ));
      if (roomAdded) refresh();
    }) : null;
    roomObserver?.observe(document.body || document.documentElement, { childList: true, subtree: true });
    if (enabled) refresh();
    else status("已关闭，使用主题原色");

    return {
      subscribe(listener) {
        listeners.add(listener);
        listener(lastStatus);
        return () => listeners.delete(listener);
      },
      isEnabled: () => enabled,
      setEnabled,
      dispose() {
        window.clearInterval(refreshTimer);
        document.removeEventListener("visibilitychange", refresh);
        roomObserver?.disconnect();
        for (const room of activeRooms.keys()) clearRoom(room);
        listeners.clear();
        sheet.remove();
      },
    };
  }

  const app = startPlugin();
  window[runtimeKey] = app;

  let unsubscribe;
  window.RochePlugin.register({
    id: pluginId,
    name: "Char 气泡随壁纸取色",
    version,
    apps: [{
      id: pluginId + "-settings",
      name: "气泡取色",
      icon: "extension",
      mount(container, api) {
        const heading = document.createElement("h2");
        heading.textContent = "Char 气泡随壁纸取色";
        const build = document.createElement("p");
        build.textContent = `已运行版本 ${version}`;
        const status = document.createElement("p");
        status.setAttribute("role", "status");
        const toggle = document.createElement("button");
        const close = document.createElement("button");
        close.type = toggle.type = "button";
        close.textContent = "返回 Roche";
        close.addEventListener("click", () => api.ui.closeApp());
        toggle.addEventListener("click", () => app.setEnabled(!app.isEnabled()));
        container.replaceChildren(heading, build, status, toggle, close);
        unsubscribe?.();
        unsubscribe = app.subscribe(message => {
          status.textContent = message;
          toggle.textContent = app.isEnabled() ? "关闭自动取色" : "开启自动取色";
        });
      },
      unmount(container, api) {
        unsubscribe?.();
        unsubscribe = undefined;
        container.replaceChildren();
      },
    }],
  });
})();
