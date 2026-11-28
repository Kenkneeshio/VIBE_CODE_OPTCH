const el = (id) => document.getElementById(id);
let obs,
  running = false,
  busy = false;
async function request(action, body) {
  const r = await fetch(
    "/api/catalog-match/" + action,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const v = await r.json();
  if (!r.ok) throw Error(v.error || "Request failed");
  return v;
}
function render() {
  el("status").textContent = obs.winner
    ? "Winner · " + obs.winner
    : "Turn " + obs.turn + " · " + obs.activePlayer + " · " + obs.phase;
  el("setup").open = false;
  el("board").replaceChildren(
    ...[obs.self, obs.opponent].map((p) => {
      const row = document.createElement("section"),
        title = document.createElement("h2");
      title.textContent =
        p.leader.name +
        " · " +
        p.lifeCount +
        " Life · " +
        p.activeDon +
        " active DON!!";
      row.append(title);
      const zones = document.createElement("p");
      zones.textContent = [
        p.deckCount + " Deck",
        p.handCount + " Hand",
        p.trash.length + " Trash",
        p.donDeckCount + " DON!! Deck",
        p.restedDon + " rested DON!!",
      ].join(" · ");
      row.append(zones);
      for (const c of [p.leader, ...p.board, ...(p.stage ? [p.stage] : [])]) {
        const im = new Image(64, 90);
        im.src = "/thumbnails/" + c.cardNumber + ".webp";
        im.alt = c.name + (c.rested ? " (rested)" : "");
        im.title = [c.name, c.effect, c.trigger].filter(Boolean).join("\n");
        const figure = document.createElement("figure"),
          caption = document.createElement("figcaption");
        caption.textContent =
          c.name + " · " + c.power + (c.rested ? " · Rested" : "");
        figure.append(im, caption);
        row.append(figure);
      }
      for (const [label, cards] of [
        ["Hand", p.hand],
        ["Trash", p.trash],
        ["Face-up Life", p.faceUpLife],
      ]) {
        if (!cards?.length) continue;
        const zone = document.createElement("details"),
          heading = document.createElement("summary");
        heading.textContent = label + " (" + cards.length + ")";
        zone.append(
          heading,
          ...cards.map((c) => {
            const entry = document.createElement("p");
            const stats = c.position
              ? " · Position " + c.position
              : c.counter !== undefined
                ? " · " + c.cost + " cost · +" + c.counter + " Counter"
                : "";
            entry.textContent =
              c.name +
              " · " +
              c.cardNumber +
              stats +
              (c.effect ? " · " + c.effect : "") +
              (c.trigger ? " · " + c.trigger : "");
            return entry;
          }),
        );
        row.append(zone);
      }
      return row;
    }),
  );
  el("actions").replaceChildren(
    ...obs.legalActions.map((a) => {
      const b = document.createElement("button");
      b.textContent = a.summary;
      b.onclick = () => move("act", { actionId: a.actionId });
      return b;
    }),
  );
  selection();
  el("step").hidden = el("auto").hidden = el("forfeit").hidden = !!obs.winner;
  el("debug").hidden = false;
  el("prompt").textContent = JSON.stringify(
    obs.prompt || obs.legalActions,
    null,
    2,
  );
  if (obs.winner) pause();
}
function selection() {
  const area = el("selection");
  area.replaceChildren();
  const prompt = obs.prompt;
  if (prompt?.promptType === "ARRANGE_TOP_CARDS") {
    const list = document.createElement("ol");
    const text = document.createElement("p");
    text.textContent = prompt.effectDescription;
    area.append(text, list);
    for (const card of prompt.cards) {
      const row = document.createElement("li"),
        check = document.createElement("input"),
        label = document.createElement("label");
      check.type = "checkbox";
      check.disabled = !(
        prompt.validTargets ?? prompt.cards.map((c) => c.instanceId)
      ).includes(card.instanceId);
      label.append(check, "Keep " + card.cardId);
      row.append(label);
      for (const [caption, delta] of [
        ["Earlier", -1],
        ["Later", 1],
      ]) {
        const btn = document.createElement("button");
        btn.textContent = caption;
        btn.onclick = () => {
          if (delta < 0 && row.previousElementSibling)
            list.insertBefore(row, row.previousElementSibling);
          if (delta > 0 && row.nextElementSibling)
            list.insertBefore(row.nextElementSibling, row);
        };
        row.append(btn);
      }
      row.dataset.instance = card.instanceId;
      list.append(row);
    }
    const submit = document.createElement("button");
    const destination = document.createElement("select");
    if (prompt.restDestination?.toUpperCase() === "TOP_OR_BOTTOM") {
      const label = document.createElement("label");
      label.textContent = "Return remaining cards to";
      destination.add(new Option("Top of deck", "top"));
      destination.add(new Option("Bottom of deck", "bottom"));
      label.append(destination);
      area.append(label);
    }
    submit.textContent = "Confirm card order";
    submit.onclick = () => {
      const ordered = [...list.children];
      const kept = ordered
        .filter((r) => r.querySelector("input").checked)
        .map((r) => r.dataset.instance);
      if (kept.length > (prompt.maxKeep ?? 1)) {
        el("status").textContent = "Too many cards selected.";
        return;
      }
      move("act", {
        command: {
          type: "ARRANGE_TOP_CARDS",
          keptCardInstanceId: kept[0] || "",
          keptCardInstanceIds: kept,
          orderedInstanceIds: ordered
            .map((r) => r.dataset.instance)
            .filter((id) => !kept.includes(id)),
          destination:
            destination.value || (prompt.canSendToBottom ? "bottom" : "top"),
          promptId: obs.promptId,
        },
      });
    };
    area.append(submit);
    return;
  }
  if (prompt?.promptType === "REDISTRIBUTE_DON") {
    const field = [obs.self.leader, ...obs.self.board],
      sources = [];
    for (const host of field.filter((c) =>
      prompt.validSourceCardIds.includes(c.instanceId),
    )) {
      for (const don of host.attachedDon) {
        const label = document.createElement("label"),
          select = document.createElement("select");
        label.append("DON!! on " + host.name, select);
        area.append(label);
        select.add(new Option("Keep attached", ""));
        for (const target of field.filter(
          (c) => prompt.validTargetCardIds.includes(c.instanceId) && c !== host,
        ))
          select.add(new Option(target.name, target.instanceId));
        sources.push({ don, host, select });
      }
    }
    const submit = document.createElement("button");
    submit.textContent = "Confirm DON!! transfers";
    submit.onclick = () =>
      move("act", {
        command: {
          type: "REDISTRIBUTE_DON",
          promptId: obs.promptId,
          transfers: sources
            .filter((s) => s.select.value)
            .map((s) => ({
              fromCardInstanceId: s.host.instanceId,
              donInstanceId: s.don,
              toCardInstanceId: s.select.value,
            })),
        },
      });
    area.append(submit);
    return;
  }
  if (prompt?.promptType !== "SELECT_TARGET" || prompt.countMax <= 1) return;
  const title = document.createElement("h3");
  title.textContent =
    prompt.instruction ||
    "Select " + prompt.countMin + "–" + prompt.countMax + " targets";
  area.append(title);
  const selected = new Set();
  for (const id of prompt.validTargets) {
    const label = document.createElement("label"),
      input = document.createElement("input");
    input.type = "checkbox";
    input.onchange = () => {
      if (input.checked) selected.add(id);
      else selected.delete(id);
    };
    label.append(
      input,
      prompt.cards?.find((c) => c.instanceId === id)?.cardId || id,
    );
    area.append(label);
  }
  const submit = document.createElement("button");
  submit.textContent = "Confirm targets";
  submit.onclick = () =>
    move("act", {
      command: {
        type: "SELECT_TARGET",
        selectedInstanceIds: [...selected],
        promptId: obs.promptId,
      },
    });
  area.append(submit);
}
function pause() {
  running = false;
  el("auto").textContent = "Watch AI play";
}
async function move(action, payload, auto = false) {
  if (busy) return;
  if (!auto) pause();
  busy = true;
  try {
    obs = await request(action, { ...payload, revision: obs?.revision });
    render();
  } catch (e) {
    pause();
    el("status").textContent = e.message;
  } finally {
    busy = false;
  }
}
el("step").onclick = () => move("bot", {});
el("forfeit").onclick = () => {
  pause();
  if (!busy && confirm("Forfeit for " + obs.activePlayer + "?"))
    move("act", { command: { type: "CONCEDE" } });
};
el("send").onclick = () => {
  try {
    move("act", { command: JSON.parse(el("command").value) });
  } catch (e) {
    el("status").textContent = e.message;
  }
};
el("auto").onclick = async () => {
  if (running) return pause();
  running = true;
  el("auto").textContent = "Pause";
  while (running) {
    await move("bot", {}, true);
    if (running) await new Promise((r) => setTimeout(r, 500));
  }
};
el("deal").onclick = () =>
  move("start", { one: el("one").value, two: el("two").value });
try {
  const presets = await (await fetch("/preloaded-decks.json")).json();
  for (const [idx, id] of ["one", "two"].entries()) {
    const select = el("deck" + (idx + 1));
    for (const p of presets)
      select.add(new Option(p.name + " · " + p.leader, p.leader));
    select.selectedIndex = idx;
    select.onchange = () => (el(id).value = presets[select.selectedIndex].text);
    select.onchange();
  }
  const transferred = sessionStorage.getItem("catalog-player-one");
  if (transferred) {
    el("one").value = transferred;
    el("deck1").selectedIndex = -1;
    sessionStorage.removeItem("catalog-player-one");
  } else {
    obs = await request("state");
    if (obs) render();
  }
  el("deal").disabled = false;
} catch (e) {
  el("status").textContent = e.message;
}
