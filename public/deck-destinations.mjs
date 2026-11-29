export function deckDestinations(prompt) {
  switch (prompt.restDestination?.toUpperCase()) {
    case "TOP_OR_BOTTOM": return ["top", "bottom"];
    case "TOP": return ["top"];
    case "BOTTOM": return ["bottom"];
    default: return [prompt.canSendToBottom ? "bottom" : "top"];
  }
}
