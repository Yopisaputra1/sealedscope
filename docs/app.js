const caps = [0, 100, 500, 2000, 10000]; // same caps as the real vault — one set of numbers everywhere
const $ = id => document.getElementById(id);
const stepLabels = [
  "Project Owner funds the vault, amount hidden",
  "Hunter sends sealed report",
  "Triager approves, cannot see ask",
  "Hunter gets paid once",
];
let step = 0;
let askSnapshot = null;   // locked at Submit, like the sealed on-chain ask
let tierSnapshot = null;  // locked at Approve, like the sealed on-chain tier
let role = "researcher";

// Demo login + local report chat. No wallet, no password, nothing leaves the browser.
const roleNames = {
  program: "Project Owner",
  triager: "Triager",
  researcher: "Hunter",
};
let currentRole = "researcher"; // who is "logged in" in the demo
const CHAT_KEY = "sealedscope-demo-chat";
const seedChat = [
  { role: "researcher", text: "Hi, I submitted a sealed report. My ask stays encrypted — happy to add proof details here." },
  { role: "triager", text: "Thanks, reviewing now. I can see the report hash and status, not your ask amount." },
];
let chatMessages = seedChat.slice();
try {
  const saved = JSON.parse(localStorage.getItem(CHAT_KEY) || "null");
  if (Array.isArray(saved) && saved.length) chatMessages = saved;
} catch (e) { /* storage unavailable: keep in-memory state */ }

function saveChat() {
  try { localStorage.setItem(CHAT_KEY, JSON.stringify(chatMessages)); } catch (e) {}
}

function renderChat() {
  const thread = $("chatThread");
  thread.textContent = "";
  chatMessages.forEach(m => {
    const div = document.createElement("div");
    div.className = "msg " + m.role + (m.role === currentRole ? " mine" : "");
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = roleNames[m.role] || m.role;
    div.appendChild(who);
    div.appendChild(document.createTextNode(m.text));
    thread.appendChild(div);
  });
  thread.scrollTop = thread.scrollHeight;
  $("chatAs").textContent = roleNames[currentRole];
}

function renderDashboard() {
  const askNow = askSnapshot ?? +$("ask").value;
  const status = ["Not started", "Funded", "Submitted", "Approved", "Claimed"][step];
  const panels = {
    program: `<h3>Project Owner dashboard</h3>
      You fund the vault and set the cap policy.
      <ul><li>Report status: <b>${status}</b></li>
      <li>Cap policy: public (${caps.join(" / ")})</li>
      <li>Hunter ask: <b>••• hidden</b> — never shown to you</li>
      <li>Next: fund the vault (step 1), then watch status only</li></ul>`,
    triager: `<h3>Triager dashboard</h3>
      You review the report and pick the tier — blind.
      <ul><li>Report status: <b>${status}</b></li>
      <li>Report hash &amp; severity discussion: in the chat below</li>
      <li>Hunter ask: <b>••• hidden</b> — you cannot see it, before or after approving</li>
      <li>Next: approve a tier (step 3) without seeing the ask</li></ul>`,
    researcher: `<h3>Hunter dashboard</h3>
      You submit the sealed report and claim once.
      <ul><li>Report status: <b>${status}</b></li>
      <li>Your ask: <b>${askNow}</b> — only you see this number</li>
      <li>Payout = min(ask, cap), revealed to you at claim</li>
      <li>Next: submit (step 2), then claim (step 4)</li></ul>`,
  };
  $("dashboard").innerHTML = panels[currentRole];
  document.querySelectorAll(".login-role[data-login]").forEach(x => {
    const on = x.dataset.login === currentRole;
    x.classList.toggle("on", on);
    x.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

function render() {
  $("askVal").textContent = $("ask").value;
  // Once submitted/approved, the sealed values cannot change retroactively.
  $("ask").disabled = step >= 2;
  $("tier").disabled = step >= 3;
  const btns = [$("b1"), $("b2"), $("b3"), $("b4")];
  btns.forEach((b, i) => {
    b.disabled = i !== step;
    b.className = i < step ? "done" : i === step ? "next" : "";
    if (i === step) b.setAttribute("aria-current", "step");
    else b.removeAttribute("aria-current");
    b.querySelector("small").textContent = i < step ? "✓ Done" : stepLabels[i];
  });
  const rejected = step >= 4 && caps[tierSnapshot] === 0;
  $("stStatus").textContent = rejected
    ? "Rejected"
    : ["Not started", "Funded", "Submitted", "Approved", "Claimed"][step];
  const hidden = '<span class="blur" aria-hidden="true">•••</span> hidden';
  $("stAsk").innerHTML = step >= 2 ? (step >= 4 ? askSnapshot : hidden) : "—";
  $("stCap").innerHTML = step >= 3 ? (step >= 4 ? caps[tierSnapshot] : hidden) : "—";
  $("payoutBox").hidden = step < 4;
  if (step >= 4) {
    const payout = Math.min(askSnapshot, caps[tierSnapshot]);
    $("payoutVal").textContent = payout + " paid";
  }
  document.querySelectorAll("#timeline li").forEach(li => {
    const t = +li.dataset.t;
    li.className = t <= step ? "done" : t === step + 1 ? "now" : "";
    if (rejected && t === 4) li.textContent = "Rejected";
    else if (t === 4) li.textContent = "Claimed";
  });
  const askNow = askSnapshot ?? +$("ask").value;
  const capNow = caps[tierSnapshot ?? +$("tier").value];
  const payNow = Math.min(askNow, capNow);
  const views = {
    program: `As <b>Project Owner</b> you see: your funding, the public cap policy, report status. You cannot see the ask, tier or payout.`,
    researcher: step >= 4
      ? `As <b>Hunter</b> you see your own ask (<b>${askNow}</b>) and payout (<b>${payNow}</b>). Nobody else does.`
      : `As <b>Hunter</b> you know your ask (<b>${askNow}</b>). It stays sealed from the triager and the public.`,
    triager: `As <b>Triager</b> you see the report hash and status, and you pick the tier. You <b>cannot</b> see the ask — so you cannot shade the tier against it.`,
    auditor: step >= 4
      ? `As <b>Auditor</b> (only if granted) you can decrypt the receipt: payout <b>${payNow}</b>. Without a grant, you see public metadata only.`
      : `As <b>Auditor</b> you see public metadata only, unless the hunter grants you decrypt access to the receipt.`,
  };
  $("sees").innerHTML = views[role];
  renderDashboard();
  renderChat();
}

document.querySelectorAll(".role").forEach(b => {
  b.onclick = () => {
    role = b.dataset.role;
    if (roleNames[role]) currentRole = role;
    document.querySelectorAll(".role").forEach(x => {
      x.classList.toggle("on", x === b);
      x.setAttribute("aria-pressed", x === b ? "true" : "false");
    });
    render();
  };
});
document.querySelectorAll(".login-role[data-login]").forEach(b => {
  b.onclick = () => {
    currentRole = b.dataset.login;
    role = currentRole; // keep the simulator "view as" in sync
    document.querySelectorAll(".role").forEach(x => {
      const on = x.dataset.role === role;
      x.classList.toggle("on", on);
      x.setAttribute("aria-pressed", on ? "true" : "false");
    });
    render();
  };
});

function sendChat() {
  const text = $("chatInput").value.trim();
  if (!text) return;
  chatMessages.push({ role: currentRole, text });
  saveChat();
  $("chatInput").value = "";
  renderChat();
}
$("chatSend").onclick = sendChat;
$("chatInput").addEventListener("keydown", e => {
  if (e.key === "Enter") { e.preventDefault(); sendChat(); }
});
$("chatClear").onclick = () => {
  chatMessages = seedChat.slice();
  saveChat();
  renderChat();
};

$("ask").oninput = render;
$("tier").onchange = render;
[$("b1"), $("b2"), $("b3"), $("b4")].forEach((b, i) => {
  b.onclick = () => {
    if (i !== step) return;
    if (i === 1) askSnapshot = +$("ask").value;
    if (i === 2) tierSnapshot = +$("tier").value;
    step++;
    render();
  };
});
$("reset").onclick = () => {
  step = 0;
  askSnapshot = null;
  tierSnapshot = null;
  $("ask").value = 400;
  $("tier").value = 2;
  render();
};
render();

// Live, read-only proof from BSC testnet.
const RPC = "https://bsc-testnet-dataseed.bnbchain.org";
const VAULT = "0xe95eb427c9c3106177d86ab22858d791617e2c06";
const pad = n => BigInt(n).toString(16).padStart(64, "0");
const word = (h, i) => h.slice(2 + i * 64, 2 + (i + 1) * 64);
const asInt = (h, i) => BigInt("0x" + word(h, i));

async function call(data) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetch(RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "eth_call",
        params: [{ to: VAULT, data }, "latest"],
      }),
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error("RPC HTTP " + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error.message || "RPC error");
    if (!j.result || j.result === "0x") throw new Error("empty RPC result");
    return j.result;
  } finally {
    clearTimeout(timer);
  }
}

async function loadProof() {
  $("retryProof").hidden = true;
  $("status").textContent = "Loading…";
  ["next", "reportStatus", "caps"].forEach(id => { $(id).textContent = "loading…"; });
  try {
    const [next, report, ...capWords] = await Promise.all([
      call("0x6e79bbf6"),                 // nextReportId()
      call("0x4e7f9b19" + pad(0)),        // getReport(0)
      ...caps.map((_, i) => call("0xb4a38335" + pad(i))), // capByTier(i)
    ]);
    $("next").textContent = asInt(next, 0).toString();
    const s = Number(asInt(report, 7));
    $("reportStatus").textContent =
      ["None", "Submitted", "Approved", "Claimed", "Rejected"][s] || String(s);
    $("caps").textContent = capWords
      .map(h => Number(asInt(h, 0)) / 1e6)
      .join(" / ");
    $("status").textContent = "Live, read-only.";
  } catch (e) {
    $("next").textContent = "unavailable";
    $("reportStatus").textContent = "unavailable";
    // Constructor caps are fixed on-chain; label them as such, not as a live read.
    $("caps").textContent = caps.join(" / ") + " (fixed at deploy; live read failed)";
    $("status").textContent =
      "Could not read the chain right now (" +
      (e.name === "AbortError" ? "timed out" : e.message) +
      "). The simulator on the Hunter page still works.";
    $("retryProof").hidden = false;
  }
}
$("retryProof").onclick = loadProof;
// Proof section lives on How it works: only spend RPC calls there.
if (/^#\/(how|auditor)/.test(location.hash || "")) loadProof();
window.addEventListener("hashchange", () => {
  if (/^#\/how/.test(location.hash || "") && $("status").textContent === "Loading…") loadProof();
});
