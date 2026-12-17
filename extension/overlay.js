/*
 * overlay.js — butonul „✎" al pluginului dsh-addnotate-som.
 *
 * CE FACE: pune în colțul din dreapta-jos un buton „✎". Cu el poți:
 *   · selecta un element (hover = contur albastru, click = notiță);
 *   · desena o zonă (drag) când problema nu e un singur element;
 *   · scrie o notiță liberă, fără element.
 * Fiecare notiță pleacă la colectorul pluginului (`POST /dsh-addnotate-som/api/notes`),
 * care o scrie în `<workspace>/.dsh/annotations/queue.json` și regenerează
 * `ANNOTATIONS.md`. Agentul din acea sesiune o citește cu unealta `annotations`;
 * starea fiecărei notițe (`nou` → `în lucru` → `rezolvat`) apare în panou.
 *
 * DE UNDE SE ÎNCARCĂ: pluginul servește acest fișier la
 * `<DSH>/dsh-addnotate-som/overlay.js`. Într-o pagină se poate pune direct:
 *
 *   <script src="http://127.0.0.1:3079/dsh-addnotate-som/overlay.js"
 *           data-workspace="/cale/catre/proiect" data-token="..." defer></script>
 *
 * sau extensia Chrome îl injectează în orice pagină, fără modificarea aplicației.
 *
 * DE CE VANILLA, ȘI NU REACT: trebuie să meargă peste orice pagină (Next, Vite,
 * PHP, static) și să poată fi injectat cu un bookmarklet.
 *
 * CE CAPTUREAZĂ, ȘI DE CE ATÂT: scopul este ca agentul să nu fie nevoit să
 * întrebe „care element?". De aceea nota duce selectorul unic (data-testid → id →
 * cale cu :nth-of-type), numele componentei React (citit din fiber), stilurile
 * calculate care nu sunt implicite, poziția și contextul (rută, viewport, URL).
 * Regiunea desenată trimite și lista elementelor atinse.
 *
 * CE NU FACE: nu trimite nimic prin HTML și nu folosește `innerHTML` — tot
 * textul se pune cu `textContent`, iar stilurile sunt inline, ca Tailwind-ul sau
 * stilurile aplicației să nu poată strica panoul (și invers).
 *
 * DE CE UN STRAT DE SELECTARE, ȘI NU ASCULTĂTORI PE `document`: un control de
 * formular dezactivat nu primește deloc eveniment `click` — browserul îl suprimă
 * (spec HTML: „must prevent any click events … from being dispatched on the
 * element"). Prima variantă asculta `click` pe `document`, deci butoanele
 * dezactivate erau exact cele care NU puteau fi selectate: conturul de hover
 * apărea, iar click-ul nu făcea nimic. Acum, cât timp selectarea e pornită, un
 * dreptunghi invizibil stă peste pagină și primește el click-ul (e mereu activ),
 * iar elementul adevărat se află prin hit-testing cu `elementsFromPoint`, care nu
 * ține cont de `disabled` și nici de cine ar fi primit evenimentul.
 */
(function () {
  "use strict";

  var CONFIG = window.__ANNOTATE_CONFIG__;
  if (!CONFIG) {
    // Se încarcă cu <script src=".../overlay.js" data-workspace="..." data-token="...">:
    // atunci configurarea vine din atributele tagului, nu dintr-un global.
    var scriptTag = document.currentScript;
    if (!scriptTag) {
      var allScripts = document.getElementsByTagName("script");
      for (var s = allScripts.length - 1; s >= 0; s -= 1) {
        if (allScripts[s].src && allScripts[s].src.indexOf("overlay.js") >= 0) {
          scriptTag = allScripts[s];
          break;
        }
      }
    }
    CONFIG = {};
    if (scriptTag) {
      var data = scriptTag.dataset || {};
      CONFIG.workspace = data.workspace || "";
      CONFIG.token = data.token || "";
      CONFIG.tokenHeader = data.tokenHeader || "";
      CONFIG.prefix = data.prefix || "";
      CONFIG.endpoint = data.endpoint || "";
      if (!CONFIG.endpoint && scriptTag.src) {
        try {
          CONFIG.endpoint = new URL(scriptTag.src).origin + "/dsh-addnotate-som/api/notes";
        } catch (e) {
          /* origine nevalidă: rămâne implicitul relativ */
        }
      }
    }
  }
  CONFIG = CONFIG || {};
  var TOKEN = typeof CONFIG.token === "string" ? CONFIG.token : "";

  /*
   * Tot ce ține de unde se trimit notițele vine din afară
   * (`window.__ANNOTATE_CONFIG__`), ca același fișier să meargă în orice pagină:
   *   · `endpoint` dă adresa colectorului (implicit ruta pluginului DSH);
   *   · `workspace` dă workspace-ul DSH în care se scriu notițele (antet trimis
   *     la fiecare cerere; fără el serverul răspunde cu lista de workspace-uri);
   *   · `token` / `tokenHeader` dau credențiala, dacă serverul are una;
   *   · `prefix` dă id-urile elementelor puse în pagină.
   */
  var PREFIX =
    typeof CONFIG.prefix === "string" && CONFIG.prefix
      ? CONFIG.prefix
      : "dsh-addnotate";
  var ENDPOINT =
    typeof CONFIG.endpoint === "string" && CONFIG.endpoint
      ? CONFIG.endpoint
      : "/dsh-addnotate-som/api/notes";
  var WORKSPACE =
    typeof CONFIG.workspace === "string" ? CONFIG.workspace : "";
  var TOKEN_HEADER =
    typeof CONFIG.tokenHeader === "string" && CONFIG.tokenHeader
      ? CONFIG.tokenHeader
      : "x-annotate-token";

  // Marcajul e global și generic: o pagină încarcă un singur strat.
  if (window.__ANNOTATE_LOADED__) return;
  window.__ANNOTATE_LOADED__ = true;
  var Z = 2147483000;
  var TAGS = [
    ["bug", "defect"],
    ["design", "aspect"],
    ["copy", "text"],
    ["spacing", "spațiere"],
    ["data", "date"],
    ["idea", "idee"],
  ];
  var STATUS = {
    new: { label: "nou", color: "#f59e0b" },
    working: { label: "în lucru", color: "#38bdf8" },
    done: { label: "rezolvat", color: "#22c55e" },
  };
  var STYLE_KEYS = [
    "display", "position", "width", "height", "fontSize", "fontWeight",
    "lineHeight", "color", "backgroundColor", "backgroundImage", "border",
    "borderRadius", "padding", "margin", "gap", "flexDirection",
    "justifyContent", "alignItems", "gridTemplateColumns", "opacity",
    "overflow", "textAlign", "boxShadow", "transform",
  ];
  var SKIP_STYLE_VALUES = {
    "": 1, none: 1, normal: 1, auto: 1, "0px": 1, static: 1, visible: 1,
    "rgba(0, 0, 0, 0)": 1, "1": 1, "nowrap": 1,
  };

  var state = {
    mode: "idle", // idle | element | region
    notes: [],
    counts: { new: 0, working: 0, done: 0 },
    markdown: "",
    status: "",
    pending: null, // {payload, x, y}
    dragging: null,
    timer: null,
    showDone: true, // rezolvatele se ascund doar dacă omul cere asta
    busy: false, // o singură scriere în zbor, ca două clicuri rapide să nu se bată
    rendered: "", // semnătura ultimei redări, ca sondajul să nu reconstruiască degeaba
  };

  /* ---------------------------------------------------------------- helpers */

  function el(tag, styles, text) {
    var node = document.createElement(tag);
    if (styles) for (var key in styles) node.style[key] = styles[key];
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function button(label, styles) {
    var node = el("button", styles || {}, label);
    node.type = "button";
    return node;
  }

  /*
   * „E al nostru?" — verifică și popover-ul, nu doar containerul din colț.
   *
   * Popover-ul se atașează direct în `body` (ca să poată fi poziționat oriunde în
   * fereastră), deci NU este un descendent al lui `host`. Prima variantă verifica
   * doar `host`, iar click-ul pe „Trimite" era tratat ca un click pe un element de
   * adnotat: se deschidea un al doilea popover peste primul, iar notița scrisă se
   * pierdea. Reparat aici; testul care a prins-o este chiar fluxul manual.
   */
  function isOurs(node) {
    if (!node) return false;
    if (host && (node === host || host.contains(node))) return true;
    if (popover && (node === popover || popover.contains(node))) return true;
    if (picker && (node === picker || picker.contains(node))) return true;
    return false;
  }

  function escapeAttribute(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }

  function isUnique(selector) {
    try {
      return document.querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  }

  /* --------------------------------------------------------------- captures */

  function selectorFor(node) {
    if (!node || node.nodeType !== 1) return null;

    var testId = node.getAttribute("data-testid") || node.getAttribute("data-test");
    if (testId) return '[data-testid="' + escapeAttribute(testId) + '"]';
    if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) return "#" + node.id;

    var parts = [];
    var current = node;
    var depth = 0;
    while (current && current.nodeType === 1 && depth < 6 && current !== document.documentElement) {
      var part = current.tagName.toLowerCase();
      var name = current.getAttribute("name");
      var aria = current.getAttribute("aria-label");
      if (name) {
        part += '[name="' + escapeAttribute(name) + '"]';
      } else if (aria) {
        part += '[aria-label="' + escapeAttribute(aria) + '"]';
      } else if (current.parentElement) {
        var siblings = Array.prototype.filter.call(current.parentElement.children, function (child) {
          return child.tagName === current.tagName;
        });
        if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")";
      }
      parts.unshift(part);
      var candidate = parts.join(" > ");
      if (isUnique(candidate)) return candidate;
      current = current.parentElement;
      depth += 1;
    }
    return parts.join(" > ") || null;
  }

  /*
   * Numele componentelor React, citite din fiber-ul atașat nodului DOM.
   * Există doar în build-ul de dezvoltare — exact mediul în care trăiește
   * overlay-ul. Fără el, o notiță pe „butonul roșu" ar cere o căutare prin cod.
   *
   * COMPONENTELE INTERNE SE SCOP: lanțul citit din fiber urcă prin infrastructura
   * Next.js (`LayoutRouterContext`, `InnerLayoutRouter`, `SegmentViewNode`,
   * `RedirectErrorBoundary`…), care nu spune nimic despre unde se schimbă ceva.
   * Prima captură reală a arătat lanțul `Button › NameForm › SegmentViewNode ›
   * LayoutRouterContext › InnerLayoutRouter › RedirectErrorBoundary` — patru din
   * șase intrări erau zgomot. Filtru de mai jos păstrează componentele aplicației.
   */
  var INTERNAL_COMPONENTS = {
    SegmentViewNode: 1,
    LayoutRouter: 1,
    InnerLayoutRouter: 1,
    AppRouter: 1,
    ServerRoot: 1,
    HotReload: 1,
    ReactDevOverlay: 1,
    RenderFromTemplateContext: 1,
    RedirectErrorBoundary: 1,
    ErrorBoundary: 1,
    NotFoundBoundary: 1,
    LoadingBoundary: 1,
    HTTPAccessFallbackBoundary: 1,
  };

  function isInternalComponent(name) {
    if (INTERNAL_COMPONENTS[name]) return true;
    if (/(Context|Boundary)$/.test(name)) return true;
    return false;
  }

  function componentPath(node) {
    var out = [];
    var key = null;
    var keys = Object.keys(node);
    for (var i = 0; i < keys.length; i += 1) {
      if (keys[i].indexOf("__reactFiber$") === 0 || keys[i].indexOf("__reactInternalInstance$") === 0) {
        key = keys[i];
        break;
      }
    }
    if (!key) return out;

    var fiber = node[key];
    while (fiber && out.length < 6) {
      var type = fiber.type;
      var name = null;
      if (typeof type === "function") name = type.displayName || type.name || null;
      else if (type && typeof type === "object") name = type.displayName || type.name || null;
      if (name && /^[A-Z]/.test(name) && !isInternalComponent(name) && out.indexOf(name) === -1) {
        out.push(name);
      }
      fiber = fiber.return;
    }
    return out;
  }

  /*
   * Atributele care schimbă *sensul* elementului. `disabled` este cel care a și
   * impus lista: un buton dezactivat nu primește click, deci fără atributul din
   * notă nu se știa de ce nu răspunde. `formaction`/`href` spun unde duce un
   * buton, iar `type` deosebește un buton de trimitere de unul obișnuit.
   */
  var ATTR_KEYS = [
    "type", "disabled", "aria-disabled", "href", "formaction", "name",
    "value", "placeholder", "checked", "target",
  ];

  function attrsFor(node) {
    var out = {};
    var count = 0;
    for (var i = 0; i < ATTR_KEYS.length && count < 8; i += 1) {
      var key = ATTR_KEYS[i];
      var value = "";
      if (key === "disabled" || key === "checked") {
        if (node[key] === true) value = "true";
      } else {
        value = node.getAttribute(key) || "";
      }
      if (!value) continue;
      out[key] = String(value).slice(0, 120);
      count += 1;
    }
    return out;
  }

  function stylesFor(node) {
    var computed = window.getComputedStyle(node);
    var out = {};
    var count = 0;
    for (var i = 0; i < STYLE_KEYS.length && count < 24; i += 1) {
      var name = STYLE_KEYS[i];
      var value = computed[name];
      if (typeof value !== "string" || SKIP_STYLE_VALUES[value]) continue;
      out[name] = value.slice(0, 80);
      count += 1;
    }
    return out;
  }

  function describe(node) {
    var box = node.getBoundingClientRect();
    var text = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
    return {
      selector: selectorFor(node),
      tag: node.tagName.toLowerCase(),
      role: node.getAttribute("role"),
      name: node.getAttribute("aria-label") || node.getAttribute("title"),
      text: text ? text.slice(0, 160) : null,
      attrs: attrsFor(node),
      components: componentPath(node),
      styles: stylesFor(node),
      rect: {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
      },
    };
  }

  /*
   * Ce se află de fapt sub cursor, ignorându-mi propriile straturi.
   *
   * `event.target` nu este de încredere: stratul de selectare e deasupra, deci
   * ținta evenimentului sunt eu. `elementsFromPoint` întoarce toată stiva de
   * elemente din punctul respectiv, în ordinea desenării — primul care nu e al
   * meu este exact elementul pe care îl vede și omul, inclusiv când e un buton
   * dezactivat (hit-testing-ul nu ține cont de `disabled`).
   */
  function resolveTarget(x, y) {
    var stack =
      typeof document.elementsFromPoint === "function"
        ? document.elementsFromPoint(x, y)
        : [document.elementFromPoint(x, y)];
    for (var i = 0; i < stack.length; i += 1) {
      var node = stack[i];
      if (!node || isOurs(node)) continue;
      if (node === document.body || node === document.documentElement) continue;
      return node;
    }
    return null;
  }

  /** Elementele atinse de o zonă desenată — pentru „aici arată prost", nu „butonul X". */
  function elementsInRegion(region) {
    var found = [];
    var seen = {};
    var stepX = Math.max(40, region.width / 8);
    var stepY = Math.max(30, region.height / 6);
    for (var y = region.y + 4; y < region.y + region.height; y += stepY) {
      for (var x = region.x + 4; x < region.x + region.width; x += stepX) {
        var node = resolveTarget(x, y);
        if (!node) continue;
        var selector = selectorFor(node);
        if (!selector || seen[selector]) continue;
        seen[selector] = true;
        found.push(describe(node));
        if (found.length >= 6) return found;
      }
    }
    return found;
  }

  /* -------------------------------------------------------------------- UI */

  var host = el("div", {
    position: "fixed",
    right: "16px",
    bottom: "16px",
    zIndex: String(Z),
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: "8px",
    font: "13px/1.45 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
    color: "#e2e8f0",
    textAlign: "left",
  });
  host.id = PREFIX + "-host";

  var toggle = button("✎", {
    width: "42px",
    height: "42px",
    borderRadius: "999px",
    border: "1px solid rgba(148,163,184,.45)",
    background: "#0f172a",
    color: "#f8fafc",
    fontSize: "18px",
    cursor: "pointer",
    boxShadow: "0 8px 24px rgba(2,6,23,.45)",
  });
  toggle.title = "Adnotări (Alt+A selectează elementul)";

  var badge = el("span", {
    position: "absolute",
    top: "-4px",
    right: "-4px",
    minWidth: "18px",
    height: "18px",
    padding: "0 5px",
    borderRadius: "999px",
    background: "#f59e0b",
    color: "#1f2937",
    font: "600 11px/18px ui-sans-serif, system-ui, sans-serif",
    textAlign: "center",
    display: "none",
  });
  var toggleWrap = el("div", { position: "relative" });
  toggleWrap.appendChild(toggle);
  toggleWrap.appendChild(badge);

  var panel = el("div", {
    display: "none",
    width: "340px",
    maxHeight: "62vh",
    overflowY: "auto",
    padding: "12px",
    borderRadius: "12px",
    border: "1px solid rgba(148,163,184,.35)",
    background: "rgba(15,23,42,.96)",
    boxShadow: "0 18px 48px rgba(2,6,23,.55)",
    backdropFilter: "blur(6px)",
  });

  var panelHead = el("div", {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    marginBottom: "8px",
  });
  var panelTitle = el("strong", { fontSize: "13px" }, "Adnotări");
  var panelClose = button("✕", {
    background: "transparent",
    border: "0",
    color: "#94a3b8",
    cursor: "pointer",
    fontSize: "14px",
  });
  panelHead.appendChild(panelTitle);
  panelHead.appendChild(panelClose);

  function modeButton(label, mode) {
    var node = button(label, {
      flex: "1",
      padding: "6px 8px",
      borderRadius: "8px",
      border: "1px solid rgba(148,163,184,.35)",
      background: "transparent",
      color: "#e2e8f0",
      cursor: "pointer",
      fontSize: "12px",
    });
    node.dataset.mode = mode;
    node.addEventListener("click", function () {
      setMode(state.mode === mode ? "idle" : mode);
    });
    return node;
  }

  var modeRow = el("div", { display: "flex", gap: "6px", marginBottom: "8px" });
  modeRow.appendChild(modeButton("Element", "element"));
  modeRow.appendChild(modeButton("Zonă", "region"));
  modeRow.appendChild(modeButton("Notă", "note"));

  var hint = el("div", {
    minHeight: "16px",
    marginBottom: "8px",
    color: "#94a3b8",
    fontSize: "12px",
  });

  var statusLine = el("div", {
    marginBottom: "8px",
    color: "#94a3b8",
    fontSize: "11px",
    whiteSpace: "pre-wrap",
  });

  var list = el("div", { display: "flex", flexDirection: "column", gap: "8px" });
  var footer = el("div", { display: "flex", gap: "6px", marginTop: "10px" });
  var copyButton = button("Copiază Markdown", {
    flex: "1",
    padding: "6px 8px",
    borderRadius: "8px",
    border: "1px solid rgba(148,163,184,.35)",
    background: "transparent",
    color: "#e2e8f0",
    cursor: "pointer",
    fontSize: "12px",
  });
  var reloadButton = button("Reîncarcă", {
    padding: "6px 8px",
    borderRadius: "8px",
    border: "1px solid rgba(148,163,184,.35)",
    background: "transparent",
    color: "#e2e8f0",
    cursor: "pointer",
    fontSize: "12px",
  });
  footer.appendChild(copyButton);
  footer.appendChild(reloadButton);

  /*
   * Filtrul de rezolvate: implicit le arată pe toate, ca nimic să nu dispară
   * fără ca omul să fi cerut asta — dar le poate ascunde cu o bifă.
   */
  var doneToggleWrap = el("label", {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    marginTop: "10px",
    color: "#94a3b8",
    fontSize: "11px",
    cursor: "pointer",
  });
  var doneToggle = el("input", { width: "14px", height: "14px", cursor: "pointer" });
  doneToggle.type = "checkbox";
  doneToggle.checked = true;
  doneToggle.addEventListener("change", function () {
    state.showDone = doneToggle.checked;
    render();
  });
  doneToggleWrap.appendChild(doneToggle);
  doneToggleWrap.appendChild(el("span", null, "Arată și adnotările rezolvate"));

  panel.appendChild(panelHead);
  panel.appendChild(modeRow);
  panel.appendChild(hint);
  panel.appendChild(statusLine);
  panel.appendChild(list);
  panel.appendChild(doneToggleWrap);
  panel.appendChild(footer);
  host.appendChild(panel);
  host.appendChild(toggleWrap);

  var highlight = el("div", {
    position: "fixed",
    display: "none",
    pointerEvents: "none",
    border: "2px solid #38bdf8",
    background: "rgba(56,189,248,.16)",
    borderRadius: "4px",
    zIndex: String(Z - 1),
  });

  var regionBox = el("div", {
    position: "fixed",
    display: "none",
    pointerEvents: "none",
    border: "2px dashed #f59e0b",
    background: "rgba(245,158,11,.14)",
    zIndex: String(Z - 1),
  });

  /*
   * Stratul de selectare: un dreptunghi invizibil peste toată pagina, vizibil
   * doar cât timp modul este „element" sau „zonă". El primește click-ul, deci
   * ținta nu mai depinde de ce eveniment ar fi trimis browserul elementului de
   * dedesubt — un buton dezactivat nu trimite niciunul.
   */
  var picker = el("div", {
    position: "fixed",
    left: "0",
    top: "0",
    right: "0",
    bottom: "0",
    display: "none",
    cursor: "crosshair",
    background: "transparent",
    zIndex: String(Z - 2),
  });
  picker.id = PREFIX + "-picker";

  var popover = null;

  function mount() {
    document.body.appendChild(picker);
    document.body.appendChild(host);
    document.body.appendChild(highlight);
    document.body.appendChild(regionBox);
  }

  function setMode(mode) {
    state.mode = mode;
    highlight.style.display = "none";
    regionBox.style.display = "none";
    state.dragging = null;
    picker.style.display = mode === "element" || mode === "region" ? "block" : "none";
    closePopover();
    hint.textContent =
      mode === "element"
        ? "Click pe elementul care trebuie schimbat. Esc anulează."
        : mode === "region"
          ? "Trage un dreptunghi peste zona problematică. Esc anulează."
          : mode === "note"
            ? "Scrie o notiță fără să alegi un element. Esc anulează."
            : "Alt+A pornește selectarea de elemente.";
    for (var i = 0; i < modeRow.children.length; i += 1) {
      var node = modeRow.children[i];
      var active = node.dataset.mode === mode;
      node.style.background = active ? "rgba(56,189,248,.22)" : "transparent";
      node.style.borderColor = active ? "#38bdf8" : "rgba(148,163,184,.35)";
    }
    if (mode === "note") openPopover({ target: null, region: null }, window.innerWidth / 2, 120);
  }

  /*
   * Ce anume face panoul să arate altfel. Sondajul rulează la 5 secunde cât
   * timp panoul e deschis, iar prima variantă reconstruia toată lista la fiecare
   * pas: nodurile vechi erau înlocuite, deci un clic care nimerea exact peste
   * reîmprospătare se pierdea (mousedown pe un nod, mouseup pe altul), iar
   * selecția și hover-ul din panou se resetau singure. Acum redeschiderea se
   * face doar când chiar s-a schimbat ceva.
   */
  function signature() {
    return (
      String(state.showDone) +
      "|" +
      state.notes
        .map(function (note) {
          return note.id + ":" + note.status + ":" + (note.resolution || "");
        })
        .join(",")
    );
  }

  function render() {
    var sig = signature();
    if (sig === state.rendered) {
      if (state.status) statusLine.textContent = state.status;
      return;
    }
    state.rendered = sig;

    var all = state.notes;
    var visible = state.showDone
      ? all
      : all.filter(function (note) {
          return note.status !== "done";
        });
    panelTitle.textContent =
      "Adnotări (" +
      visible.length +
      (visible.length === all.length ? "" : " din " + all.length) +
      ")";
    list.textContent = "";

    var openCount = state.counts.new || 0;
    badge.style.display = openCount > 0 ? "block" : "none";
    badge.textContent = String(openCount);

    if (all.length === 0) {
      list.appendChild(
        el("div", { color: "#64748b", fontSize: "12px" }, "Nicio adnotare încă."),
      );
    } else if (visible.length === 0) {
      list.appendChild(
        el(
          "div",
          { color: "#64748b", fontSize: "12px" },
          "Toate adnotările sunt rezolvate. Bifează mai jos ca să le vezi.",
        ),
      );
    }

    visible
      .slice()
      .reverse()
      .forEach(function (note) {
        var meta = STATUS[note.status] || STATUS.new;
        var card = el("div", {
          padding: "8px",
          borderRadius: "8px",
          border: "1px solid rgba(148,163,184,.25)",
          background: "rgba(2,6,23,.5)",
        });
        var head = el("div", {
          display: "flex",
          alignItems: "center",
          gap: "6px",
          marginBottom: "4px",
          fontSize: "11px",
          color: "#94a3b8",
        });
        var dot = el("span", {
          width: "8px",
          height: "8px",
          borderRadius: "999px",
          background: meta.color,
          display: "inline-block",
        });
        head.appendChild(dot);
        head.appendChild(el("span", { color: meta.color, fontWeight: "600" }, meta.label));
        head.appendChild(el("span", null, note.id + " · " + note.tag));
        card.appendChild(head);
        card.appendChild(el("div", { fontSize: "12px", color: "#e2e8f0" }, note.note));
        if (typeof note.resolution === "string" && note.resolution !== "") {
          card.appendChild(
            el("div", {
              marginTop: "6px",
              padding: "6px 8px",
              borderLeft: "2px solid #22c55e",
              borderRadius: "4px",
              background: "rgba(34,197,94,.10)",
              color: "#bbf7d0",
              fontSize: "12px",
            }, note.resolution),
          );
        }
        if (note.target && note.target.selector) {
          card.appendChild(
            el("div", {
              marginTop: "4px",
              font: "11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace",
              color: "#7dd3fc",
              wordBreak: "break-all",
            }, note.target.selector),
          );
        }
        card.appendChild(noteActions(note));
        list.appendChild(card);
      });

    if (state.status) statusLine.textContent = state.status;
  }

  /*
   * Controalele unei notițe: cele trei stări, plus ștergerea.
   *
   * DE CE ÎN PANOU, ȘI NU DOAR PRIN API: prima notiță reală a fost o întrebare
   * la care s-a răspuns în chat, iar omul a rămas cu ea în listă și fără niciun
   * mod de a o închide sau de a scăpa de ea. Un canal care doar adună nu e
   * suficient; trebuie să poți și închide.
   */
  function noteActions(note) {
    var row = el("div", {
      display: "flex",
      alignItems: "center",
      gap: "4px",
      marginTop: "8px",
    });
    Object.keys(STATUS).forEach(function (key) {
      var meta = STATUS[key];
      var active = note.status === key;
      var chip = button(meta.label, {
        padding: "3px 7px",
        borderRadius: "999px",
        border: "1px solid " + (active ? meta.color : "rgba(148,163,184,.3)"),
        background: active ? "rgba(148,163,184,.16)" : "transparent",
        color: active ? meta.color : "#94a3b8",
        cursor: "pointer",
        fontSize: "11px",
      });
      chip.title = active ? "Starea de acum" : "Marchează ca „" + meta.label + "”";
      chip.addEventListener("click", function () {
        if (active) return;
        setStatus(note.id, key, meta.label);
      });
      row.appendChild(chip);
    });
    row.appendChild(el("span", { flex: "1" }));
    var remove = button("Șterge", {
      padding: "3px 7px",
      borderRadius: "999px",
      border: "1px solid rgba(248,113,113,.45)",
      background: "transparent",
      color: "#fca5a5",
      cursor: "pointer",
      fontSize: "11px",
    });
    remove.title = "Scoate adnotarea din coadă";
    remove.addEventListener("click", function () {
      removeAnnotation(note);
    });
    row.appendChild(remove);
    return row;
  }

  function toast(message) {
    state.status = message;
    statusLine.textContent = message;
  }

  /* --------------------------------------------------------------- network */

  function headers() {
    var out = { "content-type": "application/json" };
    if (TOKEN) out[TOKEN_HEADER] = TOKEN;
    return out;
  }

  /*
   * Workspace-ul călătorește ca parametru de query, nu ca antet: drumurile pot
   * conține diacritice sau spații (mai ales pe Windows), iar un antet HTTP
   * acceptă doar ASCII. Encodarea URL-ului rezolvă ambele.
   */
  function apiUrl(url) {
    if (!WORKSPACE) return url;
    return url + (url.indexOf("?") === -1 ? "?" : "&") + "workspace=" + encodeURIComponent(WORKSPACE);
  }

  /*
   * Un singur punct de rețea. O pagină obișnuită folosește `fetch`; extensia
   * Chrome pune `window.__ADDNOTATE_TRANSPORT__` (o funcție care trimite cererea
   * prin service worker), ca pagina să nu aibă nevoie de CORS și nici tokenul să
   * nu ajungă în lumea paginii. Ambele întorc `{ ok, body }`.
   */
  function api(method, url, body) {
    var transport = window.__ADDNOTATE_TRANSPORT__;
    if (typeof transport === "function") {
      return Promise.resolve(
        transport({ method: method, url: url, body: body, headers: headers() }),
      ).then(function (result) {
        return { ok: !!result.ok, body: result.body || {} };
      });
    }
    return fetch(url, {
      method: method,
      headers: headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    }).then(function (response) {
      return response.json().then(
        function (payload) { return { ok: response.ok, body: payload }; },
        function () { return { ok: response.ok, body: {} }; },
      );
    });
  }

  function failure(result) {
    var body = result.body || {};
    return new Error(body.error ? String(body.error) : "eroare de la colector");
  }

  function refresh() {
    return api("GET", apiUrl(ENDPOINT))
      .then(function (result) {
        if (!result.ok) throw failure(result);
        var body = result.body || {};
        state.notes = Array.isArray(body.notes) ? body.notes : [];
        state.counts = body.counts || { new: 0, working: 0, done: 0 };
        state.markdown = typeof body.markdown === "string" ? body.markdown : "";
        state.status = "";
        render();
      })
      .catch(function (error) {
        toast("Colectorul nu răspunde: " + error.message);
      });
  }

  /*
   * O singură scriere în zbor: două clicuri rapide pe stări diferite ar trimite
   * două PATCH-uri care citesc aceeași coadă și ultimul câștigă la întâmplare.
   * `busy` le serializează, iar serverul rescrie tot fișierul la fiecare pas.
   */
  function mutate(patch, done) {
    if (state.busy) return;
    state.busy = true;
    api("PATCH", apiUrl(ENDPOINT), patch)
      .then(function (result) {
        if (!result.ok) throw failure(result);
        state.busy = false;
        return refresh().then(function () {
          if (done) toast(done);
        });
      })
      .catch(function (error) {
        state.busy = false;
        toast("Nu am putut schimba starea: " + error.message);
      });
  }

  function setStatus(id, status, label) {
    mutate({ id: id, status: status }, "Marcat: " + label + ".");
  }

  function removeAnnotation(note) {
    if (state.busy) return;
    if (!window.confirm("Ștergi adnotarea „" + note.note + "”?")) return;
    state.busy = true;
    api("DELETE", apiUrl(ENDPOINT + "?id=" + encodeURIComponent(note.id)))
      .then(function (result) {
        if (!result.ok) throw failure(result);
        state.busy = false;
        return refresh().then(function () {
          toast("Adnotarea a fost ștearsă.");
        });
      })
      .catch(function (error) {
        state.busy = false;
        toast("Nu am putut șterge: " + error.message);
      });
  }

  function submit(payload) {
    toast("Se trimite…");
    api("POST", apiUrl(ENDPOINT), payload)
      .then(function (result) {
        if (!result.ok) {
          toast("Refuzat: " + (result.body && result.body.error ? result.body.error : "necunoscut"));
          return;
        }
        toast("Salvat: " + result.body.id);
        closePopover();
        setMode("idle");
        refresh();
      })
      .catch(function (error) {
        toast("Nu am putut trimite: " + error.message);
      });
  }

  /* -------------------------------------------------------------- popovers */

  function closePopover() {
    if (popover && popover.parentNode) popover.parentNode.removeChild(popover);
    popover = null;
    state.pending = null;
  }

  function openPopover(capture, x, y) {
    closePopover();
    state.pending = capture;

    var width = 320;
    var left = Math.max(8, Math.min(window.innerWidth - width - 8, x + 12));
    var top = Math.max(8, Math.min(window.innerHeight - 220, y + 12));

    popover = el("div", {
      position: "fixed",
      left: left + "px",
      top: top + "px",
      width: width + "px",
      padding: "10px",
      borderRadius: "10px",
      border: "1px solid rgba(148,163,184,.4)",
      background: "rgba(15,23,42,.98)",
      boxShadow: "0 18px 48px rgba(2,6,23,.6)",
      zIndex: String(Z),
      font: "13px/1.45 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
      color: "#e2e8f0",
    });

    var target = capture.target;
    var meta = el("div", {
      marginBottom: "6px",
      font: "11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace",
      color: "#7dd3fc",
      wordBreak: "break-all",
    }, target && target.selector
      ? target.selector
      : capture.region
        ? "zonă " + capture.region.width + "×" + capture.region.height
        : "notă liberă");
    popover.appendChild(meta);

    var area = el("textarea", {
      width: "100%",
      minHeight: "72px",
      padding: "6px",
      borderRadius: "8px",
      border: "1px solid rgba(148,163,184,.4)",
      background: "#020617",
      color: "#f8fafc",
      font: "13px/1.4 ui-sans-serif, system-ui, sans-serif",
      resize: "vertical",
      boxSizing: "border-box",
    });
    area.placeholder = "Ce nu e în regulă aici? (Ctrl+Enter trimite)";
    popover.appendChild(area);

    var tags = el("select", {
      width: "100%",
      marginTop: "6px",
      padding: "5px",
      borderRadius: "8px",
      border: "1px solid rgba(148,163,184,.4)",
      background: "#020617",
      color: "#f8fafc",
      fontSize: "12px",
    });
    TAGS.forEach(function (entry) {
      var option = el("option", null, entry[1] + " (" + entry[0] + ")");
      option.value = entry[0];
      tags.appendChild(option);
    });
    popover.appendChild(tags);

    var actions = el("div", { display: "flex", gap: "6px", marginTop: "8px" });
    var send = button("Trimite", {
      flex: "1",
      padding: "7px 10px",
      borderRadius: "8px",
      border: "1px solid #38bdf8",
      background: "rgba(56,189,248,.22)",
      color: "#f8fafc",
      cursor: "pointer",
      fontWeight: "600",
    });
    var cancel = button("Anulează", {
      padding: "7px 10px",
      borderRadius: "8px",
      border: "1px solid rgba(148,163,184,.35)",
      background: "transparent",
      color: "#e2e8f0",
      cursor: "pointer",
    });
    actions.appendChild(send);
    actions.appendChild(cancel);
    popover.appendChild(actions);

    function sendNow() {
      var note = area.value.trim();
      if (!note) {
        area.focus();
        return;
      }
      submit({
        note: note,
        tag: tags.value,
        route: window.location.pathname,
        url: window.location.href,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        target: capture.target,
        region: capture.region,
      });
    }

    send.addEventListener("click", sendNow);
    cancel.addEventListener("click", closePopover);
    area.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) sendNow();
      if (event.key === "Escape") closePopover();
    });

    document.body.appendChild(popover);
    area.focus();
  }

  /* --------------------------------------------------------------- events */

  function onPointerMove(event) {
    if (state.mode === "element") {
      var node = resolveTarget(event.clientX, event.clientY);
      if (!node) {
        highlight.style.display = "none";
        hint.textContent = "Niciun element sub cursor.";
        return;
      }
      var box = node.getBoundingClientRect();
      highlight.style.display = "block";
      highlight.style.left = box.x + "px";
      highlight.style.top = box.y + "px";
      highlight.style.width = box.width + "px";
      highlight.style.height = box.height + "px";
      var selector = selectorFor(node);
      var attrs = attrsFor(node);
      hint.textContent =
        (selector || "element fără selector stabil") + (attrs.disabled ? " · dezactivat" : "");
      return;
    }

    if (state.mode === "region" && state.dragging) {
      var drag = state.dragging;
      var region = {
        x: Math.min(drag.x, event.clientX),
        y: Math.min(drag.y, event.clientY),
        width: Math.abs(event.clientX - drag.x),
        height: Math.abs(event.clientY - drag.y),
      };
      drag.region = region;
      regionBox.style.display = "block";
      regionBox.style.left = region.x + "px";
      regionBox.style.top = region.y + "px";
      regionBox.style.width = region.width + "px";
      regionBox.style.height = region.height + "px";
    }
  }

  /*
   * Selectarea se face pe `pointerdown`, nu pe `click`: este primul eveniment al
   * gestului, deci elementul e ales înainte ca vreo acțiune a paginii să poată
   * porni, iar `preventDefault` oprește și schimbarea de focus (altfel textarea
   * din popover ar pierde focusul imediat după deschidere).
   */
  function onPickerDown(event) {
    event.preventDefault();

    if (state.mode === "element") {
      var node = resolveTarget(event.clientX, event.clientY);
      if (!node) return;
      highlight.style.display = "none";
      openPopover({ target: describe(node), region: null }, event.clientX, event.clientY);
      return;
    }

    if (state.mode === "region") {
      state.dragging = { x: event.clientX, y: event.clientY, region: null };
    }
  }

  function onPickerUp() {
    if (!state.dragging) return;
    var drag = state.dragging;
    state.dragging = null;
    var region = drag.region;
    regionBox.style.display = "none";
    if (!region || region.width < 8 || region.height < 8) return;
    openPopover(
      { target: null, region: region, regionTargets: elementsInRegion(region) },
      region.x + region.width / 2,
      region.y + region.height / 2,
    );
  }

  function onKeyDown(event) {
    if (event.key === "Escape") {
      setMode("idle");
      return;
    }
    if (event.altKey && (event.key === "a" || event.key === "A")) {
      event.preventDefault();
      setMode(state.mode === "element" ? "idle" : "element");
    }
  }

  toggle.addEventListener("click", function () {
    var open = panel.style.display !== "none";
    panel.style.display = open ? "none" : "block";
    if (!open) refresh();
  });
  panelClose.addEventListener("click", function () {
    panel.style.display = "none";
  });
  copyButton.addEventListener("click", function () {
    var text = state.markdown;
    if (!text) {
      toast("Nu am ce copia încă.");
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { toast("Markdown copiat."); },
        function () { toast("Copierea a fost refuzată de browser."); },
      );
    } else {
      toast("Browserul nu permite copierea automată.");
    }
  });
  reloadButton.addEventListener("click", refresh);

  /* Pointer Events sunt peste tot în browserele vizate; `mouse*` rămâne plasa de
     siguranță pentru un browser vechi, nu o a doua cale de cod. */
  var hasPointer = typeof window.PointerEvent === "function";
  var pointerMoveEvent = hasPointer ? "pointermove" : "mousemove";
  var pointerDownEvent = hasPointer ? "pointerdown" : "mousedown";
  var pointerUpEvent = hasPointer ? "pointerup" : "mouseup";

  function start() {
    mount();
    render();
    document.addEventListener("keydown", onKeyDown, true);
    picker.addEventListener(pointerMoveEvent, onPointerMove);
    picker.addEventListener(pointerDownEvent, onPickerDown);
    picker.addEventListener(pointerUpEvent, onPickerUp);
    refresh();
    state.timer = window.setInterval(function () {
      if (panel.style.display !== "none") refresh();
    }, 5000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
