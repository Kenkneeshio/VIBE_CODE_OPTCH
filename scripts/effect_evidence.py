"""Compare each imported card's printed clauses to the running 1v1 engine's authored programs."""
import argparse
from collections import Counter
import gzip
import hashlib
import json
from pathlib import Path
import re
import subprocess

from effect_inventory import BRACKETS, ROOT, TOKENS, classify, normalized


WINDOWS = {
    "Activate: Main": "ACTIVATE_MAIN", "Main": "MAIN_EVENT", "Counter": "COUNTER_EVENT",
    "On Play": "ON_PLAY", "On Block": "ON_BLOCK", "On K.O.": "ON_KO",
    "When Attacking": "WHEN_ATTACKING", "On Your Opponent's Attack": "ON_OPPONENT_ATTACK",
    "End of Your Turn": "END_OF_YOUR_TURN", "End of Your Opponent's Turn": "END_OF_OPPONENT_TURN",
    "Trigger": "TRIGGER",
}
COMBAT = {k: k.upper().replace(": ", "_").replace(" ", "_")
          for k, (role, _) in TOKENS.items() if role == "Combat keyword"}
COMBAT_LABELS = {normalized(k) for k in COMBAT}
LABELS = {normalized(k): k for k in TOKENS}
TAG = re.compile(r"\[([^\[\]]+)\]")
# Keep bracketed names, quoted abilities, reminder text and abbreviations together.
PARTS = re.compile(r'''\[[^\]]*\]|\{[^}]*\}|\([^()]*\)|"[^"]*"|“[^”]*”|K\.O\.|DON!!|\b(?:Mr|Dr|Ms)\.|[.!?;](?=\s|\[|$)''', re.I)
RULES = {
    "NAME_ALIAS": r"treat this card.s name",
    "COPY_LIMIT_OVERRIDE": r"any number of this card|up to \d+.*in your deck",
    "DECK_RESTRICTION": r"(?:cannot|can only) include",
    "LOSS_CONDITION_MOD": r"win the game instead of losing|you do not lose when your deck|you lose at the end of the turn in which your deck",
    "COUNTER_GRANT": r"have a \+\d+ counter\b|counter .*in your hand becomes \+\d+",
    "PLAY_STATE_MOD": r"your character cards are played rested",
    "TRIGGER_TYPE_NEGATION": r"your \[on play\] effects are negated",
    "DON_PHASE_BEHAVIOR": r"placed during your DON!! phase is given to your leader",
    "START_OF_GAME_EFFECT": r"at the start of the game, play",
    "DON_DECK_SIZE_OVERRIDE": r"your DON!! deck consists of \d+ cards",
    "DAMAGE_RULE_MOD": r"face-up life cards are placed at the bottom of your deck instead",
}
AUTO_EVENTS = {
    "ANY_CHARACTER_KO": r"when [^:;,]*?characters?[^:;,]*? (?:is|are) k\.o\.'d",
    "OPPONENT_CHARACTER_KO": r"when your opponent.s character is k\.o\.'d",
    "ATTACK_DEALS_DAMAGE": r"when this (?:leader|character).s attack deals damage",
    "BLOCKER_ACTIVATED": r"when .*?activates? (?:its |their )?\[blocker\]",
    "CARD_ADDED_TO_HAND_FROM_LIFE": r"when a card is added to your hand from your life",
    "CARD_REMOVED_FROM_LIFE": r"when a card is removed from .*?life",
    "CARD_TRASHED_FROM_HAND": r"when .*?card.*? (?:is|are) trashed from your hand",
    "CHARACTER_BATTLES": r"(?:if|when) this character battles",
    "CHARACTER_BECOMES_RESTED": r"(?:if|when) [^,;]*(?:character|card) (?:is rested|becomes rested)",
    "CHARACTER_PLAYED": r"when (?:you|your opponent) plays? [^,;]*?character|when [^,;]*?character(?: card)? is played",
    "CHARACTER_REMOVED_FROM_FIELD": r"when [^,;]*?character[^,;]*? is removed from the field",
    "CHARACTER_RETURNED_TO_HAND": r"when [^,;]*?character is returned to the owner.s hand",
    "COMBAT_VICTORY": r"when this character battles and k\.o\.'s",
    "DON_GIVEN_TO_CARD": r"when [^,;]*? is given a DON!! card",
    "DON_RETURNED_TO_DON_DECK": r"when [^,;]*?DON!! cards? [^,;]*?returned to [^,;]*?DON!! deck",
    "DRAW_OUTSIDE_DRAW_PHASE": r"when you draw [^,;]*?outside of your draw phase",
    "END_OF_BATTLE": r"at the end of (?:this|a|the) battle",
    "EVENT_ACTIVATED_FROM_HAND": r"when (?:you|your opponent|either player) activates? an event",
    "LIFE_COUNT_BECOMES_ZERO": r"when your number of life cards becomes 0",
    "TRIGGER_ACTIVATED": r"when a \[trigger\] activates",
}
PROHIBITIONS = {
    "CANNOT_ATTACK": r"cannot attack",
    "CANNOT_BE_KO": r"cannot be k\.o\.'d",
    "CANNOT_BE_REMOVED_FROM_FIELD": r"cannot be removed from the field",
    "CANNOT_BE_RESTED": r"cannot be rested",
}
REPLACEMENTS = {
    "WOULD_BE_KO": r"would (?:both |all )?be K\.?O\.?",
    "WOULD_BE_REMOVED_FROM_FIELD": r"would (?:be removed|leave) (?:from )?the field",
    "WOULD_LEAVE_FIELD": r"would (?:be removed|leave) (?:from )?the field",
    "WOULD_TAKE_DAMAGE": r"would (?:take|be dealt) damage",
    "WOULD_BE_RESTED": r"would (?:be rested|become rested)",
}
FIXTURE_SCOPES = {
    "ST01-006": "An active Blocker can redirect a legal attack; a rested Blocker cannot.",
    "OP18-098": "An opponent cannot declare a Blocker against this Unblockable attacker.",
    "OP01-025": "Rush permits attacking the opposing Leader or a rested Character on the turn played.",
    "ST32-005": "Rush: Character permits only Character targets on the turn played.",
    "OP04-014": "Banish sends Life to trash and suppresses its Trigger.",
    "OP18-106": "Double Attack deals two damage, with a separate Life decision for each point.",
}
SPECIAL_FIXTURES = {
    "OP01-051": "A rested Kid with DON!! restricts attack declarations before the first attack, including after a saved match resumes.",
    "OP13-079": "Imu can play one eligible Stage or decline before the opening draw.",
    "OP15-022": "Brook stays in the game after drawing the last deck card and loses at that turn's end.",
    "OP15-058": "Enel starts with a total of six DON!! and gains one on the first player's first turn.",
}
ERRATA_FIXTURES = {
    "OP05-032": "Pica can decline its End Phase DON!! cost and its K.O. replacement. The replacement requires one eligible active substitute and can be used once per turn.",
    "OP09-058": "Special Muggy Ball gives the opponent the mandatory Main choice and keeps the optional Life Trigger choice with the defender.",
    "ST14-014": "Giant Rifle recognizes opposing cost-8 Characters and retrieves eligible cards from trash via its Trigger.",
}
ADDITIONAL_FIXTURES = {
    "catalog-post-reveal": {
        "OP01-060": "Decline playing a revealed Warlord after paying the attack cost.",
        "OP01-063": "Reveal the selected hand card before the optional Life removal.",
        "OP04-040": "Draw, or replace the draw with the eligible alternative.",
        "OP05-099": "A player at zero Life cannot choose the Life payment.",
    },
    "catalog-attack-fixes": {
        "OP06-014": "Pay zero or discard FILM, then choose the required recipient.",
        "OP07-029": "The removal replacement needs an active opposing Character.",
        "OP08-030": "Choose zero or one opposing active DON!!, or the separate K.O. branch.",
        "OP09-001": "Decline one opponent attack and activate on a later attack.",
        "OP11-043": "Decline the effect, or activate and mill even after choosing zero boosts.",
        "OP11-065": "Only qualifying Characters count toward the Blocker condition.",
        "OP11-088": "Read the attacking Character and its Slash attribute in this battle.",
        "OP11-096": "Only qualifying Characters count toward the Blocker condition.",
        "OP11-102": "Decline the opposing Counter Event trigger or trash the top Life of both players.",
        "OP12-081": "Check the opposing Leader battle target and the separate optional Life activation.",
        "OP15-031": "Choose any opposing rested Character, then compare its modified cost and attached DON!!.",
    },
    "catalog-target-fixes": {
        "OP13-064": "Protect Roger Pirates and Former Roger Pirates while negating unrelated allies.",
        "OP13-100": "Choose one recipient for up to two rested DON!! or decline activation.",
        "OP15-086": "Apply Rush only to the Straw Hat instance actually played from trash.",
        "OP15-111": "Allow either a Kalgara Leader or a Kalgara Character as the Rush recipient.",
        "OP15-119": "Reveal eligible Life and use the revealed card's cost for the power bonus.",
        "OP17-112": "Choose whether to move the opponent's top Life after drawing.",
        "ST13-007": "Choose zero or one Leader for the bonus after the matching Life play.",
        "ST13-010": "Choose zero or one Leader for the bonus after the matching Life play.",
        "ST13-014": "Choose zero or one Leader for the bonus after the matching Life play.",
        "ST16-002": "Assign the battle bonus after trashing the Music card.",
    },
    "extra-turn": {"OP05-119": "Payment, ordering, ownership and expiry across an additional turn."},
    "catalog-play-price": {
        "OP18-097": "Pay one fewer DON!! for an eligible Character while using its actual cost for a cost-limited effect.",
        "OP05-097": "Apply the hand play price to eligible Characters and exclude Events.",
    },
    "catalog-attack-payment": {
        "OP08-043": "Restrict only Characters present, check attack legality before discarding, resolve discard triggers, and require a fresh payment on a later attack.",
    },
}


def clauses(text):
    """Yield lossless spans except separating whitespace, including unrecognized prose."""
    start = 0
    for token in PARTS.finditer(text):
        value = token.group()
        # Several imported printings have no space between a reminder and the next heading.
        after = text[token.end():].lstrip()
        if value in {".", "!", "?", ";"} or (
            value.endswith(")") and (after.startswith("[") or re.match(r"^(When|If|At the start|At the end|This effect)\b", after))
        ) or (value.startswith("[") and normalized(value[1:-1]) in COMBAT_LABELS
              and not text[start:token.start()].strip() and after.startswith("[")):
            yield from trimmed(text, start, token.end())
            start = token.end()
    yield from trimmed(text, start, len(text))


def trimmed(text, left, right):
    value = text[left:right]
    if value.strip():
        yield left + len(value) - len(value.lstrip()), right - len(value) + len(value.rstrip())


def values(node, key):
    if isinstance(node, dict):
        for k, value in node.items():
            if k == key and isinstance(value, str):
                yield value
            yield from values(value, key)
    elif isinstance(node, list):
        for child in node:
            yield from values(child, key)


def canonical(text):
    return normalized(text).rstrip(".;")


def header_prefix(text):
    return re.match(r"^(?:\[[^\]]+\](?:\s*/\s*|\s*))*", text).group()


def headers(text):
    prefix = header_prefix(text)
    return [LABELS.get(normalized(tag), tag) for tag in TAG.findall(prefix)]


def operation_match(text, program):
    if "RUSH_CHARACTER" in program.get("flags", {}).get("keywords", []) and re.search(
        r"can attack characters on the turn in which it is played", text, re.I
    ):
        return True
    for restriction in program.get("prohibitions", []):
        pattern = PROHIBITIONS.get(restriction["type"])
        if pattern and re.search(pattern, text, re.I):
            return True
    event = program.get("replaces", {}).get("event")
    if event in REPLACEMENTS and re.search(REPLACEMENTS[event], text, re.I):
        return True
    for modifier in program.get("modifiers", []):
        kind = modifier.get("type")
        params = modifier.get("params", {})
        if kind == "GRANT_KEYWORD":
            plain = {"RUSH_CHARACTER": r"can attack characters on the turn in which it is played",
                     "CAN_ATTACK_ACTIVE": r"can (?:also )?attack (?:your opponent.s )?active characters"}
            if params.get("keyword") in plain and re.search(plain[params["keyword"]], text, re.I):
                return True
            for match in re.finditer(r"\b(?:gains?|has|have)\s+\[([^\]]+)\]", text, re.I):
                keyword = COMBAT.get(LABELS.get(normalized(match[1])))
                if keyword and keyword == params.get("keyword"):
                    return True
        if kind == "SET_POWER" and isinstance(params.get("value"), int):
            if re.search(rf"base power [^.;]*?becomes? {params['value']}\b", text, re.I):
                return True
        if kind in {"MODIFY_POWER", "MODIFY_COST"}:
            stat = "power" if kind == "MODIFY_POWER" else "cost"
            amount = params.get("amount")
            if isinstance(amount, dict):
                amount = amount.get("multiplier")
            if isinstance(amount, int) and re.search(re.escape(f"{amount:+d} {stat}") + r"\b",
                                                     text.replace("−", "-"), re.I):
                return True
    return False


def rule_candidates(text, programs):
    return [path for path, program in programs.items()
            if (pattern := RULES.get(program.get("rule", program).get("rule_type")))
            and re.search(pattern, text, re.I)]


def identify(text, programs, source, schema_errors, previous, follows_semicolon, rules):
    if schema_errors or not programs:
        return "missing-or-invalid-schema", []
    matched = [path for path, p in programs.items()
               if p.get("source_text") and canonical(text) == canonical(p["source_text"])]
    if matched:
        return "explicit-source-text", matched
    tags = headers(text)
    required_windows = {WINDOWS[tag] for tag in tags if tag in WINDOWS}
    required_combat = {COMBAT[tag] for tag in tags if tag in COMBAT}
    if required_windows or required_combat:
        candidates = [path for path, p in programs.items()
                      if required_windows.issubset(values(p.get("trigger"), "keyword"))
                      and required_combat.issubset(p.get("flags", {}).get("keywords", []))]
        if not candidates and len(required_windows) > 1 and not required_combat:
            # Some cards author one program for each side of a printed slash timing.
            by_window = [[path for path, p in programs.items() if window in values(p.get("trigger"), "keyword")]
                         for window in sorted(required_windows)]
            if all(by_window):
                candidates = sorted({path for matches in by_window for path in matches})
        return ("header-candidate" if candidates else "needs-review"), candidates
    if rules:
        return "rule-candidate", rules
    paths = [path for path, p in programs.items()
             if any(event in AUTO_EVENTS and re.search(AUTO_EVENTS[event], text, re.I)
                    for event in values(p.get("trigger"), "event"))]
    prose_windows = {"ON_KO": r"when this character is k\.o\.'d", "ON_OPPONENT_ATTACK": r"when your opponent attacks"}
    paths += [path for path, p in programs.items() if path not in paths
              and any(window in prose_windows and re.search(prose_windows[window], text, re.I)
                      for window in values(p.get("trigger"), "keyword"))]
    if paths:
        return "event-candidate", paths
    paths = [path for path, program in programs.items() if operation_match(text, program)]
    if paths:
        return "operation-candidate", paths
    if source == "trigger" or follows_semicolon or re.match(r"^(?:then\b|if you do\b)", text, re.I):
        if previous:
            return "continuation-candidate", previous
    return "needs-review", []


def card_evidence(card, runtime, names):
    schema = runtime["schema"] or {}
    programs = {f"effects/{i}": p for i, p in enumerate(schema.get("effects", []))}
    programs.update({f"rule_modifications/{i}": p for i, p in enumerate(schema.get("rule_modifications", []))})
    rows = []
    for source in ("effect", "trigger"):
        text = card[source]
        previous = []
        for left, right in clauses(text):
            segment = text[left:right]
            rules = rule_candidates(segment, programs)
            level, paths = identify(segment, programs, source, runtime["errors"], previous,
                                    text[:left].rstrip().endswith(";"), rules)
            markers = {}
            heading_end = len(header_prefix(segment))
            for marker in dict.fromkeys(BRACKETS.findall(segment)):
                role, identifier = classify(marker, names)
                positions = sorted({"heading" if m.start() < heading_end and role != "Printed name reference"
                                    else "inline-reference" for m in TAG.finditer(segment) if m[1] == marker})
                markers[marker] = {"role": role, "identifier": identifier, "occursAs": positions}
            row = dict(source=source, span=[left, right], markers=markers, evidence=level, programPaths=paths)
            # One clause can name an exact authored effect and a distinct setup rule.
            if other_rules := [path for path in rules if path not in paths]:
                row["alsoRuleCandidates"] = other_rules
            rows.append(row)
            previous = paths
    linked = {path for row in rows for path in row["programPaths"] + row.get("alsoRuleCandidates", [])}
    source_hash = hashlib.sha256((card["effect"] + "\n" + card["trigger"]).encode()).hexdigest()
    result = dict(name=card["name"], textHash=source_hash, printedKeywords=runtime["keywords"],
                  schemaErrors=runtime["errors"], clauses=rows, programs=programs,
                  unlinkedPrograms=sorted(set(programs) - linked))
    for file, fixtures in [("catalog-keywords", FIXTURE_SCOPES), ("catalog-special-rules", SPECIAL_FIXTURES),
                           ("catalog-errata", ERRATA_FIXTURES), *ADDITIONAL_FIXTURES.items()]:
        if card["id"] in fixtures:
            result["behaviorFixture"] = {"file": f"test/{file}.test.mjs", "scope": fixtures[card["id"]]}
    return result


def program_hash(programs):
    raw = json.dumps(programs, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


def apply_review(code, row, review):
    if review["textHash"] != row["textHash"] or review["programHash"] != program_hash(row["programs"]):
        raise ValueError(f"{code}: printed text or engine instructions changed; recheck this review")
    clauses_by_span = {f"{c['source']}/{c['span'][0]}": c for c in row["clauses"]}
    links = review.get("links", {})
    gaps = review.get("gaps", {})
    if links.keys() & gaps.keys():
        raise ValueError(f"{code}: the same clause has conflicting review results")
    for span, paths in links.items():
        if not paths or not set(paths).issubset(row["programs"]):
            raise ValueError(f"{code} {span}: unknown or empty program link")
        clauses_by_span[span].update(evidence="reviewed-program-link", programPaths=paths)
    for span, note in gaps.items():
        if not isinstance(note,str) or not note.strip():
            raise ValueError(f"{code} {span}: missing review note")
        clauses_by_span[span].update(evidence="review-finding", reviewNote=note)
    linked = {path for c in row["clauses"] for path in c["programPaths"] + c.get("alsoRuleCandidates", [])}
    row["unlinkedPrograms"] = sorted(set(row["programs"]) - linked)


def audit(cards, runtime):
    if set(cards) != set(runtime):
        raise ValueError("Card identities in the runtime differ from the imported catalog")
    names = {normalized(card["name"]) for card in cards.values()}
    rows = {code: card_evidence(card, runtime[code], names) for code, card in sorted(cards.items())}
    for code, review in json.loads((ROOT / "data/effect-reviews.json").read_bytes()).items():
        apply_review(code, rows[code], review)
    levels = Counter(clause["evidence"] for row in rows.values() for clause in row["clauses"])
    return dict(formatVersion=1, scope="Current local 1v1 catalog; structural evidence",
                summary=dict(cards=len(rows), cardsWithText=sum(bool(r["clauses"]) for r in rows.values()),
                             cardsWithSchemaErrors=sum(bool(r["schemaErrors"]) for r in rows.values()),
                             clauses=sum(levels.values()), byEvidence=dict(sorted(levels.items())),
                             programs=sum(len(r["programs"]) for r in rows.values()),
                             unlinkedPrograms=sum(len(r["unlinkedPrograms"]) for r in rows.values())),
                cards=rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--card", help="Show one card, including the local text for each span.")
    parser.add_argument("--out", type=Path, help="Write the full audit as JSON or .json.gz.")
    parser.add_argument("--check", type=Path, help="Verify an existing full audit against the live definitions.")
    args = parser.parse_args()
    cards = json.loads((ROOT / "data/cards.json").read_text(encoding="utf-8"))
    runtime = json.loads(subprocess.check_output(["node", str(ROOT / "scripts/export-catalog-schemas.mjs")]))
    report = audit(cards, runtime)
    if args.check:
        data = args.check.read_bytes()
        if args.check.suffix == ".gz":
            data = gzip.decompress(data)
        if json.loads(data) != report:
            parser.exit(1, "Card effect evidence differs from the current catalog or engine.\n")
    if args.out:
        data = (json.dumps(report, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
        args.out.write_bytes(gzip.compress(data, mtime=0) if args.out.suffix == ".gz" else data)
    if args.card:
        code = args.card.upper()
        if code not in cards:
            parser.error("Unknown card number " + code)
        result = report["cards"][code]
        for clause in result["clauses"]:
            start, end = clause["span"]
            clause["text"] = cards[code][clause["source"]][start:end]
    else:
        result = report["summary"]
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
