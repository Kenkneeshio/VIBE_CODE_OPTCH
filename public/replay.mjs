// Each cue is a public observation at the source timestamp. Only explicitly
// counted Character slots are drawn. Null means the count was not transcribed.
const cues = {
  "q-ba3cUKzmM": [
    [70,"The starter decks are on the physical table. A card is held up for inspection."],
    [130,"Both players reach toward their fields."],
    [220,"Several face-up cards now occupy the central play area."]],
  "seNDbPcm5U4": [
    [30,"Zoro and Nami are on the field. The lower Character Area is empty.",0,null],
    [70,"Two face-up cards now occupy Zoro’s Character Area.",2,null],
    [130,"An attack arrow crosses the field."],
    [220,"The player inspects a DON!! card."]],
  "JvvWkbxyeos": [
    [720,"The Law player has no Characters on the field.",0,null],
    [760,"Law has one face-up Character.",1,null],
    [820,"A second Character is on Law’s field. DON!! is being inspected.",2,null],
    [910,"Katakuri now has a visible Character across from Law’s two.",2,1]],
  "UP1nlO4YpW8": [
    [30,"The Reiju Leader is being inspected.",0,null],
    [70,"The simulator displays GERMA 66 and a draw choice."],
    [130,"Both sides have face-up Characters.",1,1],
    [220,"The opponent’s Character Area has expanded.",null,2]],
  "u8YvnRKlOOk": [
    [380,"The near player fans their hand over the Blackbeard playmat."],
    [420,"The near player inspects their hand again."],
    [480,"The hand moves aside, exposing face-up cards on the near field."],
    [570,"Additional face-up cards occupy the near field."]],
  "CEfppGDNJN8": [
    [90,"Yamato and Perona are on the field. Yamato’s Character Area is empty.",0,null],
    [130,"An attack targets Yamato. The simulator opens the counter step.",0,null],
    [190,"The simulator offers a return-cards-to-deck choice."],
    [280,"Perona has three visible Characters.",null,3]],
  "wI9pEZJvEQY": [
    [30,"The players prepare their physical decks."],
    [70,"Both Leaders are visible and the first DON!! cards are in play."],
    [130,"Two face-up cards are stacked vertically on the yellow side’s field."],
    [220,"The position has changed and several DON!! are visible on the right."]],
  "7PWWwuyb9wg": [
    [30,"The two physical playmats and opening fields are visible."],
    [70,"A second face-up card is visible near the center of the left mat."],
    [130,"A player reaches across the left field."],
    [220,"Both players handle cards near the middle of their mats."]],
  "7alFeDUW_6s": [
    [30,"The game displays the choice of first or second player."],
    [70,"Katakuri has a face-up card in the Character Area.",1,null],
    [130,"The simulator offers the Attack and Cancel controls."],
    [220,"Cards from the deck are displayed for a selection."]],
  "7YcXLTiJK3g": [
    [30,"The recording displays a close-up of the blue card being discussed."],
    [70,"Face-up cards are visible across the upper playmat."],
    [130,"Several cards are laid out along the lower player’s field."],
    [220,"Both fields now contain several face-up cards."]]
};

let stopPlayback = () => {};
export function mountReplay(fixture, names) {
  stopPlayback();
  const $ = id => document.getElementById(id);
  const moments = cues[fixture[2]];
  let index = 0, timer;
  function stop() {
    clearInterval(timer);
    timer = undefined;
    $("play-replay").textContent = "Play highlights";
  }
  function render() {
    const [seconds, description, ...counts] = moments[index];
    const stamp = Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0");
    $("cue").textContent = stamp + " · " + description;
    $("video").href = "https://www.youtube.com/watch?v=" + fixture[2] + "&t=" + seconds + "s";
    $("replay-field").replaceChildren(...[1,0].map(i => {
      const row = document.createElement("div");
      row.className = "replay-seat";
      const art = new Image();
      art.src = "/thumbnails/" + fixture[i] + ".webp";
      art.alt = "Leader";
      const label = document.createElement("strong");
      label.textContent = names[i];
      row.append(art,label);
      if (Number.isInteger(counts[i])) {
        row.append(document.createTextNode("Characters · " + counts[i]));
        for (let n=0;n<counts[i];n++) {
          const slot = document.createElement("span");
          slot.className = "replay-slot";
          slot.title = "Observed Character, identity unverified";
          row.append(slot);
        }
      }
      return row;
    }));
    $("previous").disabled = index === 0;
    $("forward").disabled = index === moments.length-1;
  }
  function step(delta) {
    index += delta;
    if (index === moments.length-1) stop();
    render();
  }
  $("previous").onclick = () => {stop();step(-1);};
  $("forward").onclick = () => {stop();step(1);};
  $("play-replay").onclick = () => {
    if (timer) return stop();
    if (index === moments.length-1) index = 0;
    render();
    $("play-replay").textContent = "Pause";
    timer = setInterval(() => step(1),3500);
  };
  stopPlayback = stop;
  render();
}
