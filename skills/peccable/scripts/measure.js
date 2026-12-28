(function (selector) {
  if (arguments.length > 1 || (selector !== undefined && (
    typeof selector !== "string" || selector.length > 128 ||
    !/^[.#]?[A-Za-z_][A-Za-z0-9_-]*$/.test(selector)
  ))) {
    return { version: 1, status: "invalid-input" };
  }

  if (typeof document === "undefined" || !document) return unavailable("no-document");
  const doc = document;
  if (doc.compatMode !== "CSS1Compat") return unavailable("quirks-mode");

  const scrollRoot = doc.scrollingElement;
  if (!scrollRoot) return unavailable("no-scroll-root");

  const root = doc.documentElement;
  const view = doc.defaultView;
  if (!root || !view) return unavailable("no-viewport");
  const { clientWidth: width, clientHeight: height } = root;
  if (!(width > 0 && height > 0)) return unavailable("no-viewport");

  const { scrollWidth, scrollHeight } = scrollRoot;
  const rootStyle = view.getComputedStyle(root);
  const scrollStyle = scrollRoot === root ? rootStyle : view.getComputedStyle(scrollRoot);
  const { direction } = scrollStyle;

  return {
    version: 1,
    status: "observed",
    viewport: {
      width,
      height,
      scrollX: finite(view.scrollX),
      scrollY: finite(view.scrollY),
      visual: measureVisualViewport(view.visualViewport),
    },
    page: {
      scrollWidth,
      scrollHeight,
      extraX: Math.max(0, scrollWidth - scrollRoot.clientWidth),
      rootFontPx: fontPx(rootStyle.fontSize),
      direction: direction === "ltr" || direction === "rtl" ? direction : null,
    },
    target: selector === undefined ? null : measureTarget(),
    unmeasured: ["contrast", "hit-area", "occlusion", "text-scale"],
  };

  function measureTarget() {
    const walker = doc.createTreeWalker(doc, view.NodeFilter.SHOW_ELEMENT);
    // Named controls can shadow Element methods and dimensions on a form.
    const native = view.Element.prototype;
    let match = null;
    let element = walker.nextNode();
    for (let count = 0; element && count < 4096; count += 1) {
      if (native.matches.call(element, selector)) {
        if (match) return { status: "ambiguous" };
        match = element;
      }
      element = walker.nextNode();
    }
    // Probe beyond the cap without matching that element. One match in a
    // partial scan does not establish uniqueness.
    if (element) return { status: "scan-limit" };
    if (!match) return { status: "missing" };
    if (native.getClientRects.call(match).length === 0) return { status: "no-box" };

    const { x, y, width, height } = native.getBoundingClientRect.call(match);
    const clientWidth = Reflect.get(native, "clientWidth", match);
    const clientHeight = Reflect.get(native, "clientHeight", match);
    const scrollWidth = Reflect.get(native, "scrollWidth", match);
    const scrollHeight = Reflect.get(native, "scrollHeight", match);
    const style = match === root ? rootStyle : view.getComputedStyle(match);
    const { visibility } = style;

    return {
      status: "observed",
      rect: { x: finite(x), y: finite(y), width: finite(width), height: finite(height) },
      clientWidth,
      clientHeight,
      scrollWidth,
      scrollHeight,
      extraX: Math.max(0, scrollWidth - clientWidth),
      extraY: Math.max(0, scrollHeight - clientHeight),
      overflowX: overflow(style.overflowX),
      overflowY: overflow(style.overflowY),
      fontPx: fontPx(style.fontSize),
      visibility: visibility === "visible" || visibility === "hidden" || visibility === "collapse" ? visibility : null,
      opacity: finite(Number.parseFloat(style.opacity)),
    };
  }

  function measureVisualViewport(visual) {
    if (!visual) return null;
    const { width, height, offsetLeft, offsetTop, scale } = visual;
    if (!Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(offsetLeft) ||
        !Number.isFinite(offsetTop) || !Number.isFinite(scale)) return null;
    return { width, height, offsetLeft, offsetTop, scale };
  }

  function unavailable(reason) {
    return { version: 1, status: "unavailable", reason };
  }

  function finite(value) {
    return Number.isFinite(value) ? value : null;
  }

  function fontPx(value) {
    return /^(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?px$/i.test(value) ? finite(Number.parseFloat(value)) : null;
  }

  function overflow(value) {
    switch (value) {
      case "visible":
      case "hidden":
      case "clip":
      case "auto":
      case "scroll":
        return value;
      default:
        return null;
    }
  }
})
