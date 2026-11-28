const shell = document.querySelector("#table-display");
const frame = document.querySelector("#table-frame");
const buttons = [...document.querySelectorAll(".view-modes button")];
const note = document.querySelector("#display-note");
function sync() {
  const display = document.fullscreenElement === shell || shell.classList.contains("expanded") ? "fullscreen" : "windowed";
  for (const button of buttons)
    button.setAttribute("aria-pressed",String(button.dataset.shape === frame.dataset.shape && button.dataset.display === display));
}
for (const button of buttons) button.onclick = async () => {
  frame.dataset.shape = button.dataset.shape;
  note.textContent = "";
  if (button.dataset.display === "fullscreen") {
    if (!document.fullscreenElement) {
      try { await shell.requestFullscreen(); }
      catch { shell.classList.add("expanded"); note.textContent="Expanded to available browser space."; }
    }
  } else {
    shell.classList.remove("expanded");
    if (document.fullscreenElement === shell) await document.exitFullscreen();
  }
  sync();
};
document.addEventListener("fullscreenchange",sync);
