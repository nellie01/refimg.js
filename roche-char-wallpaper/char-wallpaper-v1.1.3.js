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

  function accentHue(rgb) {
    const [red, green, blue] = rgb;
    const high = Math.max(...rgb);
    const low = Math.min(...rgb);
    const range = high - low;
    if (range < 12) return 265;

    let sector;
    if (high === red) sector = (green - blue) / range;
    else if (high === green) sector = (blue - red) / range + 2;
    else sector = (red - green) / range + 4;
    const hue = (sector * 60 + 360) % 360;

    // Warm cream and wood tones read as peach on a bright background.
    if (hue < 75) return 8 + hue * 0.30;
    return hue;
  }

  function pastelRgb(hue, lightness) {
    const saturation = 0.62;
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const offset = lightness - chroma / 2;
    return [0, 8, 4].map(channel => {
      const k = (channel + hue / 30) % 12;
      const wave = Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(255 * (offset + chroma * (1 - wave) / 2));
    });
  }

  function lightWallpaperPalette(wallpaperRgb, wallBrightness, darkestWall, accent) {
    const targetBrightness = 0.35 + 0.03 * (wallBrightness - 0.70) / 0.30;
    const tint = pastelRgb(accentHue(accent), 0.69).map(linearize);
    const scale = targetBrightness / luminance(tint);
    const rgb = tint.map(channel => Math.round(encodeSrgb(Math.min(1, channel * scale))));

    // Keep near-white wallpaper legible through the glass while separating the
    // silhouette from the background and protecting black text over dark objects.
    let opacity = 0.56;
    for (let percent = 56; percent <= 75; percent++) {
      opacity = percent / 100;
      const textContrast = (blendedLuminance(rgb, darkestWall, opacity) + 0.05) / 0.05;
      const bubbleContrast = (wallBrightness + 0.05) /
        (blendedLuminance(rgb, wallpaperRgb, opacity) + 0.05);
      if (textContrast >= 4.5 && bubbleContrast >= 1.53) break;
    }
    return { rgb, opacity, foreground: "#000" };
  }

  function wallpaperPalette(pixels) {
    const total = [0, 0, 0];
    const accentTotal = [0, 0, 0];
    let weight = 0;
    let accentWeight = 0;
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
      const chroma = Math.max(...pixel) - Math.min(...pixel);
      const coloredWeight = alpha * Math.max(0, chroma - 12) * (0.35 + 0.65 * brightness);
      for (let channel = 0; channel < total.length; channel++) {
        total[channel] += linear[channel] * alpha;
        accentTotal[channel] += pixel[channel] * coloredWeight;
      }
      weight += alpha;
      accentWeight += coloredWeight;
    }
    if (weight === 0) return null;

    const sample = total.map(channel => channel / weight);
    const wallpaperRgb = sample.map(encodeSrgb);
    const wallBrightness = luminance(sample);
    let palette;
    if (wallBrightness >= 0.70) {
      const accent = accentWeight > 0 ? accentTotal.map(channel => channel / accentWeight) : wallpaperRgb;
      palette = lightWallpaperPalette(wallpaperRgb, wallBrightness, darkestWall, accent);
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
  const version = "1.1.3";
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
      const url = firstBackgroundUrl(raw) || (layer.tagName === "IMG"
        ? safeImageUrl(layer.currentSrc || layer.getAttribute("src"))
        : null);
      if (url) return { kind: "image", value: url };

      const color = layer.style.backgroundColor ||
        (isWallpaperLayer(layer) ? style.backgroundColor : "");
      if (!solid && color && color !== "transparent" && color !== "rgba(0, 0, 0, 0)") solid = color;
    }
    return solid ? { kind: "color", value: solid } : null;
  }

  async function sampleWallpaper(source) {
    const canvas = document.createElement("canvas");
    if (source.kind === "color") {
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.fillStyle = source.value;
      ctx.fillRect(0, 0, 1, 1);
      return wallpaperPalette(ctx.getImageData(0, 0, 1, 1).data);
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

    const scale = 48 / Math.max(image.naturalWidth, image.naturalHeight);
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return wallpaperPalette(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
  }

  function clearPalette(room) {
    room.removeAttribute(paletteAttribute);
    room.style.removeProperty(backgroundVariable);
    room.style.removeProperty(foregroundVariable);
  }

  function startPlugin() {
    window[runtimeKey]?.dispose();
    document.getElementById(pluginId)?.remove();
    const sheet = document.createElement("style");
    sheet.id = pluginId;
    sheet.textContent = css;
    document.head.append(sheet);

    const activeRooms = new Map();
    const listeners = new Set();
    let enabled = true;
    let lastStatus = "";
    try { enabled = localStorage.getItem(broadcastKey) !== "off"; } catch { /* no persistence */ }

    function status(text) {
      lastStatus = text;
      for (const listener of listeners) listener(text);
    }

    async function update(room, source, key) {
      const state = { key, status: "正在读取当前壁纸" };
      activeRooms.set(room, state);
      clearPalette(room);
      status(state.status);
      let palette;
      try { palette = await sampleWallpaper(source); } catch { /* unreadable image */ }

      if (activeRooms.get(room) !== state || !room.isConnected) return;
      if (!palette) {
        state.status = "当前壁纸无法取色，已使用主题原色";
        status(state.status);
        return;
      }
      room.style.setProperty(backgroundVariable, palette.background);
      room.style.setProperty(foregroundVariable, palette.foreground);
      room.setAttribute(paletteAttribute, "");
      state.status = "已按当前壁纸取色";
      status(state.status);
    }

    function refresh() {
      if (!enabled || document.visibilityState === "hidden") return;
      const visibleRooms = new Set([...document.querySelectorAll(roomSelector)].filter(room => {
        const box = room.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && getComputedStyle(room).visibility !== "hidden";
      }));
      for (const room of activeRooms.keys()) {
        if (visibleRooms.has(room)) continue;
        clearPalette(room);
        activeRooms.delete(room);
      }
      if (visibleRooms.size === 0) status("等待打开聊天室");
      for (const room of visibleRooms) {
        const source = readWallpaper(room);
        if (!source) {
          if (activeRooms.delete(room)) clearPalette(room);
          status("未检测到聊天壁纸，使用主题原色");
          continue;
        }
        const key = source.kind + ":" + source.value;
        const active = activeRooms.get(room);
        if (active?.key !== key) void update(room, source, key);
      }
    }

    function setEnabled(next) {
      enabled = next;
      try { localStorage.setItem(broadcastKey, next ? "on" : "off"); } catch { /* no persistence */ }
      if (next) {
        status("等待打开聊天室");
        refresh();
      } else {
        for (const room of activeRooms.keys()) clearPalette(room);
        activeRooms.clear();
        status("已关闭，使用主题原色");
      }
    }

    const refreshTimer = window.setInterval(refresh, 750);
    document.addEventListener("visibilitychange", refresh);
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
        for (const room of activeRooms.keys()) clearPalette(room);
        activeRooms.clear();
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
