"""Audit the imported English text. This report discovers vocabulary, never playable effects."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
# These classifications are implementation roles within the printed rules vocabulary.
TOKENS = {
    "Rush": ("Combat keyword", "allowNewAttacker(anyLegalTarget)"),
    "Rush: Character": ("Combat keyword", "allowNewAttacker(characterOnly)"),
    "Blocker": ("Combat keyword", "offerBlock"),
    "Unblockable": ("Combat keyword", "forbidBlock"),
    "Banish": ("Combat keyword", "replaceLifeToHandWithTrash"),
    "Double Attack": ("Combat keyword", "setAttackDamage(2)"),
    "Trigger": ("Damage option", "offerLifeTrigger"),
    "Activate: Main": ("Activation window", "activateMainAbility"),
    "Main": ("Event window", "activateMainEvent"),
    "Counter": ("Event window", "activateCounterEvent"),
    "On Play": ("Automatic timing", "cardPlayed"),
    "When Attacking": ("Automatic timing", "attackDeclaredBySource"),
    "On Your Opponent's Attack": ("Automatic timing", "opposingAttackDeclared"),
    "On Block": ("Automatic timing", "sourceBlocked"),
    "On K.O.": ("Automatic timing", "sourceKnockedOut"),
    "End of Your Turn": ("Automatic timing", "ownEndPhaseStarted"),
    "End of Your Opponent's Turn": ("Automatic timing", "opposingEndPhaseStarted"),
    "Your Turn": ("Validity condition", "isControllersTurn"),
    "Opponent's Turn": ("Validity condition", "isOpponentsTurn"),
    "Once Per Turn": ("Usage limit", "limitPerInstanceAbilityTurn"),
}
# These are deliberately broad discovery filters. A hit can be an instruction, a
# condition, a quoted ability, a prohibition or an item in reminder text.
FAMILIES = {
    "chooseBranch": r"choose (?:one|two|\d)|select one|one of the following|following effects",
    "orderSelected": r"any order|order of your choice|same order",
    "draw": r"\bdraw\b",
    "lookRevealSearch": r"\b(?:look|reveal|search)\b",
    "moveCard": r"\b(?:add|return|place|put|trash|discard)\b",
    "playCard": r"\bplay\b",
    "activateNamedEffect": r"activat(?:e|ing) (?:this card.s |the |its )?\[|activate the .*effect",
    "shuffle": r"\bshuffle\b",
    "knockOut": r"\bK\.?\s*O\.",
    "orientCard": r"\b(?:rest|active|rested|reactivate)\b",
    "turnFace": r"face[ -](?:up|down)",
    "changeDon": r"DON!!",
    "adjustPower": r"\bpower\b",
    "adjustCost": r"\bcost\b",
    "adjustCounter": r"\bCounter\b",
    "grantOrRemoveAbility": r"\b(?:gains?|negate|loses?|negated)\b|no base effect",
    "grantNameTypeAttribute": r"also treat|treat .* as |attribute|gains? the .* type",
    "restrictOrPermit": r"cannot|can't|only|can attack|may attack|instead of paying",
    "replaceEvent": r"\binstead\b|\bwould\b",
    "redirectAttack": r"change the attack target|new target of the attack",
    "dealDamage": r"\bdamage\b",
    "scheduleTurnOrExpiry": r"next turn|next end phase|extra turn|end of .*battle|start of|end of .*turn|during (?:this|the) (?:battle|turn)",
    "declareOutcome": r"win the game|lose the game|instead of losing",
    "deckConstructionRule": r"include .* (?:cards|in your deck)|deck can|in your deck .*cards with",
}
MATCHERS = {name: re.compile(pattern, re.I) for name, pattern in FAMILIES.items()}
BRACKETS = re.compile(r"\[([^\[\]]+)\]")
BRACES = re.compile(r"\{([^{}]+)\}")
QUOTES = re.compile(r'"([^"\n]+)"|“([^”\n]+)”')


def normalized(label):
    return " ".join(unicodedata.normalize("NFC", label).replace("’", "'").split()).casefold()


def classify(token, names):
    by_label = {normalized(k): v for k, v in TOKENS.items()}
    key = normalized(token)
    if key in by_label:
        return by_label[key]
    threshold = re.fullmatch(r"don!!\s*[x×]\s*(\d+)", key)
    if threshold:
        return "Validity condition", f"attachedDonAtLeast({threshold.group(1)})"
    if key in names:
        return "Printed name reference", "nameEquals"
    return "Needs review", "unclassified"


def inline(value):
    return "`" + str(value).replace("|", "\\|").replace("`", "'") + "`"


def describe(catalog, decks):
    names = {normalized(card["name"]) for card in catalog.values()}
    sets = {leader: set(deck["cards"]) | {deck["leader"]} for leader, deck in decks.items()}
    records = {}
    for code, card in sorted(catalog.items()):
        source = (card["effect"] + "\n" + card["trigger"]).strip()
        markers = sorted(set(BRACKETS.findall(source)))
        exact = sorted(set(BRACES.findall(source)))
        quoted = sorted({a or b for a, b in QUOTES.findall(BRACKETS.sub("", source))})
        families = [name for name, matcher in MATCHERS.items() if matcher.search(source)]
        records[code] = {
            "kind": card["kind"],
            "printedName": card["name"],
            "hasText": bool(source),
            "textHash": hashlib.sha256(source.encode()).hexdigest() if source else None,
            "markerRoles": {m: classify(m, names)[0] for m in markers},
            "exactTraitReferences": exact,
            "quotedFragments": quoted,
            "possibleFamilies": families,
            "practiceDecks": sorted(leader for leader, codes in sets.items() if code in codes),
        }
    return records, names


def table(lines, headings, rows):
    lines.extend(["", "| " + " | ".join(headings) + " |", "| " + " | ".join("---" for _ in headings) + " |"])
    lines.extend("| " + " | ".join(map(str, row)) + " |" for row in rows)


def report(records, names):
    tokens, traits, quotes, families = (defaultdict(list) for _ in range(4))
    for code, row in records.items():
        for field, groups in [("markerRoles", tokens), ("exactTraitReferences", traits),
                              ("quotedFragments", quotes), ("possibleFamilies", families)]:
            for label in row[field]:
                groups[label].append(code)
    coded = sum(bool(row["practiceDecks"]) for row in records.values())
    unknown = [t for t in tokens if classify(t, names)[0] == "Needs review"]
    digest = hashlib.sha256(json.dumps(records, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    no_marker = sum(row["hasText"] and not row["markerRoles"] for row in records.values())
    lines = ["# English card-text inventory", "",
             "Regenerate with `python scripts/effect_inventory.py` after importing the catalog. "
             "Use `--check` to detect drift or `--json FILE` for the record for every card number.", "",
             "Download the [clause-by-clause engine audit](../public/card-effect-audit.json.gz) or run "
             "`python scripts/effect_evidence.py --card ST01-006` for a card's text, standardized terms "
             "and 1v1 engine programs. The audit includes every printed effect and Life Trigger span, "
             "candidate program links, unlinked programs and missing or invalid schemas. "
             "An exact source-text match identifies the authored program. A header, event, operation, rule or continuation "
             "match suggests a program for review. Manually reviewed links are bound to the exact text and "
             "engine program by fingerprints. A review finding describes a confirmed discrepancy and places the "
             "card on hold for standard catalog matches and training. A needs-review span awaits a mapping. "
             "Behavioral tests establish what actually happens on a board. Run "
             "`node --test test/catalog-keywords.test.mjs` for the six combat keywords.", "",
             "Rebuild the download with `python scripts/effect_evidence.py --out public/card-effect-audit.json.gz`. "
             "Use `--check public/card-effect-audit.json.gz` to detect drift in text, tags or programs. "
             "The downloadable spans use Unicode code-point offsets into the corresponding effect or trigger "
             "field in data/cards.json. The card query displays that text directly.", "",
             f"The snapshot contains **{len(records):,} card numbers**. "
             f"{sum(row['hasText'] for row in records.values()):,} contain effect or Trigger text. "
             f"The practice deck manifests reference {coded} distinct card numbers, including Leaders.", "",
             f"{no_marker} card numbers have text with no square-bracket marker. Include those in the prose review.",
             f"Audit fingerprint: `{digest}`.", "",
             f"There are {len(tokens)} distinct square-bracket strings, "
             f"{len(traits)} brace-delimited type references and {len(quotes)} quoted fragments. "
             f"{len(unknown)} square-bracket strings require lexical classification.",
             "", "Counts are unique card numbers mentioning the term anywhere in effect or Trigger text. "
             "A mention can grant, deny, invoke or merely reference an ability. "
             "The report certifies vocabulary coverage only. Reviewed ability programs and interaction tests determine playability.",
             "", "## Rules vocabulary", ""]
    classified = [(t, *classify(t, names)) for t in tokens]
    table(lines, ["Printed marker", "Implementation role", "Planned identifier", "Cards", "Example"],
          [(inline(t), role, inline(op), len(tokens[t]), inline(tokens[t][0]))
           for t, role, op in sorted(classified, key=lambda item: (item[1], item[0]))
           if role != "Printed name reference"])
    lines.extend(["", "## Operation families", "",
                  "Matchers help prioritize review. A card may match many families. "
                  "The per-card JSON retains text hashes, candidates and cards with zero matches."])
    table(lines, ["Candidate family", "Matching cards", "Example"],
          [(inline(k), len(families[k]), inline(next(iter(families[k]), "—"))) for k in FAMILIES])
    lines.extend(["", "## Exact printed names referenced in square brackets", "",
                  "Square-bracket references are matched against the printed catalog by a normalized lookup. "
                  "Compile exact name predicates against reviewed name IDs. Explicit aliases require separate rules."])
    table(lines, ["Name", "Cards", "Example"],
          [(inline(t), len(tokens[t]), inline(tokens[t][0]))
           for t, role, _ in sorted(classified) if role == "Printed name reference"])
    lines.extend(["", "## Type and quoted references", "",
                  "The brace table records exact printed type references. Determine whether each quoted "
                  "fragment is a partial card name or a partial type from the surrounding clause."])
    for heading, mapping in [("Brace-delimited type", traits), ("Quoted fragment", quotes)]:
        table(lines, [heading, "Cards", "Example"],
              [(inline(t), len(ids), inline(ids[0])) for t, ids in sorted(mapping.items())])
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", type=Path, default=ROOT / "data/cards.json")
    parser.add_argument("--decks", type=Path, default=ROOT / "data/decks.json")
    parser.add_argument("--report", type=Path, default=ROOT / "docs/effect-inventory.md")
    parser.add_argument("--json", type=Path, help="Also write machine-readable per-card records")
    parser.add_argument("--check", action="store_true", help="Compare the saved report without changing it")
    args = parser.parse_args()
    cards = json.loads(args.catalog.read_text(encoding="utf-8"))
    decks = json.loads(args.decks.read_text(encoding="utf-8"))
    records, names = describe(cards, decks)
    out = report(records, names)
    if args.check:
        if not args.report.exists() or args.report.read_text(encoding="utf-8") != out:
            parser.exit(1, "Effect inventory is out of date.\n")
    else:
        args.report.parent.mkdir(exist_ok=True, parents=True)
        args.report.write_text(out, encoding="utf-8")
    if args.json:
        args.json.write_text(json.dumps(records, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
