/*
 * Apply the saved appearance before first paint so the app never flashes
 * light. This is a separate file because the packaged shell's Content
 * Security Policy allows scripts from the app itself, not inline script.
 */
(function () {
  var resolved = "dark";
  try {
    var raw = localStorage.getItem("tempo-ui");
    var theme = raw ? (JSON.parse(raw).state || {}).theme : "dark";
    if (theme === "light") resolved = "light";
    else if (theme === "system")
      resolved = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  } catch (error) {
    resolved = "dark";
  }
  document.documentElement.dataset.theme = resolved;
})();
