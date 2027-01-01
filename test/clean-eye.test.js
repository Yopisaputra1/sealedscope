// Clean / eye-comfort: soft slate, desaturated teal, 15px text,
// custom sealed-envelope scope logo, SVG icons (no emoji),
// decorative duplicates cut, sticky footer, wide verify, auth aside.
const fs = require("fs");
let n = 0;
const ok = (c, m) => { if (!c) { console.error("FAIL " + m); process.exit(1); } n++; };
const html = fs.readFileSync("frontend/index.html", "utf8");
const css = fs.readFileSync("frontend/styles.css", "utf8");
const logo = fs.readFileSync("frontend/logo.svg", "utf8");
const app = fs.readFileSync("frontend/supabase-app.js", "utf8");
ok(logo.includes('x="14"') && logo.includes("#63b8a6") && !logo.includes("linearGradient"), "custom envelope-scope logo, no neon gradient");
ok(html.includes('class="brand-mark"') && html.includes("#63b8a6"), "inline brand matches logo");
ok(css.includes("--bg:#141922") && css.includes("--accent:#63b8a6") && css.includes("body::before{display:none}"), "soft slate, desat teal, no glow");
ok(css.includes("--muted:#c2ccd9") && css.includes(".hint.small{font-size:15px}"), "contrast up, text 15px");
ok(!/[\u{1F300}-\u{1FAFF}]/u.test(html + app), "no emoji in html/app");
ok(html.includes('class="ic"'), "SVG icons");
ok(!html.includes('class="bento"') && !html.includes("tiXray") && !html.includes("tiSimulator"), "decorative duplicates cut");
ok(css.includes("min-height:100dvh") && css.includes("footer{margin-top:auto"), "footer pinned bottom");
ok(css.includes("#receipt-page{max-width:860px}") && html.includes("hash-input"), "verify wide, hash readable");
ok(html.includes("auth-aside") && css.includes("320px"), "auth right column filled");
ok(app.includes("projectAvatar") && app.includes("hsl("), "custom project avatar mark");
ok(app.includes("public checks present"), "health missing-only list");
console.log("clean-eye: " + n + " PASS");
