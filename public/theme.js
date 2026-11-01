(function () {
  try {
    var match = document.cookie.match(new RegExp("(^| )theme=([^;]+)"));
    var saved = match ? decodeURIComponent(match[2]) : null;
    var resolved;
    if (!saved || saved === "system") {
      resolved = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } else {
      resolved = saved;
    }
    var root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(resolved);
  } catch {}
})();
