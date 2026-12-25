const $ = (selector) => document.querySelector(selector);
const text = (selector, value) => ($(selector).textContent = value);
const cap = (s) => s[0].toUpperCase() + s.slice(1).replaceAll("-", " ");
let deck,
  index,
  tab = "rules",
  code,
  timer;
function showCode() {
  const c = deck[index],
    first = tab === "rules" ? c.line : c.definitionLine;
  for (const key of ["rules", "definition"])
    $("#" + key).setAttribute("aria-pressed", String(tab === key));
  $(".source").replaceChildren();
  code = c[tab]
    .map((line) => (tab === "rules" ? line : line.slice(2)))
    .join("\n");
  code.split("\n").forEach((line, i) => {
    const row = document.createElement("div"),
      num = document.createElement("span"),
      body = document.createElement("code");
    row.className = "line";
    num.className = "num";
    num.textContent = first + i;
    num.setAttribute("aria-hidden", "true");
    for (const word of line.split(/([\s,()]+)/)) {
      const token = document.createElement("span");
      token.textContent = word;
      token.className =
        word === c.id
          ? "name"
          : /^[A-Z]/.test(word)
            ? "variable"
            : /^[+~]|^resolve$/.test(word)
              ? "verb"
              : "";
      body.append(token);
    }
    row.append(num, body);
    $(".source").append(row);
  });
  text("#copy", "Copy code");
}
function render() {
  index = Math.max(
    0,
    deck.findIndex((c) => c.id === location.hash.slice(1)),
  );
  const c = deck[index];
  $("select").value = c.id;
  document.title = c.name + " · Spirit Island — Turn";
  text("h1", c.name);
  text("#cost", c.cost);
  text("#type", c.type + " power");
  text("#speed", cap(c.speed));
  $("#speed").className = c.speed;
  text("#target", cap(c.target));
  text("#range", c.range == null ? "—" : `${c.range} · ${cap(c.source)}`);
  text(".effect", c.effect);
  text(".count", `${index + 1} / ${deck.length}`);
  text(".elements", "Elements: " + c.elements.map(cap).join(", "));
  showCode();
}
function step(delta) {
  location.hash = deck[(index + delta + deck.length) % deck.length].id;
}
async function fullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
}
try {
  const response = await fetch("/api/si-cards");
  deck = await response.json();
  if (!response.ok || !deck.length) throw Error("Deck unavailable");
  for (const c of deck) $("select").add(new Option(c.name, c.id));
  $("select").onchange = (e) => (location.hash = e.target.value);
  $("#prev").onclick = () => step(-1);
  $("#next").onclick = () => step(1);
  for (const key of ["rules", "definition"])
    $("#" + key).onclick = () => {
      tab = key;
      showCode();
    };
  $("#copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(code);
      text("#copy", "Copied!");
    } catch {
      text("#copy", "Copy unavailable");
    }
    clearTimeout(timer);
    timer = setTimeout(() => text("#copy", "Copy code"), 1800);
  };
  $("#full").hidden = !document.fullscreenEnabled;
  $("#full").onclick = fullscreen;
  document.onfullscreenchange = () => {
    const label = document.fullscreenElement
      ? "Exit fullscreen"
      : "Enter fullscreen";
    text("#full", label);
    $("#full").title = label + " (F)";
    $("#full").setAttribute("aria-label", label);
  };
  document.onkeydown = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.target.matches("select"))
      return;
    if (e.key === "ArrowLeft") step(-1);
    if (e.key === "ArrowRight") step(1);
    if (e.key.toLowerCase() === "f" && document.fullscreenEnabled) fullscreen();
  };
  window.onhashchange = render;
  render();
} catch (e) {
  console.error(e);
  text("main", "Unable to load the power cards. Please reload the page.");
  $("footer").hidden = true;
}
