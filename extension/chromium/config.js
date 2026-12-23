/* global globalThis */
(function (root) {
  const cfg = root.AllDataRoLabels || (root.AllDataRoLabels = {});
  cfg.DEFAULT_LABELS_BASE = "http://127.0.0.1:8080";
  cfg.DEFAULT_SHOP_BASE = "https://shop.blackforestautomotive.com";
  cfg.DEFAULT_TOOLS_BRIDGE_BASE = "http://127.0.0.1:8788";
  /**
   * Last step of the change to proofs: true makes Desk ignore a Tools or Labels that cannot
   * prove itself. Turn it on when every desk has the Tools and Labels that can.
   */
  cfg.REQUIRE_LOCAL_PROOF = false;
  cfg.SHOP_GATE_COOKIE = "bf_shop_gate";
  cfg.CREATE_LABEL_RE = /^\s*create\s*r\s*\/?\s*o\s*$/i;
  cfg.UPDATE_LABEL_RE = /^\s*update\s*r\s*\/?\s*o\s*$/i;
  cfg.ASSIGN_LABEL_RE = /^\s*assign\s*r\s*\/?\s*o\s*$/i;
  cfg.SCHEDULE_NEW_RE = /^\s*(new\s*r\s*\/?\s*o|schedule\s*new)\s*$/i;
  cfg.CLOSE_LABEL_RE = /^\s*close\s*r\s*\/?\s*o\s*$/i;
  cfg.CANCEL_LABEL_RE = /^\s*cancel\s*r\s*\/?\s*o\s*$/i;
  cfg.ESTIMATE_SAVE_RE = /^\s*(save|update)\s+estimate\s*$/i;
  cfg.ESTIMATE_EMAIL_RE = /^\s*(e-?mail|send)\s+estimate\s*$/i;
  cfg.LOT_PATH = "/lot";
  cfg.SUCCESS_WAIT_MS = 18000;
})(globalThis);
