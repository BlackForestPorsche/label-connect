/* global globalThis */
/**
 * Heuristic AllData Manage Online scrape. Fail closed — empty fields mean skip.
 * Tighten selectors after a live DevTools pass (no Manjaro GUI automation).
 *
 * Label payload is lastName + model only. Never scrape VIN, license plate, or
 * account # into either field; a 1–2 letter state/region code (CA) is never a model. Last name strips first initial
 * ("J. Whatcott", "LWhatcott" → "Whatcott").
 */
(function (root) {
  const api = root.AllDataRoLabels || (root.AllDataRoLabels = {});

  const PORSCHE_MODELS = [
    "911",
    "718",
    "Boxster",
    "Cayman",
    "Cayenne",
    "Macan",
    "Panamera",
    "Taycan",
    "Carrera",
    "Targa",
    "Turbo",
    "GT3",
    "GT4",
    "GTS",
  ];

  /** US states, DC/territories, Canadian provinces — a 2-letter code is never a model. */
  const STATE_CODES = new Set(
    (
      "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC " +
      "ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR VI GU AS MP " +
      "AB BC MB NB NL NS NT NU ON PE QC SK YT"
    ).split(" "),
  );

  const KNOWN_MAKES = new Set(
    (
      "porsche audi bmw mercedes mercedes-benz mini volkswagen vw volvo jaguar ford chevrolet chevy " +
      "dodge jeep chrysler ram gmc cadillac buick lincoln toyota lexus honda acura nissan infiniti mazda subaru " +
      "mitsubishi hyundai kia genesis tesla fiat alfa_romeo maserati ferrari lamborghini bentley aston_martin " +
      "mclaren lotus saab suzuki scion pontiac saturn oldsmobile mercury land_rover rover international isuzu " +
      "smart datsun hummer plymouth"
    ).split(" "),
  );
  const COMPOUND_MAKE_RE = /\b(land|alfa|aston)[\s-]+(rover|romeo|martin)\b/gi;
  /** First word of a two-word model ("Grand Cherokee", "Range Rover", "Model 3"). */
  const MODEL_PREFIX_WORDS = new Set(["grand", "range", "model", "new", "town", "santa", "park"]);

  /** Labels/values that must never become lastName or model (AllData Work screen). */
  const FIELD_NOISE_LABEL_RE =
    /^\s*(license\s*plate|lic(?:ense)?\.?\s*pl(?:ate)?\.?|plate\s*#?|tag\s*#?|account\s*(?:#|no\.?|number)?|acct\.?\s*#?|stock\s*#?|phone|cell|mobile|email|e-?mail|vin|mileage|odometer|unit\s*#?)\s*:?\s*$/i;
  const FIELD_NOISE_HINT_RE =
    /\b(license\s*plate|lic(?:ense)?\.?\s*pl(?:ate)?|plate\s*#|account\s*#|acct\.?\s*#|stock\s*#|vin)\b/i;

  function visibleText(el) {
    if (!el) return "";
    const style = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
    if (style && (style.visibility === "hidden" || style.display === "none")) return "";
    return String(el.innerText || el.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function controlLabel(el) {
    if (!el) return "";
    // Do NOT include input.value here — it made /name/i match arbitrary filled fields
    // and let VIN / codes bleed into customer scrapes.
    const bits = [
      el.getAttribute?.("aria-label"),
      el.getAttribute?.("title"),
      el.getAttribute?.("placeholder"),
      el.getAttribute?.("data-testid"),
      el.getAttribute?.("name"),
      el.getAttribute?.("id"),
      visibleText(el),
    ];
    return bits.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }

  function isKnownPorscheModel(value) {
    const text = String(value || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return false;
    return PORSCHE_MODELS.some((model) => new RegExp(`^${model}$`, "i").test(text));
  }

  /** VIN label or 17-char VIN — never treat as last name or model. */
  function isVinNoise(value) {
    const text = String(value || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return false;
    if (/^vin:?$/i.test(text)) return true;
    if (/^vin\s*:/i.test(text)) return true;
    const compact = text.replace(/[\s-]/g, "");
    if (/^[A-HJ-NPR-Z0-9]{17}$/i.test(compact)) return true;
    return false;
  }

  function digitTokensAreModelCodes(text) {
    const digitTokens = text.split(/[\s,]+/).filter((t) => /\d/.test(t) && !/^(?:19|20)\d{2}$/.test(t));
    return digitTokens.length > 0 && digitTokens.every((t) => NUMERIC_MODELS.has(t) || isModelCode(t));
  }

  /**
   * License plate / account # / similar Work-screen fields — never lastName or model.
   * Broad `[class*='row']` association was picking these as Customer/Model values.
   */
  function isPlateOrAccountNoise(value) {
    const text = String(value || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return false;
    if (FIELD_NOISE_LABEL_RE.test(text)) return true;
    if (/^(license\s*plate|account\s*#?|acct\.?\s*#?)\b/i.test(text)) return true;
    if (isKnownPorscheModel(text)) return false;
    // GLC300 / RX350 / M340i are real model codes that look like a short plate. Plates are
    // excluded by caption and by the plates collected from the page, not by shape alone.
    if (!/\s/.test(text) && /^[A-Za-z]/.test(text) && isModelCode(text)) return false;
    if (/\s/.test(text) && /^[A-Za-z]/.test(text) && digitTokensAreModelCodes(text)) return false;
    if (/^[A-Z]?[a-z]{2,}\s+(?:\d{1,3}|[1-4]500)$/.test(text)) return false;
    const compact = text.replace(/[\s-]/g, "");
    // Account-like: optional letter prefix + 4+ digits, or pure digit id.
    if (/^[A-Z]?\d{4,}$/i.test(compact)) return true;
    // Plate-like: 5–8 alnum with at least one digit (not a known model).
    if (/^(?=.*\d)[A-Z0-9]{5,8}$/i.test(compact)) return true;
    return false;
  }

  function isScrapeNoise(value) {
    return isVinNoise(value) || isPlateOrAccountNoise(value);
  }

  /** "CA", "Tx.", or any 1–2 letter token: a state/region code or trim letter, never a model. */
  function isStateOrRegionNoise(value) {
    const text = String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\.$/, "");
    if (!text) return false;
    if (STATE_CODES.has(text.toUpperCase())) return true;
    return /^[A-Za-z]{1,2}$/.test(text);
  }

  /** "Anytown, CA 92101" / "CA 92101" — address blobs must not feed the model scrape. */
  function looksLikeAddress(value) {
    const text = String(value || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return false;
    if (/\b\d{5}(?:-\d{4})?\b/.test(text)) return true;
    return /,\s*[A-Za-z]{2}\b\.?\s*$/.test(text) && STATE_CODES.has(text.slice(-2).toUpperCase());
  }

  let activeValueGuard = null;
  let activePlates = null;

  /**
   * Last name only — strip "LAST, FIRST", leading "J." / "J ", trailing bare
   * initial, and glued shop codes like "LWhatcott" → "Whatcott".
   */
  function lastNameFromFull(name) {
    let text = String(name || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return "";
    if (isScrapeNoise(text)) return "";
    if (text.includes(",")) {
      text = text.split(",")[0].trim();
    }
    text = text.replace(/^[A-Za-z]\.?\s+/, "").replace(/^[A-Za-z]\.(?=[A-Za-z])/, "");
    // Glued first initial + PascalCase last ("LWhatcott") — not "McDonald".
    if (/^[A-Z][A-Z][a-z]/.test(text) && !/\s/.test(text)) {
      text = text.slice(1);
    }
    const parts = text.split(" ").filter(Boolean);
    if (!parts.length) return "";
    if (parts.length > 1 && /^[A-Za-z]\.?$/.test(parts[parts.length - 1])) {
      parts.pop();
    }
    const last = parts[parts.length - 1] || "";
    if (isScrapeNoise(last) || /^vin:?$/i.test(last)) return "";
    // Last names are letters (hyphen/apostrophe ok) — reject digit codes.
    if (/\d/.test(last)) return "";
    return last;
  }

  /** Captions of fields that must never feed lastName/model (plate, plate state, VIN, account …). */
  const NOISE_CAPTION_RE =
    /\b(license|licence|plate|lic\.?\s*#|tag\s*#?|vin|account|acct|stock\s*#|plate\s*state|lic\.?\s*state|state|province|zip|postal|odometer|mileage|phone|email)\b/i;
  const PLATE_CAPTION_RE =
    /^\s*(license\s*plate|licence\s*plate|lic(?:ense)?\.?\s*pl(?:ate)?\.?|plate|tag|lic\.?)\s*(?:#|no\.?|number)?\s*[*:]?\s*$/i;

  function shortCaption(text) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    return t && t.length <= 40 ? t : "";
  }

  /** Every caption we can tie to this control: attrs, label[for], wrapping label, nearby label text. */
  function captionsForControl(input) {
    const caps = [controlLabel(input)];
    const near = [];
    const doc = input.ownerDocument;
    const id = input.getAttribute?.("id");
    if (id && doc?.querySelectorAll) {
      for (const lab of doc.querySelectorAll("label[for]")) {
        if (lab.getAttribute("for") === id) near.push(visibleText(lab));
      }
    }
    const wrap = input.closest?.("label");
    if (wrap) near.push(visibleText(wrap));
    const labelledBy = input.getAttribute?.("aria-labelledby");
    if (labelledBy && doc?.getElementById) {
      for (const part of labelledBy.split(/\s+/)) near.push(visibleText(doc.getElementById(part)));
    }
    const prev = input.previousElementSibling;
    if (prev && !/^(INPUT|SELECT|TEXTAREA)$/.test(prev.tagName)) near.push(shortCaption(visibleText(prev)));
    // Row-lead and table-label captions are only a fallback: in a flat row ("Plate [..] Model [..]")
    // the lead belongs to the first field, and must not mark the Model input as the plate.
    if (!near.some(Boolean)) {
      const parent = input.parentElement;
      const lead = parent?.firstElementChild;
      if (lead && lead !== input && !lead.contains(input) && !/^(INPUT|SELECT|TEXTAREA)$/.test(lead.tagName)) {
        near.push(shortCaption(visibleText(lead)));
      }
      if (parent && /^(TD|TH|DD)$/.test(parent.tagName) && parent.previousElementSibling) {
        near.push(shortCaption(visibleText(parent.previousElementSibling)));
      }
    }
    return caps.concat(near).filter(Boolean);
  }

  function isNoiseControl(input) {
    return captionsForControl(input).some(
      (cap) => NOISE_CAPTION_RE.test(cap) || FIELD_NOISE_HINT_RE.test(cap) || /^vin\b/i.test(cap),
    );
  }

  function isPlateControl(input) {
    return captionsForControl(input).some(
      (cap) => PLATE_CAPTION_RE.test(cap) || /\b(license|licence)\s*plate\b/i.test(cap),
    );
  }

  /** Plate strings shown on the Work screen (any layout) so a model candidate can be checked against them. */
  function collectPlates(doc) {
    const plates = new Set();
    const add = (raw) => {
      const text = String(raw || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 16) return;
      plates.add(text.replace(/[\s-]/g, "").toUpperCase());
      for (const part of text.split(/[\s-]+/)) {
        if (part.length >= 2) plates.add(part.toUpperCase());
      }
    };
    for (const input of collectMatching(doc, "input, select, textarea")) {
      if (isPlateControl(input)) add(input.value);
    }
    for (const node of collectMatching(doc, "label, span, div, th, td, dt, dd, strong, b, p")) {
      const label = visibleText(node);
      if (!label || label.length > 60 || node.children?.length) continue;
      if (PLATE_CAPTION_RE.test(label)) {
        const sib = node.nextElementSibling;
        if (sib) {
          const input = sib.matches?.("input, select, textarea") ? sib : sib.querySelector?.("input, select, textarea");
          add(input ? input.value : visibleText(sib));
        }
        continue;
      }
      const inline = /^(?:license\s*plate|licence\s*plate|plate|tag|lic\.?\s*pl(?:ate)?\.?)\s*(?:#|no\.?)?\s*[:#]\s*(.+)$/i.exec(label);
      if (inline) add(inline[1]);
    }
    return plates;
  }

  function isKnownPlate(value) {
    if (!activePlates || !activePlates.size) return false;
    const text = String(value || "").replace(/\s+/g, " ").trim().toUpperCase();
    if (!text) return false;
    return activePlates.has(text.replace(/[\s-]/g, "")) || activePlates.has(text);
  }

  function acceptFieldValue(v) {
    const text = String(v || "").trim();
    if (!text || isScrapeNoise(text)) return "";
    if (activeValueGuard && !activeValueGuard(text)) return "";
    return text;
  }

  /** Label-only text (no value) — allow trailing * / required marks. */
  function isExactFieldLabel(text, labelRe) {
    const t = String(text || "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\s*[*†‡]\s*$/, "")
      .replace(/\s*:\s*$/, "");
    return Boolean(t && labelRe.test(t));
  }

  /**
   * Value after "Label:" on the same node ("Customer: Whatcott").
   * Only short leftovers — never a whole Work-screen blob. Plate/account still rejected.
   */
  function valueAfterLabelPrefix(text, labelRe) {
    const raw = String(text || "").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    const m = labelRe.exec(raw);
    if (!m || m.index !== 0) return "";
    const rest = raw
      .slice(m[0].length)
      .replace(/^[\s*:·\-–—]+/, "")
      .trim();
    if (!rest || rest.length > 48) return "";
    if (FIELD_NOISE_HINT_RE.test(rest) || /^\s*vin\b/i.test(rest)) return "";
    // Single field value only (not "Name Plate Account" composites).
    if (rest.split(/\s+/).length > 4) return "";
    return acceptFieldValue(rest);
  }

  function firstCleanInputValue(root) {
    if (!root?.querySelectorAll) return "";
    const inputs = root.querySelectorAll("input, select, textarea");
    for (const input of inputs) {
      if (isNoiseControl(input)) continue;
      if (!String(input.value || "").trim()) continue;
      const v = acceptFieldValue(input.value);
      if (v) return v;
    }
    return "";
  }

  /**
   * Pull a value from a field wrapper. Broad `[class*='row']` is allowed again
   * (AllData often uses it) but plate/account inputs and noise text are rejected
   * — that is what 0.1.20 was trying to stop, not the wrapper itself.
   */
  function valueFromFieldWrapper(row, labelText) {
    if (!row) return "";
    // td/th tables: value cell next to the label cell.
    if (row.tagName === "TD" || row.tagName === "TH") {
      const cellSibling = row.nextElementSibling;
      if (cellSibling) {
        const fromInput = firstCleanInputValue(cellSibling);
        if (fromInput) return fromInput;
        const cellText = visibleText(cellSibling);
        const v = acceptFieldValue(cellText);
        if (v) return v;
      }
    }
    if (row.tagName === "DT") {
      const dd = row.nextElementSibling;
      if (dd && dd.tagName === "DD") {
        const fromInput = firstCleanInputValue(dd);
        if (fromInput) return fromInput;
        const v = acceptFieldValue(visibleText(dd));
        if (v) return v;
      }
    }

    const fromInput = firstCleanInputValue(row);
    if (fromInput) return fromInput;

    // Whole-row text only when it does not also advertise plate/account/VIN.
    const rowText = visibleText(row);
    if (/^\s*vin\b/i.test(rowText) || FIELD_NOISE_HINT_RE.test(rowText)) {
      return "";
    }
    const stripped = rowText
      .replace(labelText, "")
      .replace(/^[:\s*]+/, "")
      .trim();
    // Avoid multi-field blobs (name + phone + email in one row).
    if (stripped.length > 64 || /\b(phone|email|@)\b/i.test(stripped)) return "";
    return acceptFieldValue(stripped);
  }

  /** Buttons and links ("Create R/O", "Save") are never a field value. */
  function isActionControl(el) {
    if (!el) return false;
    if (/^(BUTTON|A)$/.test(el.tagName)) return true;
    const role = el.getAttribute?.("role");
    return role === "button" || role === "link";
  }

  function labeledValue(doc, labelRe) {
    // Prefix form for "Customer: Whatcott" on one node (anchors at start).
    const labelPrefixRe = new RegExp(
      labelRe.source.replace(/\$$/, "").replace(/^\^/, "^"),
      labelRe.flags.includes("i") ? "i" : labelRe.flags,
    );
    const nodes = collectMatching(doc, "label, span, div, th, td, dt, dd, strong, b, p");
    for (const node of nodes) {
      const label = visibleText(node);
      if (!label) continue;
      // Never treat a VIN / plate / account caption as the Customer/Model label.
      if (FIELD_NOISE_LABEL_RE.test(label) || /^\s*vin\b/i.test(label)) continue;

      const exact = isExactFieldLabel(label, labelRe);
      // Inline "Label: value" only on small nodes (avoid form-root divs).
      const childCount = node.children ? node.children.length : 0;
      const inline =
        !exact && childCount <= 2 ? valueAfterLabelPrefix(label, labelPrefixRe) : "";
      if (!exact && !inline) continue;
      if (inline) return inline;

      const forId = node.getAttribute?.("for");
      if (forId) {
        const input = doc.getElementById(forId);
        if (input && "value" in input && String(input.value || "").trim()) {
          if (!isNoiseControl(input)) {
            const v = acceptFieldValue(input.value);
            if (v) return v;
          }
        }
      }
      // A wrapper that already holds its own control ("Last Name" + input in one row) is the row,
      // not a caption: its next sibling is the NEXT row, which must never supply this field.
      if (node.querySelector?.("input, select, textarea")) {
        const own = valueFromFieldWrapper(node, label);
        if (own) return own;
        continue;
      }
      // Prefer immediate next sibling — parent.querySelector can jump to License Plate / Account.
      const sibling = node.nextElementSibling;
      if (sibling && !isActionControl(sibling)) {
        if ("value" in sibling && String(sibling.value || "").trim()) {
          if (!isNoiseControl(sibling)) {
            const v = acceptFieldValue(sibling.value);
            if (v) return v;
          }
        }
        const sibInput = firstCleanInputValue(sibling);
        if (sibInput) return sibInput;
        const text = visibleText(sibling);
        if (text && text !== label && !FIELD_NOISE_HINT_RE.test(text) && !/^\s*vin\b/i.test(text)) {
          const stripped = text
            .replace(new RegExp("^" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[:\\s]*", "i"), "")
            .trim();
          const v = acceptFieldValue(stripped);
          if (v) return v;
        }
      }
      // Include row wrappers AllData uses; noise filters (not omitting the wrapper) stop plate bleed.
      const row = node.closest(
        "tr, li, dl, .form-group, .field, [class*='form-field'], [class*='FormField'], [class*='formField'], [class*='row'], [class*='Row'], [class*='Field']",
      );
      if (row) {
        const v = valueFromFieldWrapper(row, label);
        if (v) return v;
      }
    }
    return "";
  }

  function findInputByHint(doc, hintRe) {
    const inputs = collectMatching(doc, "input, select, textarea");
    for (const input of inputs) {
      const hint = controlLabel(input);
      if (isNoiseControl(input)) continue;
      if (hintRe.test(hint) && String(input.value || "").trim()) {
        const v = acceptFieldValue(input.value);
        if (v) return v;
      }
    }
    return "";
  }

  /** Model numbers that are all digits (911, 944 …); any other bare number is a plate/account fragment. */
  const NUMERIC_MODELS = new Set(
    "356 718 911 912 914 924 928 930 944 959 964 968 981 982 986 987 991 992 996 997".split(" "),
  );

  /** M3, X5, Q50, RX350, F-150, CX-5, GT3, RAV4 (letters then digits) or 328i, 530xi (digits then letters). */
  function isModelCode(token) {
    return (
      /^[A-Za-z]{1,3}-?\d{1,3}[A-Za-z]{0,2}$/.test(token) ||
      /^[A-Za-z]{1,3}\d{1,2}[A-Za-z]{1,2}\d{0,2}[A-Za-z]{0,2}$/.test(token) ||
      /^\d{3}[A-Za-z]{1,2}$/.test(token)
    );
  }

  function isModelToken(token) {
    if (!token || isScrapeNoise(token) || /^vin:?$/i.test(token)) return false;
    if (isStateOrRegionNoise(token)) return false;
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{1,20}$/.test(token)) return false;
    if (isKnownPorscheModel(token)) return true;
    if (isKnownPlate(token)) return false;
    if (/\d/.test(token)) {
      if (NUMERIC_MODELS.has(token)) return true;
      return isModelCode(token);
    }
    return true;
  }

  /** A bare number that can follow a model word: "Silverado 1500", "Model 3", "3 Series". */
  function isModelNumberSuffix(prevWord, token) {
    return Boolean(
      prevWord && /^(?:\d{1,3}|[1-4]500)$/.test(token) && /^[A-Z]?[a-z]{2,}$/.test(prevWord),
    );
  }

  function hasNonPorscheMake(text) {
    const words = text
      .replace(COMPOUND_MAKE_RE, (m) => m.toLowerCase().replace(/[\s-]+/g, "_"))
      .toLowerCase()
      .split(/[\s,/|]+/);
    return words.some((w) => KNOWN_MAKES.has(w) && w !== "porsche");
  }

  function normalizeModelToken(raw) {
    let text = String(raw || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text || isScrapeNoise(text)) return "";
    text = text.replace(/^vin\s*:\s*/i, "").trim();
    if (!text || isScrapeNoise(text)) return "";
    if (isStateOrRegionNoise(text) || looksLikeAddress(text) || isKnownPlate(text)) return "";
    const tesla = /(?:^|\s)model\s+([3SXY])(?=\s|$)/i.exec(text);
    if (tesla) return `Model ${tesla[1].toUpperCase()}`;
    if (!hasNonPorscheMake(text)) {
      for (const model of PORSCHE_MODELS) {
        const re = new RegExp(`\\b${model}\\b`, "i");
        if (re.test(text)) return model;
      }
    }
    const tokens = text
      .replace(COMPOUND_MAKE_RE, (m) => m.replace(/[\s-]+/g, "_"))
      .split(/[\s,/|]+/)
      .filter(Boolean)
      .filter((t) => !/^(?:19|20)\d{2}$/.test(t))
      .filter((t) => !isStateOrRegionNoise(t) && (!isScrapeNoise(t) || /^[1-4]500$/.test(t)) && !/^vin:?$/i.test(t));
    // "2019 BMW M3 CA": the model is what follows the make, never a plate or state around it.
    const makeIndex = tokens.findIndex((t) => KNOWN_MAKES.has(t.toLowerCase()));
    if (makeIndex >= 0) {
      const rest = tokens.slice(makeIndex + 1);
      const at = rest.findIndex(isModelToken);
      if (at >= 0) {
        const first = rest[at];
        const next = rest[at + 1];
        if (MODEL_PREFIX_WORDS.has(first.toLowerCase()) && next && isModelToken(next)) return `${first} ${next}`;
        if (next && isModelNumberSuffix(first, next)) return `${first} ${next}`;
        return first;
      }
    }
    // No make to anchor on: every remaining token must look like a model word. A leftover bare
    // number or code ("ABC 123") means the text is a plate, not a vehicle.
    const kept = [];
    for (const t of tokens) {
      if (isModelToken(t)) kept.push(t);
      else if (isModelNumberSuffix(kept[kept.length - 1], t)) kept.push(t);
      else return "";
    }
    if (!kept.length) return "";
    const last = kept[kept.length - 1];
    if (/^(?:\d{1,3}|[1-4]500)$/.test(last) && !NUMERIC_MODELS.has(last)) return `${kept[kept.length - 2]} ${last}`;
    const code = kept.find((t) => /\d/.test(t) && isModelCode(t));
    return code || last;
  }

  function isSubmodelTokenNoise(token) {
    const text = String(token || "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\.$/, "");
    if (!text || isScrapeNoise(text)) return true;
    if (STATE_CODES.has(text.toUpperCase())) return true;
    // 1-letter tokens can be trim (Turbo S); 2-letter only drops known state codes.
    if (/^[A-Za-z]{2}$/.test(text) && STATE_CODES.has(text.toUpperCase())) return true;
    return false;
  }

  function normalizeSubmodelToken(raw) {
    let text = String(raw || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text || isScrapeNoise(text)) return "";
    if (looksLikeAddress(text) || isKnownPlate(text) || isVinNoise(text)) return "";
    const tokens = text
      .replace(COMPOUND_MAKE_RE, (m) => m.replace(/[\s-]+/g, "_"))
      .split(/[\s,/|]+/)
      .filter(Boolean)
      .filter((t) => !/^(?:19|20)\d{2}$/.test(t))
      .filter(
        (t) =>
          !isSubmodelTokenNoise(t) &&
          !isScrapeNoise(t) &&
          !KNOWN_MAKES.has(t.toLowerCase()) &&
          !/^vin:?$/i.test(t),
      );
    if (!tokens.length) return "";
    const joined = tokens.join(" ").trim();
    return joined.slice(0, 48);
  }

  /** Tokens after the scraped base model in a Y/M/M or model field (e.g. 911 → Targa). */
  function submodelFromVehicleText(raw, model) {
    const baseModel = String(model || "").trim();
    if (!baseModel) return "";
    let text = String(raw || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) return "";
    text = text.replace(/^vin\s*:\s*/i, "").trim();
    const idx = text.toLowerCase().indexOf(baseModel.toLowerCase());
    if (idx < 0) return "";
    let after = text
      .slice(idx + baseModel.length)
      .replace(/^[\s,/|:;-]+/, "")
      .trim();
    const sub = normalizeSubmodelToken(after);
    if (sub && sub.toLowerCase() === baseModel.toLowerCase()) return "";
    return sub;
  }

  function submodelFromPage(doc, model) {
    const direct =
      readExactField(doc, /^\s*(?:sub[\s-]*model|trim(?:\s*level)?|body\s*style)\s*$/i) ||
      findInputByHint(doc, /sub[\s-]*model|trim(?:\s*level)?|body\s*style/i);
    const fromField = normalizeSubmodelToken(direct);
    if (fromField) return fromField;

    const ymm =
      labeledValue(doc, /^\s*(?:year[\s/]*make[\s/]*model|make[\s/]*model|ymm)\s*$/i) ||
      labeledValue(doc, /^\s*vehicle(?:\s*description)?\s*$/i);
    const fromYmm = submodelFromVehicleText(ymm, model);
    if (fromYmm) return fromYmm;

    const modelField =
      labeledValue(doc, /^\s*(?:vehicle\s*|car\s*)?model(?:\s*name)?\s*$/i) ||
      findInputByHint(doc, /(^|[^a-z])model([^a-z]|$)/i);
    return submodelFromVehicleText(modelField, model);
  }

  /** "2019 Toyota Camry", "2021 Mercedes-Benz GLC300" anywhere on the page, year then make then model. */
  function vehicleFromBodyText(body) {
    const makes = [...KNOWN_MAKES].map((m) => m.replace(/_/g, "[\\s-]+").replace(/-/g, "[\\s-]?")).join("|");
    const re = new RegExp(`\\b(?:19|20)\\d{2}\\s+((?:${makes})\\s+[A-Za-z0-9-]+(?:\\s+[A-Za-z0-9-]+)?)`, "i");
    const m = re.exec(body);
    return m ? normalizeModelToken(m[1]) : "";
  }

  /** Same scrape as modelFromPage, but says where the model came from: "field", "ymm" or "body". */
  function modelFromPageWithSource(doc) {
    const previousGuard = activeValueGuard;
    const previousPlates = activePlates;
    activePlates = collectPlates(doc);
    activeValueGuard = (v) =>
      !isStateOrRegionNoise(v) && !looksLikeAddress(v) && !(isKnownPlate(v) && !isKnownPorscheModel(v));
    try {
      const direct =
        labeledValue(doc, /^\s*(?:vehicle\s*|car\s*)?model(?:\s*name)?\s*$/i) ||
        findInputByHint(doc, /(^|[^a-z])model([^a-z]|$)/i);
      const fromDirect = normalizeModelToken(direct);
      if (fromDirect) return { model: fromDirect, source: "field" };

      const ymm =
        labeledValue(doc, /^\s*(?:year[\s/]*make[\s/]*model|make[\s/]*model|ymm)\s*$/i) ||
        labeledValue(doc, /^\s*vehicle(?:\s*description)?\s*$/i);
      const fromYmm = normalizeModelToken(ymm);
      if (fromYmm) return { model: fromYmm, source: "ymm" };

      let body = visibleText(doc.body).slice(0, 20000);
      for (const plate of activePlates) {
        if (plate.length >= 2) {
          body = body.replace(new RegExp(`\\b${plate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), " ");
        }
      }
      body = body.replace(/\b(?:license\s*plate|licence\s*plate|plate|tag)\s*#?\s*:?\s*\S+(?:\s+\S+)?/gi, " ");
      const fromBody = vehicleFromBodyText(body);
      if (fromBody) return { model: fromBody, source: "body" };
      for (const model of PORSCHE_MODELS) {
        const re = new RegExp(`\\b${model}\\b`, "i");
        if (re.test(body)) return { model, source: "body" };
      }
      return { model: "", source: "" };
    } finally {
      activeValueGuard = previousGuard;
      activePlates = previousPlates;
    }
  }

  function modelFromPage(doc) {
    return modelFromPageWithSource(doc).model;
  }

  function scrapeCustomerLastName(doc) {
    const last =
      labeledValue(doc, /^\s*last\s*name\s*$/i) ||
      findInputByHint(doc, /last\s*name/i);
    if (last) {
      const parsed = lastNameFromFull(last);
      if (parsed) return parsed;
    }

    // Prefer explicit customer/owner labels — never bare /name/i (matches HTML name= attrs).
    const full =
      labeledValue(doc, /^\s*(customer|customer\s*name)\s*$/i) ||
      findInputByHint(doc, /customer(\s*name)?|owner(\s*name)?/i);
    if (full) {
      const parsed = lastNameFromFull(full);
      if (parsed) return parsed;
    }

    const nameOnly = labeledValue(doc, /^\s*name\s*$/i);
    if (nameOnly) return lastNameFromFull(nameOnly);
    return "";
  }

  const RO_LABEL_RE = /^\s*(r\/?o|ro\s*#|repair\s*order)\s*:?\s*$/i;

  /** Phone and email must never ride along as the RO number. */
  function isContactValue(value) {
    const text = String(value || "").trim();
    if (!text || text.includes("@") || /\b(phone|e-?mail)\b/i.test(text)) return true;
    const digits = text.replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 15 && /^[+\d\s().-]+$/.test(text);
  }

  /**
   * An RO number is one word with a digit in it: 48213, J001094, 2231-A. Page copy that starts
   * like the label ("Repair order created", "RO Summary") is not a number.
   */
  function cleanRoCandidate(value) {
    const text = String(value || "")
      .replace(/^RO(?![a-z])\s*/i, "")
      .replace(/^[#:\s-]+/, "")
      .trim();
    if (!text || isVinNoise(text) || isContactValue(text)) return "";
    const first = text.split(/\s+/)[0].replace(/[.,;:]+$/, "");
    if (!/\d/.test(first) || !/^[A-Za-z0-9][A-Za-z0-9-]{0,23}$/.test(first)) return "";
    return first;
  }

  /**
   * Explicit RO / repair-order field. Account-shaped ids (J001094) are real RO
   * numbers here; the plate/account filter is for last name and model only.
   */
  function rawLabeledRo(doc) {
    const nodes = collectMatching(doc, "label, span, div, th, td, dt, dd, strong, b, p");
    for (const node of nodes) {
      const label = visibleText(node);
      if (!label || !isExactFieldLabel(label, RO_LABEL_RE)) continue;
      const forId = node.getAttribute?.("for");
      const labeled = forId ? doc.getElementById(forId) : null;
      const fromFor = cleanRoCandidate(labeled?.value);
      if (fromFor) return fromFor;
      const row = node.closest?.(
        "tr, li, dl, .form-group, .field, [class*='row'], [class*='Row'], [class*='Field']",
      );
      const input = row?.querySelector?.("input, textarea");
      const fromRow = cleanRoCandidate(input?.value);
      if (fromRow) return fromRow;
    }
    const inputs = collectMatching(doc, "input, textarea");
    for (const input of inputs) {
      const hint = controlLabel(input);
      if (!hint || !/\br\/?o\b|repair\s*order/i.test(hint)) continue;
      if (FIELD_NOISE_HINT_RE.test(hint) || /phone|e-?mail/i.test(hint)) continue;
      const value = cleanRoCandidate(input.value);
      if (value) return value;
    }
    return "";
  }

  function scrapeRoNumber(doc) {
    const fromField = rawLabeledRo(doc);
    if (fromField) return fromField;
    const direct =
      labeledValue(doc, RO_LABEL_RE) || findInputByHint(doc, /\br\/?o\b|repair\s*order/i);
    if (direct) {
      const cleaned = cleanRoCandidate(direct);
      if (cleaned) return cleaned;
    }
    const body = visibleText(doc.body);
    const match = /\bRO\s*#?\s*([A-Z0-9-]{4,})\b/i.exec(body);
    return match ? cleanRoCandidate(match[1]) : "";
  }

  function readExactField(doc, labelRe) {
    const nodes = collectMatching(doc, "label, span, div, th, td, dt, dd, strong, b, p");
    for (const node of nodes) {
      const label = visibleText(node);
      if (!label || !isExactFieldLabel(label, labelRe)) continue;
      const forId = node.getAttribute?.("for");
      if (forId) {
        const input = doc.getElementById(forId);
        const fromFor = String(input?.value || "").trim();
        if (fromFor) return fromFor;
      }
      const row = node.closest?.(
        "tr, li, dl, .form-group, .field, [class*='row'], [class*='Row'], [class*='Field']",
      );
      if (!row) continue;
      const input = row.querySelector?.("input, textarea, select");
      const fromInput = String(input?.value || "").trim();
      if (fromInput) return fromInput;
      const text = visibleText(row);
      const stripped = text
        .replace(label, "")
        .replace(/^[:\s*]+/, "")
        .trim();
      if (stripped && stripped.length <= 80) return stripped;
    }
    return "";
  }

  // The same rules run again in background.js nudgeDwight, right before anything is sent.
  const PHONE_LABEL = "(?:\\b(?:phone|cell|mobile|tel|home|work|fax)\\b[.:#\\s]*)?";
  const PHONE_EXT = "(?:\\s*(?:x|ext\\.?)\\s*\\d{1,6}\\b)?";
  /** Ten or more digits with only phone punctuation between them, or glued to a word. */
  const PHONE_RUN_RE = new RegExp(
    `${PHONE_LABEL}(?:(?<![A-Za-z0-9])\\+?\\(?\\d(?:[\\s().\\-\\/]*\\d){9,}|\\d{10,}|(?<=[A-Za-z])\\d{3}[.\\-]\\d{3}[.\\-]\\d{4})${PHONE_EXT}`,
    "gi",
  );
  /** A car line can be all numbers ("1999 911 996 3400"), so there only real phone groupings go. */
  const CAR_PHONE_RE = new RegExp(
    `${PHONE_LABEL}(?:\\+\\d(?:[\\s().\\-]*\\d){9,14}|(?<!\\d)(?:\\d{10,15}|(?:1[\\s.\\-]*)?\\(?(?!\\d11)[2-9]\\d{2}\\)?[\\s.\\-]*\\d{3}[\\s.\\-]*\\d{4}))(?!\\d)${PHONE_EXT}`,
    "gi",
  );
  const EMAIL_RE = /(?:\be-?mail\b[:\s]*)?[^\s<>()[\],;:"]+@[^\s<>()[\],;:"]+/gi;

  /** Take phone numbers and email addresses out of a longer value; keep the rest. */
  function stripContact(value, phoneRe = PHONE_RUN_RE) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    const kept = text.replace(EMAIL_RE, " ").replace(phoneRe, " ");
    if (kept === text) return text;
    const paired = kept.split("(").length === kept.split(")").length;
    return kept
      .replace(paired ? /[(<[]\s*[)>\]]/g : /[()<>]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[\s,;:|\/<>-]+|[\s,;:|\/<>-]+$/g, "");
  }

  function withoutContact(value) {
    const text = stripContact(value);
    if (!text || isContactValue(text)) return "";
    return text;
  }

  function scrapeWorkScreen(doc = document) {
    const lastName = scrapeCustomerLastName(doc);
    const { model, source } = modelFromPageWithSource(doc);
    const roNumber = scrapeRoNumber(doc);
    const year = readExactField(doc, /^\s*(year|yr)\s*$/i);
    const make = readExactField(doc, /^\s*make\s*$/i);
    const submodel = model ? submodelFromPage(doc, model) : "";
    const customer = withoutContact(
      readExactField(doc, /^\s*(customer(\s*name)?)\s*$/i) || lastName,
    );
    const car = stripContact(
      [year, make, model, submodel].map((part) => String(part || "").trim()).filter(Boolean).join(" "),
      CAR_PHONE_RE,
    );
    const plate = withoutContact(
      readExactField(doc, /^\s*(license\s*plate|licence\s*plate|lic\.?\s*plate|plate|tag)\s*(?:#|no\.?|number)?\s*$/i),
    );
    const vinText = readExactField(doc, /^\s*vin\s*(?:#|number)?\s*$/i);
    const vin = isContactValue(vinText) ? "" : vinText.replace(/\s+/g, " ");
    const tech = withoutContact(
      readExactField(doc, /^\s*(tech(?:nician)?|service\s*tech(?:nician)?)\s*$/i),
    );
    return {
      lastName,
      model,
      modelSource: source,
      submodel,
      year,
      make,
      roNumber,
      ro: roNumber,
      customer,
      car,
      plate,
      vin,
      tech,
    };
  }

  function pageLooksLikeEstimate(doc) {
    const root = doc || (typeof document !== "undefined" ? document : null);
    if (!root) return false;
    if (/\bestimate\b/i.test(String(root.title || ""))) return true;
    const heads = collectMatching(root, "h1, h2, h3, [role='heading']");
    for (const node of heads) {
      const text = visibleText(node);
      if (text && text.length < 80 && /\bestimate\b/i.test(text)) return true;
    }
    return false;
  }

  function isCloseControl(el) {
    const label = controlLabel(el);
    return Boolean(label && api.CLOSE_LABEL_RE && api.CLOSE_LABEL_RE.test(label));
  }

  function isCancelControl(el) {
    const label = controlLabel(el);
    return Boolean(label && api.CANCEL_LABEL_RE && api.CANCEL_LABEL_RE.test(label));
  }

  /** Read-only: which estimate action this control is, or "". */
  function estimateAction(el) {
    const label = controlLabel(el);
    if (!label) return "";
    if (api.ESTIMATE_SAVE_RE && api.ESTIMATE_SAVE_RE.test(label)) return "estimate_saved";
    if (api.ESTIMATE_EMAIL_RE && api.ESTIMATE_EMAIL_RE.test(label)) return "estimate_emailed";
    const doc = el?.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!pageLooksLikeEstimate(doc)) return "";
    if (/^\s*save\s*$/i.test(label)) return "estimate_saved";
    if (/^\s*(e-?mail|send\s+e-?mail)\s*$/i.test(label)) return "estimate_emailed";
    return "";
  }

  function isCreateControl(el) {
    const cfg = api;
    const label = controlLabel(el);
    return Boolean(label && cfg.CREATE_LABEL_RE && cfg.CREATE_LABEL_RE.test(label));
  }

  function isForbiddenControl(el) {
    const cfg = api;
    const label = controlLabel(el);
    if (!label) return false;
    return (
      (cfg.UPDATE_LABEL_RE && cfg.UPDATE_LABEL_RE.test(label)) ||
      (cfg.ASSIGN_LABEL_RE && cfg.ASSIGN_LABEL_RE.test(label)) ||
      (cfg.SCHEDULE_NEW_RE && cfg.SCHEDULE_NEW_RE.test(label))
    );
  }

  const CONTROL_SELECTOR =
    "button, a, [role='button'], input[type='button'], input[type='submit']";

  /** Light + open shadow roots (Create often lives in a web component). */
  function collectMatching(root, selector, out = []) {
    if (!root) return out;
    if (root.querySelectorAll) {
      try {
        out.push(...root.querySelectorAll(selector));
      } catch {
        /* ignore bad selector roots */
      }
    }
    const walkRoot = root.querySelectorAll ? root : null;
    const all = walkRoot ? walkRoot.querySelectorAll("*") : [];
    for (const el of all) {
      if (el.shadowRoot) collectMatching(el.shadowRoot, selector, out);
    }
    return out;
  }

  function createControlPresent(doc = document) {
    const nodes = collectMatching(doc, CONTROL_SELECTOR);
    for (const node of nodes) {
      if (isCreateControl(node)) return true;
    }
    return false;
  }

  function updateControlPresent(doc = document) {
    const nodes = collectMatching(doc, CONTROL_SELECTOR);
    for (const node of nodes) {
      const label = controlLabel(node);
      if (label && api.UPDATE_LABEL_RE && api.UPDATE_LABEL_RE.test(label)) return true;
    }
    return false;
  }

  function isControlDisabled(el) {
    if (!el) return false;
    if (el.disabled === true) return true;
    const ariaDisabled = el.getAttribute?.("aria-disabled");
    if (ariaDisabled === "true") return true;
    const ariaBusy = el.getAttribute?.("aria-busy");
    if (ariaBusy === "true") return true;
    const cls = String(el.className || "");
    if (/\b(disabled|is-disabled|btn-disabled)\b/i.test(cls)) return true;
    return false;
  }

  /**
   * State of the specific Create control that was clicked (preferred over a
   * whole-document Create scan — menus can keep another Create visible).
   */
  function inspectArmedCreateControl(el) {
    if (!el) return { gone: false, disabled: false, relabeled: false };
    // Prefer isConnected — Node.contains() does not pierce shadow roots, and
    // Create often lives inside a web component.
    if (typeof el.isConnected === "boolean" && !el.isConnected) {
      return { gone: true, disabled: false, relabeled: false };
    }
    const disabled = isControlDisabled(el);
    const stillCreate = isCreateControl(el);
    if (!stillCreate && controlLabel(el)) {
      return { gone: false, disabled, relabeled: true };
    }
    return { gone: false, disabled, relabeled: false };
  }

  /**
   * Generic success copy in alerts / live regions / dialogs — no AllData-only
   * class names (we have no live HTML sample). Fail closed on vague "ok" text.
   */
  function pageShowsCreateSuccess(doc = document) {
    const SUCCESS_RE =
      /(?:repair\s*order|r\s*\/?\s*o)\s+(?:was\s+)?(?:created|saved|added)|(?:created|saved|added)\s+(?:repair\s*order|r\s*\/?\s*o)|successfully\s+created|create(?:d)?\s+successful/i;
    const nodes = collectMatching(
      doc,
      "[role='alert'], [role='status'], [role='dialog'], [aria-live], dialog, .toast, .Toast, .notification, .alert, .Alert",
    );
    for (const node of nodes) {
      const text = visibleText(node);
      if (text && SUCCESS_RE.test(text)) return true;
    }
    // Short body scan near the top for SPA banners that are not role=alert.
    const body = visibleText(doc.body).slice(0, 4000);
    return Boolean(body && SUCCESS_RE.test(body));
  }

  /**
   * Pure success gate used by content.js (unit-tested).
   * Prefer multiple weak signals over one brittle selector.
   */
  function evaluateCreateSuccess(state) {
    const scraped = state.scraped || {};
    const hasFields = Boolean(scraped.lastName);
    const armedEl = state.armedCreateEl;
    const el = inspectArmedCreateControl(armedEl);
    const createStillThere = Boolean(state.createStillThere);
    const updateThere = Boolean(state.updateThere);
    const armedHadCreate = Boolean(state.armedHadCreate);
    const armedHadUpdate = Boolean(state.armedHadUpdate);
    const armedBaselineRo = String(state.armedBaselineRo || "").trim();
    const scrapedRo = String(scraped.roNumber || "").trim();
    const roChanged = Boolean(scrapedRo && scrapedRo !== armedBaselineRo);
    const armedAt = Number(state.armedAt) || 0;
    const now = Number(state.now) || Date.now();
    const settled = now - armedAt > 400;
    const pageSuccess = Boolean(state.pageSuccess);

    const createGone = (armedHadCreate && !createStillThere) || el.gone || el.relabeled;
    const createDisabled = el.disabled;
    // Update appearing is only meaningful when Update was NOT already on screen
    // (open RO already shows Update — that must not alone confirm a new Create).
    const updateAppeared = !armedHadUpdate && updateThere;

    if (createGone && hasFields) return { confirmed: true, reason: "create-gone" };
    if (createDisabled && hasFields && settled) return { confirmed: true, reason: "create-disabled" };
    if (updateAppeared && hasFields) return { confirmed: true, reason: "update-appeared" };
    if (roChanged && hasFields && settled) return { confirmed: true, reason: "ro-changed" };
    if (pageSuccess && hasFields && settled) return { confirmed: true, reason: "page-success" };

    // UI confirmed but fields missing — caller toasts scrape failure, not timeout.
    if (createGone || (createDisabled && settled) || updateAppeared || (roChanged && settled) || (pageSuccess && settled)) {
      return { confirmed: true, reason: "ui-only", missingFields: true };
    }
    return { confirmed: false, reason: "" };
  }

  const trimStr = (v) => String(v == null ? "" : v).trim();

  /**
   * Fields for the print: what the page shows now, falling back to what the Create form showed
   * (the SPA often re-renders or wipes the form the moment Create succeeds). A model read from a
   * model field beats one fished out of page-wide text, which can belong to another vehicle.
   */
  function mergeCreateFields(current, remembered) {
    const cur = current || {};
    const mem = remembered || {};
    const lastName = trimStr(cur.lastName) || trimStr(mem.lastName);
    const curModel = trimStr(cur.model);
    const memModel = trimStr(mem.model);
    const curTrusted = Boolean(curModel) && cur.modelSource !== "body";
    const memTrusted = Boolean(memModel) && mem.modelSource !== "body";
    let model = "";
    let modelSource = "";
    if (curTrusted) {
      model = curModel;
      modelSource = cur.modelSource || "field";
    } else if (memTrusted) {
      model = memModel;
      modelSource = mem.modelSource || "field";
    } else if (curModel || memModel) {
      model = curModel || memModel;
      modelSource = "body";
    }
    return {
      lastName,
      model,
      modelSource,
      submodel: trimStr(cur.submodel) || trimStr(mem.submodel),
      roNumber: trimStr(cur.roNumber),
    };
  }

  /** Fold a fresh scrape into the remembered fields; empty reads never erase a good value. */
  function rememberCreateFields(remembered, current) {
    const mem = remembered || {};
    const cur = current || {};
    const merged = mergeCreateFields(
      {
        lastName: cur.lastName,
        model: cur.model,
        modelSource: cur.modelSource,
        submodel: cur.submodel,
      },
      mem,
    );
    return {
      lastName: merged.lastName,
      model: merged.model,
      modelSource: merged.modelSource,
      submodel: merged.submodel,
    };
  }

  /**
   * When to print after a Create click (pure; unit-tested). The model grace runs from the moment
   * Create is confirmed, not from the click, so a slow Create cannot use up the grace before the
   * page has had any chance to show the model. Past the deadline, whatever is known prints.
   */
  function planCreatePrint(state) {
    const s = state || {};
    const now = Number(s.now) || Date.now();
    const lastName = trimStr(s.fields && s.fields.lastName);
    const model = trimStr(s.fields && s.fields.model);
    const graceMs = Number(s.modelGraceMs) >= 0 ? Number(s.modelGraceMs) : 6000;
    const confirmedAt = Number(s.confirmedAt) || 0;
    const deadlineAt = Number(s.deadlineAt) || Infinity;
    const pastDeadline = now >= deadlineAt;
    if (!s.confirmed || !confirmedAt) return { action: "wait" };
    if (!lastName) return { action: pastDeadline ? "no-last-name" : "wait" };
    if (model) return { action: "print" };
    if (pastDeadline || now - confirmedAt >= graceMs) return { action: "print", modelBlank: true };
    return { action: "wait", waitMs: Math.max(0, confirmedAt + graceMs - now) };
  }

  api.scrapeWorkScreen = scrapeWorkScreen;
  api.mergeCreateFields = mergeCreateFields;
  api.rememberCreateFields = rememberCreateFields;
  api.planCreatePrint = planCreatePrint;
  api.lastNameFromFull = lastNameFromFull;
  api.isVinNoise = isVinNoise;
  api.isPlateOrAccountNoise = isPlateOrAccountNoise;
  api.isStateOrRegionNoise = isStateOrRegionNoise;
  api.normalizeModelToken = normalizeModelToken;
  api.normalizeSubmodelToken = normalizeSubmodelToken;
  api.submodelFromVehicleText = submodelFromVehicleText;
  api.submodelFromPage = submodelFromPage;
  api.isCreateControl = isCreateControl;
  api.isCloseControl = isCloseControl;
  api.isCancelControl = isCancelControl;
  api.estimateAction = estimateAction;
  api.isForbiddenControl = isForbiddenControl;
  api.createControlPresent = createControlPresent;
  api.updateControlPresent = updateControlPresent;
  api.controlLabel = controlLabel;
  api.inspectArmedCreateControl = inspectArmedCreateControl;
  api.pageShowsCreateSuccess = pageShowsCreateSuccess;
  api.evaluateCreateSuccess = evaluateCreateSuccess;
  api.collectMatching = collectMatching;
})(globalThis);
