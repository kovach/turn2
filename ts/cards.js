import { landscape } from "./island.js";
const $ = (selector) => document.querySelector(selector);
const text = (selector, value) => ($(selector).textContent = value);
const icons = {
  sun: [
    "#c47910",
    "M12 8a4 4 0 1 0 .01 0M12 3v2m0 14v2M3 12h2m14 0h2M6 6l1 1m10 10 1 1M6 18l1-1M17 7l1-1",
  ],
  moon: ["#5b5489", "M16 5a8 8 0 1 0 3 11A8 8 0 0 1 16 5Z"],
  water: ["#317bad", "M12 4q10 12 0 15Q2 16 12 4Zm-2 10 1 2"],
  air: [
    "#657b94",
    "M5 10h9a3 3 0 1 0-3-3M4 14h13a2 2 0 1 0-2-2M7 17h5q2 0 0 2",
  ],
  plant: ["#558044", "M6 18 16 8M9 15Q4 8 18 5q1 14-9 10"],
  earth: ["#945d43", "M3 17l6-10 6 10ZM12 12l3-5 6 10h-6"],
  animal: [
    "#934468",
    "M7 16q5-10 10 0q1 4-5 2-6 2-5-2ZM6 10v1m4-5v2m4-2v2m4 2v1",
  ],
};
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
  $(".art").innerHTML = landscape(index);
  text("h1", c.name);
  text("#cost", c.cost);
  text("#type", c.type + " power");
  text("#speed", cap(c.speed));
  $("#speed").className = c.speed;
  text("#target", cap(c.target));
  text("#range", c.range == null ? "—" : `${c.range} · ${cap(c.source)}`);
  text(".effect", c.effect);
  text(".count", `${index + 1} / ${deck.length}`);
  $(".elements").replaceChildren();
  for (const element of c.elements) {
    const [color, d] = icons[element],
      el = document.createElement("span");
    el.className = "element";
    el.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" style="background:${color}"><path d="${d}"/></svg>`;
    el.append(element);
    $(".elements").append(el);
  }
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
