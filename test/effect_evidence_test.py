import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from effect_evidence import apply_review, audit, clauses, program_hash
from sync_cards import apply_catalog_errata, text_of
from bs4 import BeautifulSoup


class EffectEvidenceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cards = json.loads((ROOT / "data/cards.json").read_bytes())
        runtime = json.loads(subprocess.check_output(["node", str(ROOT / "scripts/export-catalog-schemas.mjs")]))
        cls.audit = audit(cls.cards, runtime)

    def test_every_character_and_link_accounted_for(self):
        for code, card in self.cards.items():
            row = self.audit["cards"][code]
            linked = set()
            for source in ("effect", "trigger"):
                previous = 0
                for clause in (c for c in row["clauses"] if c["source"] == source):
                    left, right = clause["span"]
                    self.assertGreaterEqual(left, previous, code)
                    self.assertGreater(right, left, code)
                    self.assertFalse(card[source][previous:left].strip(), code)
                    previous = right
                    for path in clause["programPaths"] + clause.get("alsoRuleCandidates", []):
                        self.assertIn(path, row["programs"], code)
                        linked.add(path)
                self.assertFalse(card[source][previous:].strip(), code)
            self.assertEqual(set(row["programs"]) - linked, set(row["unlinkedPrograms"]), code)

    def test_printed_references_and_combined_windows(self):
        rows = self.audit["cards"]
        self.assertEqual(rows["P-118"]["printedKeywords"], [])
        self.assertEqual(rows["P-118"]["clauses"][0]["markers"]["Trigger"]["role"], "Damage option")
        self.assertEqual(rows["P-118"]["clauses"][0]["markers"]["Trigger"]["occursAs"], ["inline-reference"])
        self.assertEqual(rows["ST32-004"]["clauses"][0]["evidence"], "operation-candidate")
        self.assertEqual(rows["ST32-004"]["printedKeywords"], [])
        for code, window in [("ST01-014", "TRIGGER"), ("OP03-017", "TRIGGER")]:
            trigger = next(c for c in rows[code]["clauses"] if c["source"] == "trigger")
            self.assertEqual(rows[code]["programs"][trigger["programPaths"][0]]["trigger"]["keyword"], window)
        multi = rows["OP03-017"]["clauses"][0]
        self.assertEqual(multi["programPaths"], ["effects/0"])
        self.assertEqual(multi["evidence"], "header-candidate")
        self.assertEqual(rows["OP13-114"]["clauses"][0]["programPaths"], ["effects/0", "effects/1"])
        self.assertEqual(rows["OP13-079"]["clauses"][0]["programPaths"],
                         ["rule_modifications/0", "rule_modifications/1"])
        self.assertEqual(rows["OP13-003"]["clauses"][0]["alsoRuleCandidates"], ["rule_modifications/0"])
        self.assertEqual(list(clauses("Give one DON!! card.")), [(0, 20)])

    def test_every_clause_has_a_candidate_or_an_explicit_finding_and_every_program_is_linked(self):
        for code, record in self.audit["cards"].items():
            self.assertFalse(record["schemaErrors"], code)
            self.assertFalse(record["unlinkedPrograms"], code)
            for clause in record["clauses"]:
                self.assertTrue(clause["programPaths"] or clause.get("reviewNote"), (code,clause))

    def test_manual_reviews_expire_when_card_text_or_engine_program_changes(self):
        row = self.audit["cards"]["ST01-006"]
        review = {"textHash":row["textHash"], "programHash":program_hash(row["programs"])}
        for field in review:
            with self.assertRaisesRegex(ValueError, "recheck this review"):
                apply_review("ST01-006", row, {**review, field:"new-version"})

    def test_attribute_tags_and_repeatable_errata(self):
        row = BeautifulSoup('<div class="text"><h3>Effect</h3>A <Slash> attribute or <Slash> attribute.</div>', "html.parser")
        self.assertEqual(text_of(row, ".text"), "A ＜Slash＞ attribute or ＜Slash＞ attribute.")
        corrections = json.loads((ROOT / "data/card-errata.json").read_bytes())["corrections"]
        cards = {c["id"]: dict(self.cards[c["id"]]) for c in corrections}
        for c in corrections:
            cards[c["id"]][c["field"]] = cards[c["id"]][c["field"]].replace(c["after"], c["before"])
        apply_catalog_errata(cards)
        apply_catalog_errata(cards)
        self.assertEqual(cards, {c["id"]: self.cards[c["id"]] for c in corrections})


if __name__ == "__main__":
    unittest.main()
