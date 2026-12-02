let optionsCache, guestDraft;

export async function openDeckBox({
  screen,
  request,
  esc,
  notice,
  email,
  signIn,
  choose,
  changed,
}) {
  const panel = document.createElement("section");
  screen.replaceChildren(panel);
  panel.innerHTML = "<h1>My decks</h1><p>Loading decks…</p>";
  let options, saved, presets;
  try {
    [options, saved, presets] = await Promise.all([
      optionsCache || request("deck-options"),
      email ? request("decks") : [],
      Promise.all(["/preloaded-decks.json","/archive-decks.json","/tournament-decks.json"].map(url=>fetch(url).then(r=>r.json()))).then(groups=>groups.flat()),
    ]);
    optionsCache = options;
  } catch (e) {
    panel.textContent = e.message;
    return;
  }
  if (!panel.isConnected) return;
  const firstLeader = "ST01-001";
  const selectOption = (value, label) =>
    `<option value="${esc(value)}">${esc(label)}</option>`;
  const byBase = new Map();
  for (const code of Object.keys(options.printCodes)) {
    const id = code.replace(/AA\d*$/, "");
    if (!byBase.has(id)) byBase.set(id, []);
    byBase.get(id).push(code);
  }
  const choices = new Map(Object.entries(options.names));
  for (const id of byBase.keys())
    if (id.startsWith("DON-")) choices.set(id, "DON!!");
  for (const label of ["LEAD", "CARD", "DON", "NONE"])
    choices.set("BACK-" + label, "Print layout");
  panel.innerHTML = `<div class="pagehead"><div class="eyebrow">Deck workshop</div><h1>My decks</h1></div>
  <div class="workshop"><aside class="config"><h2>Saved decks</h2><div id="saved-list"></div>
  <button class="outline" id="blank">New deck</button><h2>Preloaded decks</h2><input id="preset-search" type="search" aria-label="Search preloaded decks" placeholder="Leader, player or location"><div id="preloads"></div></aside>
  <section class="editor"><label>Deck name<input id="deck-name" maxlength="80" placeholder="Name your deck"></label>
  <label>Folder<input id="folder" list="folders" maxlength="80" placeholder="Unfiled"><datalist id="folders"></datalist></label>
  <details><summary>Generate a deck</summary><label>Leader<select id="gen-leader">${options.leaders.map((c) => selectOption(c.id, c.name + " · " + c.id + " · " + c.color)).join("")}</select></label>
  <label class="inline-check"><input type="checkbox" id="alt"> Use available alternate arts</label>
  <button id="generate" class="outline">Generate 50-card deck</button><p>Play your generated list at the catalog table. The Luffy ST01-001 and Zoro OP01-001 builds also work in practice.</p></details>
  <details><summary>Add a card or printing</summary><label>Card name or number<input id="find-card" list="card-options" placeholder="Search by name or card number"></label>
  <datalist id="card-options"></datalist><div class="print-row"><label>Printing<select id="printing" aria-label="Printing"></select></label>
  <label>Copies<input type="number" id="qty" min="1" max="999" value="1"></label><button id="append" class="outline">Add copies</button></div><img id="print-preview" alt="Selected printing" hidden></details>
  <label>OPPP deck list<textarea id="deck-text" rows="13" spellcheck="false" placeholder="1xST01-001AA1&#10;4xST01-006&#10;…"></textarea></label>
  <p>Paste a list or edit individual copy counts. Keep alternate printings on separate lines.</p>
  <div class="actions"><button id="save" class="primary">${email ? "Save deck" : "Sign in to save"}</button><button id="copy" class="outline">Copy for OPPP</button>
  <button id="catalog-table" class="outline">Play at catalog table</button><button id="download" class="outline">Download .txt</button><a href="https://oppp.online/print" target="_blank" rel="noreferrer">Open OPPP Print</a></div>
  <p id="deck-status" role="status"></p></section></div>`;
  const el = (id) => panel.querySelector("#" + id);
  const presetIndex=new Map(presets.map((p,i)=>[p,i]));
  let current = null;
  const name = el("deck-name"),
    text = el("deck-text"),
    status = el("deck-status"),
    find = el("find-card"),
    printing = el("printing");
  function load(deck) {
    current = deck?.id && !presetIndex.has(deck) ? deck : null;
    el("folder").value = deck?.folder || "";
    name.value = deck?.name || "";
    text.value = deck?.text || "";
    el("gen-leader").value = deck?.leader || firstLeader;
    status.textContent = deck?.issues ? readiness(deck) : "";
    if(deck?.source){
      const link=document.createElement("a");
      link.href=deck.source;link.textContent=deck.event+" · "+deck.date;status.append(link);
    }
  }
  function grouped(decks, item) {
    const folders = new Map();
    for (const d of decks) {
      if (!folders.has(d.folder)) folders.set(d.folder, []);
      folders.get(d.folder).push(d);
    }
    return [...folders].map(([folder, entries]) =>
      '<details><summary>' + esc(folder || "Unfiled") + ' (' + entries.length + ')</summary>' +
      entries.map(item).join("") + '</details>').join("");
  }
  function showPresets(){
    const terms=el("preset-search").value.toLowerCase().trim().split(/\s+/);
    const found=presets.filter(d=>terms.every(t=>(d.name+" "+d.folder+" "+d.leader).toLowerCase().includes(t)));
    el("preloads").innerHTML = grouped(found, d =>
    '<button class="outline" data-preset="' + presetIndex.get(d) + '">' + esc(d.name) + ' · ' + esc(d.leader) + '</button>');
  }
  el("preset-search").oninput=showPresets;
  showPresets();
  el("preloads").onclick = e => {
    const preset = presets[e.target.closest("[data-preset]")?.dataset.preset];
    if (preset) load(preset);
  };
  const catalogReady = d => d.leader && d.main === 50 && d.issues.every(issue=>issue.startsWith("Effects outside the practice pool:"));
  function readiness(d) {
    if (d.playable) return "Ready for practice and the catalog table.";
    if (catalogReady(d)) return "Ready for the catalog table.";
    return d.issues.join(" ");
  }
  function openCatalog(text) {
    sessionStorage.setItem("catalog-player-one",text);
    location.href="/catalog-table.html";
  }
  function list() {
    el("folders").innerHTML = [...new Set([...saved,...presets].map(d => d.folder).filter(Boolean))]
      .map(f => selectOption(f,f)).join("");
    el("saved-list").innerHTML = saved.length
      ? grouped(saved,
            (d) => `<div class="deck-item"><strong>${esc(d.name)}</strong>
      <small>${d.main}/50 main · ${d.playable ? "Ready for practice" : catalogReady(d) ? "Ready for catalog table" : "Print / edit"}</small><div class="actions">
      <button data-edit="${d.id}" class="outline">Edit</button>${d.playable ? `<button data-use="${d.id}" class="outline">Use for match</button>` : catalogReady(d) ? `<button data-catalog="${d.id}" class="outline">Play at catalog table</button>` : ""}
      <button data-remove="${d.id}" class="subtle">Delete</button></div></div>`,
          )
      : `<p>${email ? "Your saved decks will appear here." : "Sign in to keep decks across sessions."}</p>`;
  }
  list();
  load(guestDraft);
  if (email) guestDraft = null;
  el("saved-list").onclick = async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const deck = saved.find(
      (d) =>
        d.id === Number(b.dataset.edit || b.dataset.use || b.dataset.catalog || b.dataset.remove),
    );
    if (!deck) return;
    if (b.dataset.catalog) return openCatalog(deck.text);
    if (b.dataset.use) {
      choose(deck);
      return;
    }
    if (b.dataset.edit) {
      load(deck);
      return;
    }
    if (!confirm("Delete “" + deck.name + "” from your account?")) return;
    try {
      await request("decks/remove", { id: deck.id, revision: deck.revision });
      saved = saved.filter((d) => d.id !== deck.id);
      changed(deck.id);
      if (current?.id === deck.id) load(null);
      list();
    } catch (err) {
      status.textContent = err.message;
    }
  };
  el("blank").onclick = () => {
    load(null);
    name.focus();
  };
  function action(id, fn) {
    el(id).onclick = async () => {
      const b = el(id);
      if (b.disabled) return;
      b.disabled = true;
      try {
        await fn();
      } catch (e) {
        status.textContent = e.message;
      } finally {
        b.disabled = false;
      }
    };
  }
  action("generate", async () => {
    const leader = el("gen-leader").value,
      alternate = el("alt").checked;
    if (
      text.value.trim() &&
      !confirm("Replace the list in the editor with a newly generated deck?")
    )
      return;
    const generated = await request("decks/generate", { leader, alternate });
    load({
      ...generated,
      name:
        options.names[leader] +
        (generated.playable ? " practice" : " deck"),
    });
  });
  function candidates() {
    const q = find.value.trim().toLowerCase();
    const result = [...choices]
      .filter(
        ([id, n]) =>
          id.toLowerCase().includes(q) || n.toLowerCase().includes(q),
      )
      .slice(0, 60);
    el("card-options").innerHTML = result
      .map(([id, n]) => selectOption(id, n + " · " + id))
      .join("");
    const id = find.value.trim().toUpperCase();
    const codes = choices.has(id) ? byBase.get(id) || [id] : [];
    printing.innerHTML = codes
      .map((code) =>
        selectOption(
          code,
          code + (code === id ? " · Standard" : " · Alternate art"),
        ),
      )
      .join("");
    el("append").disabled = !codes.length;
    preview();
  }
  function preview() {
    const code = printing.value;
    const back = {"BACK-DON":"don","BACK-LEAD":"leader","BACK-CARD":"regular"}[code];
    const hasArt = back || Object.hasOwn(options.printCodes, code) || Object.hasOwn(options.names, code);
    const image = el("print-preview");
    image.hidden = !hasArt;
    if (back) image.src = "/benchmark-tables/move-assets/backs/"+back+".webp";
    else if (hasArt) image.src = "/art/" + encodeURIComponent(code) + ".webp";
    else image.removeAttribute("src");
  }
  find.oninput = candidates;
  printing.onchange = preview;
  candidates();
  el("append").onclick = () => {
    const n = el("qty").valueAsNumber;
    if (!printing.value || !Number.isInteger(n) || n < 1 || n > 999) {
      status.textContent = "Choose a printing and a quantity from 1 to 999.";
      return;
    }
    text.value = [text.value.trim(), n + "x" + printing.value]
      .filter(Boolean)
      .join("\n");
    status.textContent = "Added " + printing.value + ".";
  };
  action("save", async () => {
    if (!email) {
      guestDraft = {
        folder: el("folder").value,
        name: name.value,
        text: text.value,
        leader: el("gen-leader").value,
      };
      signIn();
      return;
    }
    const deck = await request("decks/save", {
      id: current?.id,
      revision: current?.revision,
      folder: el("folder").value,
      name: name.value,
      text: text.value,
    });
    saved = [deck, ...saved.filter((d) => d.id !== deck.id)];
    changed(deck.id);
    load(deck);
    list();
    status.textContent = "Saved. " + readiness(deck);
  });
  action("copy", async () => {
    const d = await request("decks/inspect", { text: text.value });
    try {
      await navigator.clipboard.writeText(d.text);
      status.textContent = "Copied the OPPP list.";
    } catch {
      text.value = d.text;
      text.select();
      status.textContent = "List selected. Use your device’s Copy command.";
    }
  });
  action("catalog-table", async () => {
    openCatalog(text.value);
  });
  action("download", async () => {
    const d = await request("decks/inspect", { text: text.value });
    const link = document.createElement("a"),
      url = URL.createObjectURL(
        new Blob([d.text + "\n"], { type: "text/plain;charset=utf-8" }),
      );
    link.href = url;
    link.download =
      (name.value.trim().replace(/[^\p{L}\p{N} _-]/gu, "") ||
        "One Piece deck") + ".txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice("Deck list downloaded.");
  });
}
