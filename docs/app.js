const caps = [0, 10, 50, 100, 250];
const $ = id => document.getElementById(id);
const stepLabels = [
  "Program funds the vault, amount hidden",
  "Researcher sends sealed report",
  "Triager approves, cannot see ask",
  "Researcher gets paid once",
];
let step = 0;
let askSnapshot = null;   // locked at Submit, like the sealed on-chain ask
let tierSnapshot = null;  // locked at Approve, like the sealed on-chain tier
let role = "researcher";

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
    program: `As <b>Program</b> you see: your funding, the public cap policy, report status. You cannot see the ask, tier or payout.`,
    researcher: step >= 4
      ? `As <b>Researcher</b> you see your own ask (<b>${askNow}</b>) and payout (<b>${payNow}</b>). Nobody else does.`
      : `As <b>Researcher</b> you know your ask (<b>${askNow}</b>). It stays sealed from the triager and the public.`,
    triager: `As <b>Triager</b> you see the report hash and status, and you pick the tier. You <b>cannot</b> see the ask — so you cannot shade the tier against it.`,
    auditor: step >= 4
      ? `As <b>Auditor</b> (only if granted) you can decrypt the receipt: payout <b>${payNow}</b>. Without a grant, you see public metadata only.`
      : `As <b>Auditor</b> you see public metadata only, unless the researcher grants you decrypt access to the receipt.`,
  };
  $("sees").innerHTML = views[role];
}

document.querySelectorAll(".role").forEach(b => {
  b.onclick = () => {
    role = b.dataset.role;
    document.querySelectorAll(".role").forEach(x => {
      x.classList.toggle("on", x === b);
      x.setAttribute("aria-pressed", x === b ? "true" : "false");
    });
    render();
  };
});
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
  $("ask").value = 80;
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
  const timer = setTimeout(() => ctrl.abort(), 8000);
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
    ["next", "reportStatus", "caps"].forEach(id => { $(id).textContent = "unavailable"; });
    $("status").textContent =
      "Could not read the chain right now (" +
      (e.name === "AbortError" ? "timed out" : e.message) +
      "). The simulator above still works.";
    $("retryProof").hidden = false;
  }
}
$("retryProof").onclick = loadProof;
loadProof();
