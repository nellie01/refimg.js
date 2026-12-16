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
  const version = "1.5.5";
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
  const voiceBubble = ".chat-message--received .chat-card--voice:not(.chat-card--sent)";
  const quotePreview = '.chat-bubble--text > div > [class*="border-l-[2px]"] > span:nth-child(2)';
  const themedBubbles = [originalReceived, voiceBubble, quotePreview].join(", ");
  const previewPalette = "data-roche-preview-palette";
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
  const typingRoom = "data-roche-adaptive-typing-room";
  const typingBubble = "data-roche-adaptive-typing-bubble";
  const typingDot = ".chat-scroll-area .typing-dot";
  const typingScope = roomSelector + "[" + typingRoom + "] [" + typingBubble + "]";
  const typingCss = `
    ${typingScope} {
      background: var(--roche-typing-background) !important;
    }
    ${typingScope} .typing-dot {
      background-color: var(--roche-typing-dot-color) !important;
    }
  `;

  function findTypingBubble(dot) {
    const list = dot.closest(".chat-scroll-area");
    let fallback = null;
    for (let node = dot.parentElement; node && node !== list; node = node.parentElement) {
      if (node.matches(".chat-message-row, .chat-message, .chat-message-content, .chat-viewport-root")) break;
      if (node.hasAttribute(typingBubble)) return node;
      if (node.querySelectorAll(".typing-dot").length < 2) continue;
      fallback ??= node;
      const fill = getComputedStyle(node).backgroundColor;
      if (fill && fill !== "transparent" && fill !== "rgba(0, 0, 0, 0)") return node;
    }
    return fallback;
  }

  const typingSurfaces = new WeakMap();
  const typingLastPaint = new WeakMap();
  const typingPaintProps = ["background-color", "background-image", "background-position", "background-size", "background-repeat"];

  function restoreTypingSurface(bubble, original) {
    for (const name of typingPaintProps) {
      const [value, priority] = original.get(name);
      if (value) bubble.style.setProperty(name, value, priority);
      else bubble.style.removeProperty(name);
    }
    typingLastPaint.delete(bubble);
    bubble.removeAttribute(typingBubble);
  }

  function markTypingBubbles(room) {
    if (!room.hasAttribute(typingRoom)) return;
    let surfaces = typingSurfaces.get(room);
    if (!surfaces) typingSurfaces.set(room, surfaces = new Map());
    const current = new Set();
    for (const dot of room.querySelectorAll(typingDot)) {
      const bubble = findTypingBubble(dot);
      if (bubble) current.add(bubble);
    }
    for (const [bubble, original] of surfaces) {
      if (current.has(bubble)) continue;
      restoreTypingSurface(bubble, original);
      surfaces.delete(bubble);
    }
    for (const bubble of current) {
      if (surfaces.has(bubble)) continue;
      const original = new Map(typingPaintProps.map(name =>
        [name, [bubble.style.getPropertyValue(name), bubble.style.getPropertyPriority(name)]]));
      surfaces.set(bubble, original);
      bubble.setAttribute(typingBubble, "");
    }
  }

  function paintTypingBubbles(room, texture, wall) {
    const surfaces = typingSurfaces.get(room);
    if (!surfaces?.size) return;
    for (const [bubble, original] of surfaces) {
      if (!room.contains(bubble) || !bubble.querySelector(".typing-dot")) {
        restoreTypingSurface(bubble, original);
        surfaces.delete(bubble);
        continue;
      }
      const box = texture && wall ? bubble.getBoundingClientRect() : null;
      const local = box && box.width && box.height;
      const veil = local && texture.light
        ? "rgba(236, 235, 229, .54)"
        : local ? `rgba(23, 29, 34, ${darkGlassOpacity(texture, wall, box)})` : null;
      const paint = local ? [
        "transparent",
        `linear-gradient(${veil}, ${veil}), var(${textureVariable})`,
        `0 0, ${Math.round(wall.left - box.left - bubble.clientLeft)}px ${Math.round(wall.top - box.top - bubble.clientTop)}px`,
        `100% 100%, ${Math.round(wall.width)}px ${Math.round(wall.height)}px`,
        "no-repeat",
      ] : ["var(--roche-typing-background)", "none", "0 0", "auto", "no-repeat"];
      const previous = typingLastPaint.get(bubble);
      for (const [index, name] of typingPaintProps.entries()) {
        // CSSOM normalizes shorthand positions and rgba strings. Compare our own
        // previous values, not the normalized serialization of those values.
        if (previous?.[index] !== paint[index] ||
            bubble.style.getPropertyPriority(name) !== "important") {
          bubble.style.setProperty(name, paint[index], "important");
        }
      }
      typingLastPaint.set(bubble, paint);
    }
  }

  const previewPaletteScope = roomSelector + "[" + previewPalette + "] ";
  const previewPaletteCss = `
    ${previewPaletteScope}${voiceBubble},
    ${previewPaletteScope}${voiceBubble}::after,
    ${previewPaletteScope}${quotePreview}::before {
      background: var(${backgroundVariable}) !important;
    }
    ${previewPaletteScope}${quotePreview},
    ${previewPaletteScope}${voiceBubble} > div:first-child > span,
    ${previewPaletteScope}${voiceBubble} .voice-transcript-area {
      color: var(${foregroundVariable}) !important;
    }
  `;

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
    const wallpaperPixels = imageData.data.slice();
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
        wallpaperPixels,
        rimTextures: new Map(),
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
  const glassRim = "data-roche-local-glass-rim";
  const glassRimShape = "data-roche-local-glass-rim-shape";
  const glassRimWidth = .72;
  const diagonalRimOffset = glassRimWidth / Math.sqrt(2);
  const rimOffsets = [
    [glassRimWidth, 0], [-glassRimWidth, 0], [0, glassRimWidth], [0, -glassRimWidth],
    [diagonalRimOffset, diagonalRimOffset], [-diagonalRimOffset, diagonalRimOffset],
    [diagonalRimOffset, -diagonalRimOffset], [-diagonalRimOffset, -diagonalRimOffset],
  ];
  const glassShapeProperties = [
    "mask-image", "mask-position", "mask-size", "mask-repeat", "mask-origin", "mask-clip",
    "mask-composite", "-webkit-mask-image", "-webkit-mask-position", "-webkit-mask-size",
    "-webkit-mask-repeat", "-webkit-mask-origin", "-webkit-mask-clip", "-webkit-mask-composite",
    "border-radius",
  ];
  const rimShapeCss = glassShapeProperties.map(property => {
    const maskProperty = property.replace(/^-webkit-/, "");
    const alternate = property === maskProperty ? "-webkit-" + property : maskProperty;
    return `${property}: var(--roche-glass-shape-${property}, var(--roche-glass-shape-${alternate}));`;
  }).join("\n      ");
  const glassFill = "data-roche-local-glass-fill";
  const veilOpacity = "--roche-local-glass-dark-opacity";
  const voiceShape = "data-roche-local-glass-voice";
  const voiceScope = glassScope + voiceBubble + "[" + glassVisible + "]";
  const quoteScope = glassScope + quotePreview + "[" + glassVisible + "]";
  const previewScope = `:is(${voiceScope}, ${quoteScope})`;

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
    }
    [${glassRim}], [${glassFill}] {
      position: absolute;
      inset: 0;
      display: block;
      pointer-events: none;
    }
    [${glassRim}][hidden] { display: none; }
    [${glassRim}] {
      inset: -${glassRimWidth}px;
      --roche-rim-color: rgb(68, 76, 83);
      --roche-rim-mask: var(--roche-rim-opacity-map, none)
        var(--roche-rim-map-position, 0 0) / var(--roche-rim-map-size, auto) no-repeat;
      -webkit-mask: var(--roche-rim-mask);
      mask: var(--roche-rim-mask);
    }
    [${glassTone}="dark"] [${glassRim}] {
      --roche-rim-color: rgb(231, 239, 247);
    }
    [${glassRimShape}] {
      position: absolute;
      inset: ${glassRimWidth}px;
      background-color: var(--roche-rim-color);
      ${rimShapeCss}
    }
    [${glassFill}] {
      z-index: 1;
      --roche-local-glass-veil: rgba(236, 235, 229, .54);
      background-image: linear-gradient(var(--roche-local-glass-veil), var(--roche-local-glass-veil)), var(${textureVariable});
      background-repeat: no-repeat;
    }
    [${glassTone}="dark"] [${glassFill}] {
      --roche-local-glass-veil: rgba(23, 29, 34, var(${veilOpacity}, .64));
    }
    ${glassScope}${originalReceived}[${glassVisible}][${glassTone}="light"] { color: #111114 !important; }
    ${glassScope}${originalReceived}[${glassVisible}][${glassTone}="dark"] { color: #fff !important; }
    ${roomSelector} [${voiceShape}]::before {
      content: "" !important;
      display: block !important;
      position: absolute;
      inset: 0 0 calc(-1 * var(--im-tail-drop, 7px));
      opacity: 0 !important;
      pointer-events: none;
      --im-joined-tail-mask: url("data:image/svg+xml,%3Csvg%20xmlns%3D'http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg'%20viewBox%3D'0%200%201169%201073'%3E%3Cg%20transform%3D%22translate(1169%200)%20scale(-1%201)%22%3E%3Cpath%20fill%3D'black'%20fill-rule%3D'evenodd'%20d%3D'M0%200L0%20581L6%20581L7%20580L8%20581L20%20581L21%20580L36%20580L37%20581L54%20581L55%20582L75%20582L76%20583L80%20583L81%20584L94%20584L95%20585L105%20585L106%20586L109%20586L110%20587L116%20587L117%20588L124%20588L125%20589L128%20589L129%20590L135%20590L136%20591L141%20591L142%20592L144%20592L145%20593L149%20593L150%20594L155%20594L156%20595L159%20595L160%20596L163%20596L164%20597L167%20597L168%20598L170%20598L173%20600L175%20600L178%20602L180%20602L181%20603L183%20603L184%20604L189%20604L193%20608L195%20608L196%20609L198%20609L199%20610L201%20610L202%20611L204%20611L205%20612L210%20613L211%20614L214%20615L218%20618L221%20618L222%20619L227%20620L237%20626L240%20626L241%20627L244%20627L245%20628L248%20629L253%20633L254%20633L255%20634L260%20636L262%20638L269%20641L271%20643L272%20643L279%20647L281%20647L282%20648L283%20648L284%20649L291%20652L298%20658L301%20659L310%20666L311%20666L316%20669L318%20669L319%20670L322%20671L324%20673L325%20673L328%20676L328%20677L329%20677L332%20680L333%20680L340%20687L347%20690L353%20695L356%20696L358%20698L361%20699L363%20701L368%20703L370%20705L371%20705L373%20707L376%20708L379%20711L380%20711L382%20713L383%20713L385%20715L386%20715L388%20717L389%20717L391%20719L392%20719L394%20721L395%20721L402%20727L403%20727L405%20729L406%20729L410%20733L411%20733L417%20738L418%20738L421%20741L422%20741L427%20746L428%20746L432%20750L433%20750L439%20756L441%20756L442%20757L444%20757L445%20758L446%20758L450%20762L451%20762L455%20765L458%20766L462%20770L465%20771L471%20776L474%20777L477%20780L478%20780L480%20782L483%20783L485%20785L486%20785L488%20787L489%20787L492%20790L493%20790L495%20792L496%20792L500%20796L501%20796L503%20798L504%20798L506%20800L507%20800L510%20803L512%20803L513%20804L514%20804L520%20809L521%20809L526%20813L529%20814L531%20816L532%20816L534%20818L535%20818L537%20820L538%20820L540%20822L541%20822L543%20824L544%20824L546%20826L547%20826L551%20830L551%20832L553%20834L556%20835L558%20837L559%20837L561%20839L562%20839L564%20841L565%20841L573%20848L574%20848L577%20850L579%20850L580%20851L582%20851L583%20852L584%20852L587%20855L588%20855L594%20860L595%20860L596%20861L603%20864L605%20866L608%20867L613%20871L618%20873L621%20876L624%20877L626%20879L629%20880L631%20882L634%20883L636%20885L637%20885L639%20887L640%20887L642%20889L643%20889L646%20892L647%20892L653%20898L654%20898L660%20904L661%20904L667%20910L668%20910L672%20914L673%20914L674%20915L676%20915L679%20917L681%20917L682%20918L683%20918L684%20919L691%20922L693%20924L694%20924L698%20927L703%20929L705%20931L706%20931L707%20932L708%20932L709%20933L710%20933L711%20934L712%20934L713%20935L714%20935L715%20936L716%20936L717%20937L718%20937L719%20938L720%20938L721%20939L728%20942L733%20946L736%20947L738%20949L741%20950L743%20952L746%20953L748%20955L755%20958L757%20960L758%20960L762%20963L763%20963L764%20964L771%20967L773%20969L774%20969L775%20970L777%20970L779%20972L780%20972L784%20976L785%20976L788%20979L789%20979L794%20983L797%20984L799%20986L800%20986L801%20987L802%20987L813%20993L815%20993L824%20998L826%20998L827%20999L828%20999L839%201005L841%201005L844%201007L846%201007L847%201008L850%201008L853%201010L856%201010L859%201012L861%201012L865%201015L867%201015L874%201019L876%201019L879%201021L881%201021L890%201026L892%201026L893%201027L896%201028L900%201031L902%201031L903%201032L904%201032L907%201034L909%201034L914%201037L916%201037L917%201038L922%201039L926%201042L929%201042L930%201043L934%201043L935%201044L938%201044L940%201046L941%201046L943%201048L944%201048L947%201050L950%201050L953%201052L956%201052L957%201053L959%201053L960%201054L963%201054L964%201055L966%201055L967%201056L970%201056L971%201057L973%201057L974%201058L976%201058L977%201059L979%201059L980%201060L983%201060L984%201061L986%201061L987%201062L1002%201062L1003%201063L1006%201063L1007%201064L1009%201064L1010%201065L1014%201065L1015%201066L1017%201066L1018%201067L1028%201067L1029%201068L1031%201068L1036%201071L1056%201071L1057%201070L1061%201070L1062%201069L1064%201069L1065%201068L1066%201069L1067%201068L1071%201068L1072%201067L1077%201067L1078%201066L1082%201066L1085%201064L1087%201064L1091%201061L1093%201061L1094%201060L1095%201060L1099%201056L1099%201055L1108%201046L1109%201046L1110%201045L1110%201043L1111%201042L1111%201039L1114%201034L1114%201030L1115%201029L1115%201024L1116%201023L1116%201021L1117%201020L1117%201018L1118%201017L1118%20994L1117%20993L1117%20990L1116%20989L1116%20986L1115%20985L1115%20983L1114%20982L1114%20978L1113%20977L1113%20972L1112%20971L1112%20969L1111%20968L1111%20967L1109%20964L1109%20962L1106%20957L1106%20955L1104%20952L1104%20950L1103%20949L1103%20948L1102%20947L1099%20940L1097%20938L1097%20937L1096%20936L1096%20934L1093%20931L1093%20929L1092%20928L1092%20927L1086%20921L1085%20918L1083%20916L1083%20915L1082%20914L1080%20909L1078%20907L1078%20906L1074%20902L1074%20901L1072%20899L1072%20898L1069%20895L1069%20894L1066%20890L1066%20889L1063%20886L1063%20885L1060%20882L1060%20881L1056%20877L1056%20876L1054%20874L1054%20873L1051%20870L1050%20867L1044%20860L1044%20859L1042%20857L1042%20856L1040%20854L1040%20853L1038%20851L1038%20850L1036%20848L1036%20847L1031%20841L1031%20840L1028%20836L1027%20833L1023%20829L1023%20828L1022%20827L1021%20824L1019%20822L1017%20817L1013%20813L1013%20812L1010%20808L1008%20803L1006%20801L1006%20800L1004%20797L1003%20792L1000%20788L1000%20787L999%20786L999%20785L998%20784L998%20783L997%20782L997%20781L996%20780L993%20773L991%20771L991%20769L990%20768L990%20766L988%20763L988%20761L983%20752L983%20749L982%20748L982%20746L981%20745L981%20742L979%20740L979%20739L977%20736L976%20731L975%20730L973%20725L971%20723L971%20721L970%20720L970%20718L969%20717L969%20714L968%20713L968%20711L967%20710L967%20708L966%20707L966%20704L965%20703L965%20699L964%20698L964%20694L963%20693L963%20691L961%20688L961%20685L960%20684L960%20679L959%20678L959%20674L958%20673L958%20668L957%20667L957%20659L956%20658L956%20650L955%20649L955%20644L954%20643L954%20638L953%20637L953%20594L954%20593L954%20579L955%20578L955%20566L956%20565L956%20563L957%20562L957%20558L958%20557L958%20547L959%20546L959%20543L960%20542L960%20538L961%20537L961%20531L962%20530L962%20525L963%20524L963%20520L964%20519L965%20514L967%20511L967%20508L968%20507L968%20505L969%20504L970%20499L971%20498L971%20497L973%20494L973%20492L974%20491L974%20486L975%20485L975%20482L976%20481L977%20476L979%20474L979%20472L981%20469L982%20464L986%20457L986%20455L987%20454L989%20449L991%20447L993%20442L995%20440L996%20437L998%20435L998%20434L1000%20432L1000%20431L1003%20428L1003%20427L1008%20421L1010%20415L1012%20413L1012%20412L1014%20410L1014%20409L1016%20407L1016%20406L1033%20388L1033%20387L1034%20386L1035%20383L1037%20381L1037%20380L1042%20375L1042%20368L1045%20364L1045%20363L1050%20358L1050%20357L1054%20353L1055%20353L1058%20349L1059%20349L1060%20348L1060%20347L1065%20342L1065%20341L1067%20339L1068%20339L1074%20333L1075%20333L1077%20331L1078%20331L1083%20326L1083%20325L1088%20320L1089%20320L1091%20318L1091%20317L1093%20315L1094%20315L1099%20310L1100%20310L1109%20302L1110%20302L1112%20300L1119%20297L1124%20291L1125%20291L1126%20290L1129%20289L1131%20287L1136%20285L1138%20283L1139%20283L1143%20279L1144%20279L1147%20276L1148%20276L1159%20270L1161%20270L1162%20269L1164%20269L1165%20268L1168%20267L1168%200Z'%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");
      --im-joined-shape: linear-gradient(#000 0 0) center top / calc(100% - 2 * var(--im-bubble-radius)) calc(100% - var(--im-tail-drop)) no-repeat,
    linear-gradient(#000 0 0) left var(--im-bubble-radius) / 100% calc(100% - var(--im-tail-drop) - 2 * var(--im-bubble-radius)) no-repeat,
    radial-gradient(circle closest-side, #000 99%, transparent 100%) left top / calc(2 * var(--im-bubble-radius)) calc(2 * var(--im-bubble-radius)) no-repeat,
    radial-gradient(circle closest-side, #000 99%, transparent 100%) right top / calc(2 * var(--im-bubble-radius)) calc(2 * var(--im-bubble-radius)) no-repeat,
    radial-gradient(circle closest-side, #000 99%, transparent 100%) left bottom var(--im-tail-drop) / calc(2 * var(--im-bubble-radius)) calc(2 * var(--im-bubble-radius)) no-repeat,
    radial-gradient(circle closest-side, #000 99%, transparent 100%) right bottom var(--im-tail-drop) / calc(2 * var(--im-bubble-radius)) calc(2 * var(--im-bubble-radius)) no-repeat,
    var(--im-joined-tail-mask) left var(--im-tail-inset) bottom / calc(var(--im-tail-width) * var(--im-joined-tail-visible, 1)) var(--im-tail-height) no-repeat;
      -webkit-mask: var(--im-joined-shape);
      mask: var(--im-joined-shape);
      -webkit-mask-composite: source-over;
      mask-composite: add;
    }
    ${voiceScope} {
      background: transparent !important;
    }
    ${voiceScope}::after {
      opacity: 0 !important;
    }
    ${previewScope} { --roche-preview-text: #111114; }
    ${previewScope}[${glassTone}="dark"] { --roche-preview-text: #fff; }
    ${quoteScope},
    ${voiceScope} > div:first-child > span,
    ${voiceScope} .voice-transcript-area {
      color: var(--roche-preview-text) !important;
    }
    ${voiceScope}[${glassTone}="dark"] {
      color: #b3dbff !important;
    }
    ${voiceScope}[${glassTone}="dark"] .voice-transcript-area {
      border-top-color: rgba(238, 247, 251, .3) !important;
    }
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
  const chromeHeader = roomSelector + "[" + edgeGlass + "] .chat-header:has(.chat-header-title) " +
    ":is(.chat-header__inner, .chat-header-title, .chat-header-button--settings)[" + controlGlass + "]:not([hidden])";
  const chromeFooter = roomSelector + "[" + edgeGlass + "] .legacy-bottom-bar.chat-glass-surface " +
    ".chat-input-bar:has(.chat-input-textarea) :is(.chat-input-plus, .chat-input-field)[" + controlGlass + "]:not([hidden])";
  const composerFrost = "--roche-composer-frost";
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
    ${chromeHeader}, ${chromeFooter} {
      --roche-glass-rim: rgb(45 61 78 / .21);
      --roche-glass-glint: rgb(255 255 255 / .69);
      --roche-glass-reflection: rgb(255 255 255 / .48);
      border-color: var(--roche-glass-rim) !important;
      box-shadow:
        inset .65px 1.15px 1.35px -.55px var(--roche-glass-glint),
        inset -.55px -.85px 1.2px -.5px var(--roche-glass-reflection),
        0 2px 4px rgb(25 38 57 / .10) !important;
    }
    ${chromeHeader}[${controlGlass}="dark"], ${chromeFooter}[${controlGlass}="dark"] {
      --roche-glass-rim: rgb(220 235 252 / .31);
      --roche-glass-glint: rgb(234 246 255 / .43);
      --roche-glass-reflection: rgb(222 239 255 / .28);
    }
    ${chromeHeader}, ${chromeFooter} {
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
    }
    ${chromeFooter}.chat-input-field {
      background: var(${controlTint}) !important;
      --roche-composer-frost-veil: rgb(240 244 250 / .24);
    }
    ${chromeFooter}.chat-input-field {
      -webkit-backdrop-filter: blur(7px) saturate(1.12) !important;
      backdrop-filter: blur(7px) saturate(1.12) !important;
    }
    ${chromeFooter}.chat-input-field[${controlGlass}="dark"] {
      --roche-composer-frost-veil: rgb(19 28 42 / .40);
    }
    ${chromeFooter}.chat-input-field::after {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      border-radius: inherit;
      pointer-events: none;
      background:
        linear-gradient(var(--roche-composer-frost-veil), var(--roche-composer-frost-veil)),
        var(${composerFrost}, none) !important;
      opacity: .48 !important;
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
    }
    ${roomSelector} [data-roche-composer-overlap] {
      margin-bottom: calc(-1 * var(--roche-composer-overlap)) !important;
    }
  `;

  const fullVoiceWave = roomSelector + " .chat-card--voice > div:first-child > div" +
    ":has(> :nth-child(5 of .chat-voice-wave):nth-last-child(1 of .chat-voice-wave))";
  // Each row is one native bar. The six columns are its shapes from left to right.
  const voiceWaveProfile = [
    [3, 3, 7, 4, 20, 3],
    [5, 2, 4, 3, 24, 5],
    [13, 3, 3, 3, 12, 14],
    [17, 6, 1, 4, 1, 5],
    [8, 16, 3, 15, 2, 3],
  ];
  const voiceWaveBar = fullVoiceWave + " > .chat-voice-wave";
  const voiceWaveProfileCss = voiceWaveProfile.map((heights, index) => `
      ${fullVoiceWave} > :nth-child(${index + 1} of .chat-voice-wave) {
        ${heights.map((height, column) => `--roche-wave-height-${column + 1}: ${height}px;`).join(" ")}
      }
  `).join("");
  const voiceWaveCss = `
    @supports (width: 1cqw) {
      ${fullVoiceWave} {
        container-type: inline-size;
        gap: 0 !important;
      }
      ${fullVoiceWave}::before,
      ${fullVoiceWave}::after {
        content: none !important;
      }
      ${voiceWaveBar} {
        --roche-wave-group: calc(100cqw / 7);
        --roche-wave-bar-width: clamp(1px, 1.3cqw, 2.5px);
        --roche-wave-bar-margin: max(0px, calc(var(--roche-wave-group) / 10 - var(--roche-wave-bar-width) / 2));
        position: relative;
        overflow: visible;
        width: var(--roche-wave-bar-width) !important;
        flex: 0 0 var(--roche-wave-bar-width) !important;
        margin-inline: var(--roche-wave-bar-margin) !important;
      }
      ${voiceWaveBar}::before,
      ${voiceWaveBar}::after {
        --roche-wave-shape: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 3 9' preserveAspectRatio='none'%3E%3Crect width='3' height='9' rx='1.5'/%3E%3C/svg%3E");
        /* The percentage follows the native bar's live height inside this taller box. */
        --roche-wave-motion: calc((100% - 28px) * .55);
        --roche-wave-masks:
          var(--roche-wave-shape) left center / var(--roche-wave-bar-width)
            clamp(3px, calc(var(--roche-wave-motion) + var(--roche-wave-first)), 30px) no-repeat,
          var(--roche-wave-shape) var(--roche-wave-group) center / var(--roche-wave-bar-width)
            clamp(3px, calc(var(--roche-wave-motion) + var(--roche-wave-middle)), 30px) no-repeat,
          var(--roche-wave-shape) right center / var(--roche-wave-bar-width)
            clamp(3px, calc(var(--roche-wave-motion) + var(--roche-wave-last)), 30px) no-repeat;
        content: "";
        position: absolute;
        top: 50%;
        translate: 0 -50%;
        width: calc(2 * var(--roche-wave-group) + var(--roche-wave-bar-width));
        height: calc(100% + 28px);
        background: currentColor;
        pointer-events: none;
        -webkit-mask: var(--roche-wave-masks);
        mask: var(--roche-wave-masks);
      }
      ${voiceWaveBar}::before {
        left: calc(-3 * var(--roche-wave-group));
        --roche-wave-first: var(--roche-wave-height-1);
        --roche-wave-middle: var(--roche-wave-height-2);
        --roche-wave-last: var(--roche-wave-height-3);
      }
      ${voiceWaveBar}::after {
        left: var(--roche-wave-group);
        --roche-wave-first: var(--roche-wave-height-4);
        --roche-wave-middle: var(--roche-wave-height-5);
        --roche-wave-last: var(--roche-wave-height-6);
      }
      ${voiceWaveProfileCss}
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

  function rimAlpha(outside, inside, veil, opacity, maximumAlpha) {
    const wallLight = luminance(outside.map(linearize));
    const glassLight = blendedLuminance(veil, inside, opacity);
    const contrast = (Math.max(wallLight, glassLight) + .05) /
      (Math.min(wallLight, glassLight) + .05);
    const fade = Math.max(0, Math.min(1, (contrast - 1.15) / .62));
    return maximumAlpha * (1 - fade * fade * (3 - 2 * fade));
  }

  function rimTexture(texture, opacity) {
    const { wallpaperPixels, pixels, rimTextures, sampleWidth, sampleHeight, light } = texture;
    if (!wallpaperPixels) return "none";
    const sampleOpacity = light ? .54 : Math.round(opacity * 25) / 25;
    if (rimTextures.has(sampleOpacity)) return rimTextures.get(sampleOpacity);

    const canvas = document.createElement("canvas");
    canvas.width = sampleWidth;
    canvas.height = sampleHeight;
    const context = canvas.getContext("2d");
    if (!context) return "none";
    const rim = context.createImageData(sampleWidth, sampleHeight);
    const veil = light ? [236, 235, 229] : [23, 29, 34];
    const maximumAlpha = light ? .38 : .43;
    for (let index = 0; index < wallpaperPixels.length; index += 4) {
      if (wallpaperPixels[index + 3] < 250 || pixels[index + 3] < 250) continue;
      const outside = [wallpaperPixels[index], wallpaperPixels[index + 1], wallpaperPixels[index + 2]];
      const inside = [pixels[index], pixels[index + 1], pixels[index + 2]];
      rim.data[index + 3] = 255 * rimAlpha(outside, inside, veil, sampleOpacity, maximumAlpha);
    }

    context.putImageData(rim, 0, 0);
    const image = `url("${canvas.toDataURL("image/png")}")`;
    rimTextures.set(sampleOpacity, image);
    return image;
  }

  function paintRim(element, box, wall, texture, opacity) {
    const left = wall.left - box.left + glassRimWidth;
    const top = wall.top - box.top + glassRimWidth;
    const textureMask = rimTexture(texture, opacity);
    const hidden = textureMask === "none";
    if (element.hidden !== hidden) element.hidden = hidden;
    putStyle(element, "--roche-rim-opacity-map", textureMask);
    putStyle(element, "--roche-rim-map-size", `${wall.width}px ${wall.height}px`);
    putStyle(element, "--roche-rim-map-position", `${left}px ${top}px`);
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
    if (control.matches(".chat-input-field")) control.style.removeProperty(composerFrost);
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
      if (control.matches(".chat-input-field")) {
        const x = Math.round(wall.left - box.left - control.clientLeft);
        const y = Math.round(wall.top - box.top - control.clientTop);
        const width = Math.round(wall.width);
        const height = Math.round(wall.height);
        putStyle(control, composerFrost, `var(${textureVariable}) ${x}px ${y}px / ${width}px ${height}px no-repeat`);
      }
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
    // Reserve a small gap proportional to the input, including any overlap.
    const messageGap = field.height * .16;
    const bottomPadding = Math.max(0, Math.ceil(scrollBox.bottom - field.top + messageGap));
    putStyle(scroll, "--roche-composer-scroll-padding", bottomPadding + "px");
    if (!scroll.hasAttribute(fadeAttribute)) scroll.setAttribute(fadeAttribute, "");
  }

  function removeGlass(decor) {
    decor.text.removeAttribute(glassVisible);
    decor.text.removeAttribute(glassTone);
    if (decor.kind === "voice") decor.host.removeAttribute(voiceShape);
    decor.host.removeAttribute(glassHost);
    decor.outline.remove();
  }

  const translatedText = translationSpan.slice(0, translationSpan.lastIndexOf(" > span:first-child"));

  function getGlassHost(text) {
    return text.matches(originalReceived) && text.matches(translatedText) ? text.firstElementChild : text;
  }

  function putStyle(element, name, value) {
    if (value && element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
  }

  function mirrorGlassShape(decor, original) {
    const mask = original.maskImage && original.maskImage !== "none" ? original.maskImage : original.webkitMaskImage;
    if (original.content === "none" || !mask || mask === "none" ||
        !original.getPropertyValue(decor.kind === "quote" ? "--im-quote-shape" : "--im-joined-shape").trim()) return false;
    for (const property of ["top", "right", "bottom", "left", "grid-area"]) {
      putStyle(decor.outline, property, original.getPropertyValue(property));
    }
    for (const property of glassShapeProperties) {
      const value = original.getPropertyValue(property);
      putStyle(decor.outline, "--roche-glass-shape-" + property, value);
      putStyle(decor.fill, property, value);
    }
    return true;
  }

  function createGlass(text) {
    const host = getGlassHost(text);
    if (!host) return null;
    const outline = document.createElement("span");
    outline.setAttribute("aria-hidden", "true");
    outline.setAttribute(glassOutline, "");
    const rim = document.createElement("span");
    rim.setAttribute(glassRim, "");
    // Grow the joined shape by equal offsets, keeping the curves and tail at their
    // original size. Apply the wallpaper opacity once to the union of the copies.
    for (const [x, y] of rimOffsets) {
      const shape = document.createElement("span");
      shape.setAttribute(glassRimShape, "");
      shape.style.transform = `translate(${x}px, ${y}px)`;
      rim.append(shape);
    }
    const fill = document.createElement("span");
    fill.setAttribute(glassFill, "");
    outline.append(rim);
    outline.append(fill);
    const kind = text.matches(voiceBubble) ? "voice" : text.matches(quotePreview) ? "quote" : "text";
    const decor = { text, host, outline, rim, fill, kind, position: "", size: "" };
    if (kind === "voice") host.setAttribute(voiceShape, "");
    if (!mirrorGlassShape(decor, getComputedStyle(host, "::before"))) {
      if (kind === "voice") host.removeAttribute(voiceShape);
      return null;
    }
    host.append(outline);
    return decor;
  }

  function createGlassFrameScheduler(render, clock = window) {
    const scrollPaintInterval = 32;
    const scrollQuietTime = 100;
    let frame = null;
    let settleTimer = null;
    let lastPaint = -Infinity;
    let activeScroll = false;
    let stopped = false;

    function schedule() {
      if (stopped || frame !== null) return;
      frame = clock.requestAnimationFrame(timestamp => {
        frame = null;
        if (activeScroll && timestamp - lastPaint < scrollPaintInterval) {
          schedule();
          return;
        }
        lastPaint = timestamp;
        render();
      });
    }

    function onScroll() {
      if (stopped) return;
      activeScroll = true;
      if (settleTimer !== null) clock.clearTimeout(settleTimer);
      settleTimer = clock.setTimeout(() => {
        settleTimer = null;
        activeScroll = false;
        schedule();
      }, scrollQuietTime);
      schedule();
    }

    function paintNow() {
      if (stopped) return;
      if (frame !== null) clock.cancelAnimationFrame(frame);
      frame = null;
      lastPaint = clock.performance.now();
      render();
    }

    function stop() {
      stopped = true;
      if (frame !== null) clock.cancelAnimationFrame(frame);
      if (settleTimer !== null) clock.clearTimeout(settleTimer);
      frame = settleTimer = null;
    }

    return { schedule, onScroll, paintNow, stop };
  }

  function createGlassController(room, state) {
    const decorations = new Map();
    const visible = new Set();
    const observed = new Set();
    let controls = new Set();
    let inputField = null;
    let controlsDirty = true;
    let shapeRefreshAt = 0;
    let syncDirty = false;
    let themed = false;
    const pendingAdded = new Set();
    let previousWall = null;
    const composerLayout = { lane: null };
    let mode = "";
    let paused = false;
    const fallbackAfter = Date.now() + 500;
    const scroll = room.querySelector(".chat-scroll-area");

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
      if (paused || !room.isConnected || document.visibilityState === "hidden") return;
      // Register new message nodes without scanning the entire conversation.
      const selector = themed ? themedBubbles : originalReceived;
      for (const node of pendingAdded) {
        if (!node.isConnected || !room.contains(node)) continue;
        const candidates = [...node.querySelectorAll(selector)];
        if (node.matches(selector)) candidates.push(node);
        for (const text of candidates) {
          if (observed.has(text)) continue;
          observed.add(text);
          observer?.observe(text);
          // IntersectionObserver will drop offscreen nodes. New messages get
          // painted in this frame, instead of waiting for the background poll.
          visible.add(text);
        }
      }
      pendingAdded.clear();
      const wall = wallpaperPlacement(state.source, state.texture);
      for (const [text, decor] of decorations) {
        if (visible.has(text) && wall && text.isConnected && text.contains(decor.host)) continue;
        removeGlass(decor);
        decorations.delete(text);
      }
      if (!wall) {
        paintTypingBubbles(room, state.texture, wall);
        if (visible.size && Date.now() >= fallbackAfter) setMode("fallback");
        return;
      }

      const tone = state.texture.light ? "light" : "dark";
      const wallMoved = !previousWall ||
        previousWall.left !== wall.left || previousWall.top !== wall.top ||
        previousWall.width !== wall.width || previousWall.height !== wall.height;
      previousWall = wall;
      if (controls.size && (controlsDirty || wallMoved)) {
        paintControls(controls, state.texture, wall, tone);
        if (controlsDirty) fitComposerFade(scroll, inputField, room, composerLayout);
        if (room.getAttribute(edgeGlass) !== tone) room.setAttribute(edgeGlass, tone);
        controlsDirty = false;
      }

      for (const text of visible) {
        if (!text.isConnected) continue;
        let decor = decorations.get(text);
        if (!decor) {
          decor = createGlass(text);
          if (!decor) continue;
          decorations.set(text, decor);
        }
      }

      // Read all bubble rectangles before writing any of their paint styles.
      const measurements = Array.from(decorations.values(), decor => ({
        decor,
        box: decor.outline.getBoundingClientRect(),
      }));
      paintTypingBubbles(room, state.texture, wall);
      for (const { decor, box } of measurements) {
        const { text } = decor;
        if (!box.width || !box.height) {
          removeGlass(decor);
          decorations.delete(text);
          continue;
        }
        const position = `0 0, ${Math.round(wall.left - box.left)}px ${Math.round(wall.top - box.top)}px`;
        const size = `100% 100%, ${Math.round(wall.width)}px ${Math.round(wall.height)}px`;
        if (decor.size !== size) {
          decor.fill.style.backgroundSize = size;
          decor.size = size;
        }
        if (decor.position !== position) {
          decor.fill.style.backgroundPosition = position;
          decor.position = position;
        }
        const paintKey = [wall.left, wall.top, wall.width, wall.height,
          box.left, box.top, box.width, box.height].map(value => Math.round(value * 4)).join(",");
        if (decor.paintKey !== paintKey) {
          const opacity = tone === "dark" ? darkGlassOpacity(state.texture, wall, box) : .54;
          if (tone === "dark") putStyle(decor.fill, veilOpacity, String(opacity));
          paintRim(decor.rim, box, wall, state.texture, opacity);
          decor.paintKey = paintKey;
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

    // Let the browser scroll at its native refresh rate. Only the
    // wallpaper sampling and glass repaint are paced while the list moves.
    const glassFrames = createGlassFrameScheduler(render);
    const { schedule, onScroll } = glassFrames;

    function scheduleLayout() {
      controlsDirty = true;
      schedule();
    }

    const layoutObserver = typeof ResizeObserver === "function"
      ? new ResizeObserver(scheduleLayout)
      : null;
    if (scroll) layoutObserver?.observe(scroll);

    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) visible.add(target);
        else visible.delete(target);
      }
      schedule();
    }, { root: scroll, rootMargin: "48px" }) : null;

    function sync(immediate = false) {
      if (paused) return;
      themed = !!getComputedStyle(room).getPropertyValue("--im-glass").trim();
      const currentControls = new Set(themed ? room.querySelectorAll(glassControls) : []);
      for (const control of controls) {
        if (!currentControls.has(control)) clearControl(control);
      }
      if (controls.size !== currentControls.size ||
          [...currentControls].some(control => !controls.has(control))) {
        controlsDirty = true;
      }
      controls = currentControls;
      const nextInput = [...controls].find(control => control.matches(".chat-input-field"));
      if (inputField !== nextInput) {
        controlsDirty = true;
        if (inputField) layoutObserver?.unobserve(inputField);
        inputField = nextInput;
        if (inputField) layoutObserver?.observe(inputField);
      }
      if (!inputField && scroll?.hasAttribute(fadeAttribute)) clearComposerFade(scroll, composerLayout);
      if (!controls.size) room.removeAttribute(edgeGlass);
      const all = new Set(room.querySelectorAll(themed ? themedBubbles : originalReceived));
      const bounds = (scroll || room).getBoundingClientRect();
      const membershipChanged = all.size !== observed.size ||
        [...all].some(text => !observed.has(text));
      const refreshShapes = immediate || syncDirty || membershipChanged ||
        performance.now() >= shapeRefreshAt;
      syncDirty = false;
      if (refreshShapes) shapeRefreshAt = performance.now() + 3000;
      for (const [text, decor] of decorations) {
        if (all.has(text) && getGlassHost(text) === decor.host &&
            (!refreshShapes || mirrorGlassShape(decor, getComputedStyle(decor.host, "::before")))) continue;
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
        glassFrames.paintNow();
      } else {
        schedule();
      }
    }

    room.style.setProperty(textureVariable, `url("${state.texture.url}")`);
    const scrollTarget = scroll || room;
    scrollTarget.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", scheduleLayout, { passive: true });
    return {
      sync,
      syncTyping() {
        schedule();
      },
      markDirty(nodes = []) {
        syncDirty = true;
        for (const node of nodes) pendingAdded.add(node);
        if (pendingAdded.size) schedule();
      },
      pause() {
        paused = true;
        glassFrames.stop();
      },
      dispose() {
        glassFrames.stop();
        observer?.disconnect();
        layoutObserver?.disconnect();
        scrollTarget.removeEventListener("scroll", onScroll);
        window.removeEventListener("resize", scheduleLayout);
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
    room.removeAttribute(previewPalette);
    room.style.removeProperty(backgroundVariable);
    room.style.removeProperty(foregroundVariable);
  }

  function applyPalette(room, palette) {
    if (!palette) return;
    room.style.setProperty(backgroundVariable, palette.background);
    room.style.setProperty(foregroundVariable, palette.foreground);
    room.setAttribute(paletteAttribute, "");
    if (getComputedStyle(room).getPropertyValue("--im-glass").trim()) room.setAttribute(previewPalette, "");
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

  function deferRefreshDuringChatScroll(refresh) {
    const listSelector = roomSelector + " .chat-scroll-area";
    const settleTime = 160;
    const touches = new Set();
    let resumeAt = 0;

    function reset() {
      touches.clear();
      resumeAt = 0;
    }

    function markMovement() {
      resumeAt = performance.now() + settleTime;
    }

    const listeners = {
      touchstart(event) {
        if (!event.target.closest?.(listSelector)) return;
        for (const touch of event.changedTouches) touches.add(touch.identifier);
      },
      touchend(event) {
        for (const touch of event.changedTouches) {
          if (touches.delete(touch.identifier)) markMovement();
        }
      },
      scroll(event) {
        if (event.target.matches?.(listSelector)) markMovement();
      },
    };
    listeners.touchcancel = listeners.touchend;

    // These observers only postpone background work. Scrolling stays native.
    for (const [type, listener] of Object.entries(listeners)) {
      document.addEventListener(type, listener, { capture: true, passive: true });
    }
    document.addEventListener("visibilitychange", reset);

    return {
      markMovement,
      poll() {
        if (!touches.size && performance.now() >= resumeAt) refresh();
      },
      dispose() {
        for (const [type, listener] of Object.entries(listeners)) {
          document.removeEventListener(type, listener, true);
        }
        document.removeEventListener("visibilitychange", reset);
      },
    };
  }

  function startPlugin() {
    window[runtimeKey]?.dispose();
    document.getElementById(pluginId)?.remove();
    const sheet = document.createElement("style");
    sheet.id = pluginId;
    sheet.textContent = css + previewPaletteCss + glassCss + chromeCss + voiceWaveCss + typingCss;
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
        clearTyping(room);
        clearPalette(room);
        state.status = "当前壁纸无法取色，已使用主题原色";
        status(state.status);
        return;
      }
      putStyle(room, "--roche-typing-background", state.palette.background);
      putStyle(room, "--roche-typing-dot-color", (result.texture ? !result.texture.light : state.palette.foreground === "#fff")
        ? "rgba(255, 255, 255, .74)" : "rgba(40, 45, 51, .55)");
      room.setAttribute(typingRoom, "");
      markTypingBubbles(room);
      if (result.texture) {
        state.texture = result.texture;
        state.glass = createGlassController(room, state);
        state.glass.sync(true);
      } else {
        applyPalette(room, state.palette);
        paintTypingBubbles(room);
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

    function clearTyping(room) {
      room.removeAttribute(typingRoom);
      room.style.removeProperty("--roche-typing-background");
      room.style.removeProperty("--roche-typing-dot-color");
      for (const [bubble, original] of typingSurfaces.get(room) || []) restoreTypingSurface(bubble, original);
      typingSurfaces.delete(room);
    }

    function clearRoom(room) {
      activeRooms.get(room)?.glass?.dispose();
      clearTyping(room);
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

    const backgroundRefresh = deferRefreshDuringChatScroll(refresh);
    const refreshTimer = window.setInterval(backgroundRefresh.poll, 750);
    document.addEventListener("visibilitychange", refresh);
    const roomObserver = typeof MutationObserver === "function" ? new MutationObserver(records => {
      const selector = roomSelector + ", .chat-scroll-area";
      if (!enabled) return;
      let roomAdded = false;
      const typingRooms = new Set();
      const changedRooms = new Map();
      for (const record of records) {
        const room = record.target.closest?.(roomSelector + "[" + typingRoom + "]");
        if (room && record.target.closest?.(".chat-scroll-area")) {
          const changed = [...record.addedNodes, ...record.removedNodes].some(node =>
            node.nodeType !== 1 || !node.hasAttribute(glassOutline));
          if (changed) {
            if (!changedRooms.has(room)) changedRooms.set(room, []);
            for (const node of record.addedNodes) {
              if (node.nodeType === 1 && !node.hasAttribute(glassOutline)) {
                changedRooms.get(room).push(node);
              }
            }
          }
          // Removed typing indicators must also release their saved styles.
          if ([...record.removedNodes].some(node => node.nodeType === 1 &&
              (node.matches(".typing-dot") || node.querySelector(".typing-dot")))) typingRooms.add(room);
        }
        for (const node of record.addedNodes) {
          // Scrolling can insert many plugin-owned glass outlines in one batch.
          if (node.nodeType !== 1 || node.hasAttribute(glassOutline)) continue;
          if (!roomAdded && (node.matches(selector) || node.querySelector(selector))) roomAdded = true;
          if (room && !typingRooms.has(room) && (node.matches(".typing-dot") || node.querySelector(".typing-dot"))) {
            typingRooms.add(room);
          }
        }
      }
      if (changedRooms.size) {
        // Let native incoming-message layout and auto-scroll settle before
        // the background wallpaper/shape scan. Never write scrollTop.
        backgroundRefresh.markMovement();
        for (const [room, nodes] of changedRooms) activeRooms.get(room)?.glass?.markDirty(nodes);
      }
      if (roomAdded) refresh();
      for (const room of typingRooms) {
        markTypingBubbles(room);
        const glass = activeRooms.get(room)?.glass;
        if (glass) glass.syncTyping();
        else paintTypingBubbles(room);
      }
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
        backgroundRefresh.dispose();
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
