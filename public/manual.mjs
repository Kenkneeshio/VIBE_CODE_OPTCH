import { fixtures } from "./match-fixtures.mjs";
const $ = (id) => document.getElementById(id);
const zones = [
  "Leader",
  "Deck",
  "Hand",
  "Life",
  "Characters",
  "Stage",
  "Trash",
  "DON!! Deck",
  "Cost Area",
  "Revealed",
];
const make = (id) => ({
  id,
  rested: false,
  attached: 0,
  power: 0,
  cost: 0,
  faceUp: false,
});
let recordedLists,
  catalog,
  game,
  history = [];
const base = (id) => id.replace(/AA\d*$/, "");
const name = (id) => catalog[base(id)]?.name || id;
function shuffle(cards) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
}
async function api(path, data) {
  const response = await fetch(
    "/api/" + path,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
      : {},
  );
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
const options = (select, labels) =>
  select.replaceChildren(
    ...labels.map((label, i) => new Option(label, String(i))),
  );
function remember() {
  history.push(structuredClone(game));
  if (history.length > 100) history.shift();
}
function seat() {
  return game.players[$("seat").selectedIndex];
}
function pile() {
  return seat()[zones[$("from").selectedIndex]];
}
function selected() {
  return pile()[$("which").selectedIndex];
}
function render() {
  $("turn").textContent = game.opening
    ? "Opening hands"
    : game.players[game.turn].name + " · Turn " + game.round;
  $("mulligan").hidden = $("begin").hidden = !game.opening;
  $("next").hidden = game.opening;
  $("mulligan").disabled = seat().redrawn;
  $("undo").disabled = !history.length;
  $("counts").textContent = zones
    .map((z) => z + " " + seat()[z].length)
    .join(" · ");
  const idx = $("which").selectedIndex;
  options(
    $("which"),
    pile().map(
      (c, i) =>
        i +
        1 +
        ". " +
        name(c.id) +
        (c.rested ? " · rested" : "") +
        (c.faceUp ? " · face up" : ""),
    ),
  );
  if (pile().length)
    $("which").selectedIndex = Math.max(0, Math.min(idx, pile().length - 1));
  inspect();
}
function inspect() {
  const c = selected(),
    card = c && catalog[base(c.id)];
  $("detail").textContent = c
    ? [
        c.id,
        card?.effect,
        card?.trigger,
        card?.power ? "Power " + (card.power + c.power) : "",
        Number.isFinite(card?.cost) ? "Cost " + (card.cost + c.cost) : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "Empty zone";
  $("attached").value = c?.attached || 0;
  $("power").value = c?.power || 0;
  $("cost").value = c?.cost || 0;
}
function refresh() {
  const p = game.players[game.turn];
  for (const c of [...p.Leader, ...p.Characters, ...p.Stage]) {
    while (c.attached > 0) {
      p["Cost Area"].push(make("DON!!"));
      c.attached--;
    }
    c.rested = false;
  }
  p["Cost Area"].forEach((c) => (c.rested = false));
  if (game.round > 1 && p.Deck.length) p.Hand.push(p.Deck.shift());
  p["Cost Area"].push(...p["DON!! Deck"].splice(0, game.round === 1 ? 1 : 2));
}
function change(fn) {
  remember();
  fn();
  render();
}
// Names are assigned to a seat only when the source identifies its deck.
const credits = {
  "q-ba3cUKzmM": { participants: "TheEgman and Yomy (seat assignments unconfirmed)" },
  JvvWkbxyeos: { first: "Sirturmund", start: 695 },
  CEfppGDNJN8: { first: "Sirturmund", start: 64 },
  u8YvnRKlOOk: { first: "Pawse Plays", start: 350 },
  wI9pEZJvEQY: { first: "Yeehaw Yadam", second: "LosFiends" },
  "7alFeDUW_6s": { first: "Asyraf D. Chazz" },
};
function seatLabel(f, i) {
  const player = credits[f[2]]?.[i ? "second" : "first"];
  return (player || "Uncredited player") + " · " + name(f[i]);
}
function describe() {
  const f = fixtures[$("fixture").selectedIndex];
  $("video").href = "https://www.youtube.com/watch?v=" + f[2];
  const info = credits[f[2]] || {};
  $("recording").src = "https://www.youtube-nocookie.com/embed/" + f[2] + "?start=" + (info.start || 0);
  if (info.start) $("video").href += "&t=" + info.start + "s";
  $("credits").textContent = info.participants || [seatLabel(f,0), seatLabel(f,1)].join(" vs ");
  $("focus").textContent =
    f[3] +
    (recordedLists[f[2]] ? " Player 1 uses the creator’s published list." : "");
}
$("fixture").onchange = describe;
$("start").onclick = async () => {
  $("start").disabled = true;
  try {
    const fixture = fixtures[$("fixture").selectedIndex];
    const players = await Promise.all(
      ["one", "two"].map(async (input, i) => {
        const text =
          $(input).value.trim() || (i === 0 && recordedLists[fixture[2]]);
        const d = text
          ? await api("decks/inspect", { text })
          : await api("decks/generate", { leader: fixture[i] });
        if (!d.leader || d.main !== 50)
          throw Error("Each deck needs one Leader and 50 main-deck cards.");
        const p = Object.fromEntries(zones.map((z) => [z, []]));
        p.name = seatLabel(fixture, i);
        p.Leader.push(make(d.leaderPrint || d.leader));
        for (const [id, count] of Object.entries(d.mainCards))
          for (let j = 0; j < count; j++) p.Deck.push(make(id));
        shuffle(p.Deck);
        p.Hand = p.Deck.splice(0, 5);
        p["DON!! Deck"] = Array.from({ length: 10 }, () => make("DON!!"));
        return p;
      }),
    );
    game = { players, turn: 0, round: 1, opening: true };
    options($("seat"), players.map(p => p.name));
    history = [];
    $("seat").selectedIndex = 0;
    $("from").selectedIndex = 2;
    $("message").textContent = "";
    $("setup").hidden = true;
    $("table").hidden = false;
    render();
  } catch (e) {
    $("message").textContent = e.message;
  } finally {
    $("start").disabled = false;
  }
};
$("begin").onclick = () =>
  change(() => {
    for (const p of game.players)
      p.Life = p.Deck.splice(0, catalog[base(p.Leader[0].id)].life);
    game.opening = false;
    refresh();
  });
$("mulligan").onclick = () =>
  change(() => {
    const p = seat();
    p.Deck.push(...p.Hand);
    shuffle(p.Deck);
    p.Hand = p.Deck.splice(0, 5);
    p.redrawn = true;
  });
$("next").onclick = () =>
  change(() => {
    game.turn = 1 - game.turn;
    game.round++;
    $("seat").selectedIndex = game.turn;
    refresh();
  });
$("seat").onchange = $("from").onchange = render;
$("which").onchange = inspect;
$("undo").onclick = () => {
  if (history.length) {
    game = history.pop();
    render();
  }
};
for (const action of ["top", "bottom"])
  $(action).onclick = () => {
    const c = selected();
    if (!c) return;
    change(() => {
      const src = pile(),
        dst = seat()[zones[$("to").selectedIndex]];
      src.splice($("which").selectedIndex, 1);
      if (src !== dst) {
        while (c.attached > 0) {
          seat()["Cost Area"].push({ ...make("DON!!"), rested: true });
          c.attached--;
        }
        Object.assign(c, make(c.id));
      }
      if (action === "top") dst.unshift(c);
      else dst.push(c);
    });
  };
$("shuffle").onclick = () => change(() => shuffle(pile()));
$("rest").onclick = () => {
  if (selected()) change(() => (selected().rested = !selected().rested));
};
$("flip").onclick = () => {
  if (selected()) change(() => (selected().faceUp = !selected().faceUp));
};
$("modify").onclick = () => {
  if (selected())
    change(() =>
      Object.assign(selected(), {
        power: Number($("power").value),
        cost: Number($("cost").value),
      }),
    );
};
$("assign").onclick = () => {
  const c = selected(),
    target = Number($("attached").value),
    pool = seat()["Cost Area"];
  if (
    !c ||
    !["Characters", "Leader"].includes(zones[$("from").selectedIndex]) ||
    !Number.isInteger(target) ||
    target < 0 ||
    target > 10 ||
    target - c.attached > pool.length
  )
    return;
  change(() => {
    while (c.attached > target) {
      pool.push({ ...make("DON!!"), rested: true });
      c.attached--;
    }
    while (c.attached < target) {
      pool.pop();
      c.attached++;
    }
  });
};
$("winner").onclick = () => {
  $("message").textContent =
    seat().name + " wins.";
  $("table").hidden = true;
  $("again").hidden = false;
};
$("again").onclick = () => {
  $("again").hidden = true;
  $("setup").hidden = false;
  $("message").textContent = "";
};
try {
  [catalog, recordedLists] = await Promise.all([
    api("manual-catalog"),
    fetch("/recorded-lists.json").then((r) => r.json()),
  ]);
  options($("from"), zones);
  options($("to"), zones);
  options(
    $("fixture"),
    fixtures.map(([a, b]) => name(a) + " vs " + name(b)),
  );
  describe();
} catch (e) {
  $("message").textContent = e.message;
  $("start").disabled = true;
}
