# English card-text inventory

Regenerate with `python scripts/effect_inventory.py` after importing the catalog. Use `--check` to detect drift or `--json FILE` for the record for every card number.

Download the [clause-by-clause engine audit](../public/card-effect-audit.json.gz) or run `python scripts/effect_evidence.py --card ST01-006` for a card's text, standardized terms and 1v1 engine programs. The audit includes every printed effect and Life Trigger span, candidate program links, unlinked programs and missing or invalid schemas. An exact source-text match identifies the authored program. A header, event, operation, rule or continuation match suggests a program for review. Manually reviewed links are bound to the exact text and engine program by fingerprints. A review finding describes a confirmed discrepancy and places the card on hold for standard catalog matches and training. A needs-review span awaits a mapping. Behavioral tests establish what actually happens on a board. Run `node --test test/catalog-keywords.test.mjs` for the six combat keywords.

Rebuild the download with `python scripts/effect_evidence.py --out public/card-effect-audit.json.gz`. Use `--check public/card-effect-audit.json.gz` to detect drift in text, tags or programs. The downloadable spans use Unicode code-point offsets into the corresponding effect or trigger field in data/cards.json. The card query displays that text directly.

The snapshot contains **2,970 card numbers**. 2,675 contain effect or Trigger text. The practice deck manifests reference 21 distinct card numbers, including Leaders.

48 card numbers have text with no square-bracket marker. Include those in the prose review.
Audit fingerprint: `acd12af15109dd43fa3566f12408c4044abcb0e163fecd5b94bea68132a5a791`.

There are 228 distinct square-bracket strings, 65 brace-delimited type references and 9 quoted fragments. 0 square-bracket strings require lexical classification.

Counts are unique card numbers mentioning the term anywhere in effect or Trigger text. A mention can grant, deny, invoke or merely reference an ability. The report certifies vocabulary coverage only. Reviewed ability programs and interaction tests determine playability.

## Rules vocabulary


| Printed marker | Implementation role | Planned identifier | Cards | Example |
| --- | --- | --- | --- | --- |
| `Activate: Main` | Activation window | `activateMainAbility` | 398 | `EB01-007` |
| `End of Your Turn` | Automatic timing | `ownEndPhaseStarted` | 59 | `EB01-021` |
| `On Block` | Automatic timing | `sourceBlocked` | 14 | `EB04-053` |
| `On K.O.` | Automatic timing | `sourceKnockedOut` | 182 | `EB01-036` |
| `On Play` | Automatic timing | `cardPlayed` | 1011 | `EB01-002` |
| `On Your Opponent's Attack` | Automatic timing | `opposingAttackDeclared` | 64 | `EB01-002` |
| `When Attacking` | Automatic timing | `attackDeclaredBySource` | 266 | `EB01-001` |
| `Banish` | Combat keyword | `replaceLifeToHandWithTrash` | 31 | `OP01-067` |
| `Blocker` | Combat keyword | `offerBlock` | 392 | `EB01-006` |
| `Double Attack` | Combat keyword | `setAttackDamage(2)` | 34 | `EB02-018` |
| `Rush` | Combat keyword | `allowNewAttacker(anyLegalTarget)` | 108 | `EB01-003` |
| `Rush: Character` | Combat keyword | `allowNewAttacker(characterOnly)` | 12 | `EB04-007` |
| `Unblockable` | Combat keyword | `forbidBlock` | 15 | `EB04-024` |
| `Trigger` | Damage option | `offerLifeTrigger` | 555 | `EB01-010` |
| `Counter` | Event window | `activateCounterEvent` | 217 | `EB01-009` |
| `Main` | Event window | `activateMainEvent` | 308 | `EB01-020` |
| `Once Per Turn` | Usage limit | `limitPerInstanceAbilityTurn` | 328 | `EB01-002` |
| `DON!! x1` | Validity condition | `attachedDonAtLeast(1)` | 184 | `EB01-001` |
| `DON!! x2` | Validity condition | `attachedDonAtLeast(2)` | 43 | `EB01-006` |
| `DON!! x3` | Validity condition | `attachedDonAtLeast(3)` | 2 | `OP12-020` |
| `Opponent's Turn` | Validity condition | `isOpponentsTurn` | 85 | `EB02-003` |
| `Your Turn` | Validity condition | `isControllersTurn` | 114 | `EB01-014` |

## Operation families

Matchers help prioritize review. A card may match many families. The per-card JSON retains text hashes, candidates and cards with zero matches.

| Candidate family | Matching cards | Example |
| --- | --- | --- |
| `chooseBranch` | 25 | `EB01-052` |
| `orderSelected` | 278 | `EB01-009` |
| `draw` | 441 | `EB01-011` |
| `lookRevealSearch` | 322 | `EB01-009` |
| `moveCard` | 1426 | `EB01-002` |
| `playCard` | 1258 | `EB01-002` |
| `activateNamedEffect` | 101 | `EB01-020` |
| `shuffle` | 10 | `OP01-069` |
| `knockOut` | 578 | `EB01-008` |
| `orientCard` | 1320 | `EB01-002` |
| `turnFace` | 67 | `EB01-040` |
| `changeDon` | 916 | `EB01-001` |
| `adjustPower` | 874 | `EB01-001` |
| `adjustCost` | 1014 | `EB01-001` |
| `adjustCounter` | 222 | `EB01-001` |
| `grantOrRemoveAbility` | 759 | `EB01-001` |
| `grantNameTypeAttribute` | 43 | `EB02-016` |
| `restrictOrPermit` | 253 | `EB01-003` |
| `replaceEvent` | 87 | `EB01-008` |
| `redirectAttack` | 247 | `EB01-006` |
| `dealDamage` | 56 | `EB03-050` |
| `scheduleTurnOrExpiry` | 885 | `EB01-001` |
| `declareOutcome` | 3 | `OP03-040` |
| `deckConstructionRule` | 3 | `OP12-001` |

## Exact printed names referenced in square brackets

Square-bracket references are matched against the printed catalog by a normalized lookup. Compile exact name predicates against reviewed name IDs. Explicit aliases require separate rules.

| Name | Cards | Example |
| --- | --- | --- |
| `Absalom` | 1 | `OP16-105` |
| `Alvida` | 1 | `OP09-043` |
| `Antlerkov` | 1 | `OP16-025` |
| `Artificial Devil Fruit SMILE` | 1 | `OP01-098` |
| `Baron Tamago` | 1 | `OP08-071` |
| `Baroque Works` | 1 | `OP01-090` |
| `Bartolomeo` | 1 | `P-029` |
| `Basil Hawkins` | 1 | `OP14-010` |
| `Belo Betty` | 1 | `OP05-015` |
| `Bepo` | 1 | `OP01-049` |
| `Bian` | 1 | `OP10-053` |
| `Biscuit Warrior` | 1 | `OP08-064` |
| `Black Maria` | 1 | `OP08-074` |
| `Black Vortex` | 1 | `OP16-115` |
| `Blueno` | 3 | `EB01-033` |
| `Blugori` | 1 | `OP02-074` |
| `Boa Hancock` | 5 | `EB03-029` |
| `Bobby Funk` | 1 | `OP15-043` |
| `Bonk Punch` | 1 | `OP09-012` |
| `Brannew` | 1 | `OP03-089` |
| `Brogy` | 1 | `OP17-085` |
| `Brook` | 1 | `OP15-034` |
| `Buchi` | 1 | `OP03-027` |
| `Buena Festa` | 1 | `ST05-014` |
| `Buggy` | 9 | `EB02-018` |
| `Bunkov` | 1 | `OP16-029` |
| `Caesar Clown` | 1 | `OP10-021` |
| `Camie` | 3 | `OP06-025` |
| `Capone"Gang"Bege` | 1 | `OP11-101` |
| `Captain John` | 1 | `OP17-044` |
| `Captains Assembled` | 1 | `OP12-097` |
| `Caribou` | 2 | `OP07-025` |
| `Cavendish` | 1 | `EB01-012` |
| `Charlotte Anana` | 1 | `OP11-065` |
| `Charlotte Katakuri` | 2 | `EB03-032` |
| `Charlotte Linlin` | 7 | `OP03-117` |
| `Charlotte Oven` | 1 | `OP17-102` |
| `Charlotte Pudding` | 2 | `OP03-112` |
| `Charlotte Smoothie` | 1 | `P-090` |
| `Chess` | 2 | `OP08-004` |
| `Come On!! We'll Fight You!!` | 1 | `OP09-020` |
| `Corrida Coliseum` | 1 | `OP04-082` |
| `Count Niwatori` | 1 | `OP08-073` |
| `Daifugo` | 1 | `OP02-078` |
| `Dereshi!` | 1 | `OP09-117` |
| `Disappointed?` | 1 | `OP14-099` |
| `Dogura` | 1 | `OP02-010` |
| `Donquixote Doflamingo` | 1 | `OP05-040` |
| `Donquixote Rosinante` | 3 | `EB02-025` |
| `Dorry` | 1 | `OP17-092` |
| `Dr. Hogback` | 3 | `OP06-090` |
| `Dr.Kureha` | 1 | `OP08-015` |
| `Dracule Mihawk` | 3 | `OP09-034` |
| `Edward Weevil` | 2 | `OP07-049` |
| `Edward.Newgate` | 7 | `OP02-024` |
| `Emporio.Ivankov` | 2 | `OP02-070` |
| `Enel` | 5 | `EB01-060` |
| `Eustass"Captain"Kid` | 2 | `OP01-051` |
| `Fish-Man Island` | 1 | `OP11-110` |
| `Fossa` | 1 | `OP17-010` |
| `Foxy` | 1 | `OP07-078` |
| `Franky` | 1 | `P-027` |
| `Fullalead` | 2 | `OP16-102` |
| `Fullbody` | 1 | `OP02-100` |
| `GERMA 66` | 1 | `OP06-078` |
| `Gaimon` | 1 | `EB02-014` |
| `Galley-La Company` | 1 | `EB02-032` |
| `Gecko Moria` | 4 | `OP07-042` |
| `Gerd` | 1 | `OP17-081` |
| `Gloriosa (Grandma Nyon)` | 1 | `OP07-041` |
| `Gol.D.Roger` | 1 | `OP13-075` |
| `Gonbe` | 1 | `OP18-028` |
| `Hannyabal` | 1 | `OP02-083` |
| `He Possesses the World's Most Brilliant Mind` | 1 | `OP07-114` |
| `Heavenly Warriors` | 1 | `OP15-073` |
| `Helmeppo` | 2 | `EB04-047` |
| `Holly` | 1 | `OP05-101` |
| `Hotori` | 2 | `OP05-103` |
| `Hurry Up and Make Me the Pirate King!` | 1 | `OP14-097` |
| `I Do Not Forgive Those Who Laugh at My Family!!!` | 1 | `OP10-078` |
| `I'm Gonna Be a Navy Officer!!!` | 1 | `OP11-099` |
| `Ice Oni` | 2 | `OP04-046` |
| `Iceburg` | 1 | `OP03-075` |
| `Imu` | 2 | `OP13-082` |
| `Itomimizu` | 1 | `OP07-060` |
| `Izo` | 2 | `OP03-003` |
| `Jack` | 1 | `OP17-061` |
| `Jango` | 1 | `OP02-111` |
| `Jewelry Bonney` | 2 | `EB04-002` |
| `Jinbe` | 3 | `OP07-045` |
| `Kaido` | 1 | `EB04-040` |
| `Kalgara` | 2 | `OP08-109` |
| `Karoo` | 1 | `OP18-009` |
| `Kelly Funk` | 1 | `OP15-050` |
| `Killer` | 1 | `OP05-064` |
| `Kin'emon` | 2 | `OP10-026` |
| `King` | 3 | `EB04-031` |
| `Koala` | 3 | `EB03-042` |
| `Koby` | 1 | `OP16-064` |
| `Kokoro` | 1 | `OP03-062` |
| `Kotori` | 2 | `OP05-111` |
| `Kouzuki Hiyori` | 1 | `EB01-013` |
| `Kouzuki Momonosuke` | 4 | `OP06-107` |
| `Kouzuki Oden` | 7 | `EB03-016` |
| `Krieg` | 1 | `OP15-038` |
| `Kujyaku` | 1 | `OP11-004` |
| `Kung Fu Jugon` | 2 | `OP04-005` |
| `Kuro` | 2 | `OP03-036` |
| `Kuromarimo` | 2 | `OP08-005` |
| `Kurozumi Semimaru` | 1 | `OP01-099` |
| `Kuzan` | 1 | `OP10-082` |
| `Laboon` | 1 | `EB02-048` |
| `Leo` | 1 | `OP10-057` |
| `Let's Crash This Wedding!!!` | 1 | `OP11-060` |
| `Lilith` | 2 | `OP07-111` |
| `Lily Carnation` | 1 | `OP06-004` |
| `Lim` | 1 | `OP09-037` |
| `Lucy` | 2 | `OP15-054` |
| `Lulucia Kingdom` | 1 | `EB04-006` |
| `Marshall.D.Teach` | 2 | `OP16-116` |
| `Megalo` | 2 | `EB05-014` |
| `Merry Go` | 1 | `EB02-033` |
| `Miss.Valentine(Mikita)` | 1 | `OP14-087` |
| `Mohji` | 2 | `OP02-052` |
| `Monkey.D.Garp` | 3 | `EB02-049` |
| `Monkey.D.Luffy` | 40 | `EB03-059` |
| `Monster` | 1 | `OP09-010` |
| `Mont Blanc Noland` | 2 | `OP12-116` |
| `More Pizza!!` | 1 | `OP07-037` |
| `Mr.2.Bon.Kurei(Bentham)` | 1 | `OP14-091` |
| `Mr.3(Galdino)` | 2 | `OP09-056` |
| `My Era...Begins!!` | 1 | `OP09-096` |
| `Nami` | 11 | `EB02-017` |
| `Nefeltari Vivi` | 6 | `EB03-011` |
| `New Genesis` | 1 | `ST11-004` |
| `Nico Robin` | 7 | `EB03-042` |
| `Oars` | 1 | `OP15-080` |
| `Ohm` | 1 | `OP15-071` |
| `Onigashima Island` | 1 | `EB03-044` |
| `Otama` | 1 | `OP07-022` |
| `Pacifista` | 2 | `OP01-074` |
| `Page One` | 1 | `ST04-002` |
| `Pekoms` | 1 | `OP08-029` |
| `Penguin` | 1 | `OP01-044` |
| `Perona` | 4 | `EB03-049` |
| `Pica` | 1 | `OP05-032` |
| `Pickles` | 1 | `OP07-069` |
| `Plague Rounds` | 1 | `OP04-046` |
| `Portgas.D.Ace` | 15 | `EB02-006` |
| `Prisoner of Impel Down` | 5 | `OP16-031` |
| `Queen` | 2 | `OP08-080` |
| `Raki` | 1 | `OP06-113` |
| `Rebecca` | 5 | `OP04-082` |
| `Richie` | 1 | `OP09-053` |
| `Ripper` | 1 | `OP11-096` |
| `Rob Lucci` | 1 | `OP07-088` |
| `Rock` | 1 | `OP10-008` |
| `Rocks.D.Xebec` | 1 | `OP17-055` |
| `Roronoa Zoro` | 5 | `OP12-026` |
| `Sabo` | 8 | `EB02-002` |
| `Saint Shalria` | 1 | `OP13-086` |
| `Saint Shamrock` | 1 | `OP18-085` |
| `San-Gorou` | 1 | `ST26-001` |
| `Sanji` | 16 | `EB02-059` |
| `Sarfunkel` | 1 | `EB02-012` |
| `Satori` | 2 | `OP15-064` |
| `Scarlet` | 1 | `EB01-042` |
| `Scotch` | 1 | `OP10-017` |
| `Scratchmen Apoo` | 1 | `OP10-108` |
| `Sengoku` | 1 | `OP12-047` |
| `Senor Pink` | 1 | `EB05-038` |
| `Shachi` | 1 | `OP01-050` |
| `Shanks` | 5 | `OP12-007` |
| `Shirahoshi` | 14 | `EB03-052` |
| `Shura` | 2 | `OP05-106` |
| `Silvers Rayleigh` | 5 | `EB04-009` |
| `Sleeptids` | 2 | `OP18-083` |
| `Smiley` | 2 | `OP01-069` |
| `Smoker` | 1 | `ST19-003` |
| `Sogeking` | 1 | `OP18-038` |
| `Spandam` | 5 | `EB01-044` |
| `Spandine` | 1 | `EB01-043` |
| `Stussy` | 1 | `OP04-084` |
| `Sugar` | 1 | `EB03-005` |
| `Tashigi` | 2 | `OP06-050` |
| `The Ark Noah` | 1 | `OP06-033` |
| `The Five Elders Are at Your Service!!!` | 1 | `OP13-096` |
| `The Outcome Will Tell Us Who's Strong and Who's Weak` | 1 | `OP15-037` |
| `Tony Tony.Chopper` | 5 | `EB02-016` |
| `Trafalgar Law` | 8 | `EB03-062` |
| `Ulti` | 1 | `OP08-092` |
| `Upper Yard` | 4 | `OP06-114` |
| `Usopp` | 4 | `EB02-024` |
| `Uta` | 12 | `EB03-003` |
| `Van Augur` | 1 | `OP18-080` |
| `Vegapunk` | 8 | `EB02-056` |
| `Vergo` | 1 | `OP10-004` |
| `Vinsmoke Ichiji` | 1 | `OP06-060` |
| `Vinsmoke Niji` | 1 | `OP06-064` |
| `Vinsmoke Reiju` | 1 | `OP06-068` |
| `Vinsmoke Yonji` | 1 | `OP06-066` |
| `Viscount Hiyoko` | 1 | `OP08-070` |
| `Wanda` | 2 | `OP02-044` |
| `Who's.Who` | 1 | `OP04-051` |
| `Yamato` | 4 | `OP16-096` |
| `Zou` | 2 | `EB02-013` |

## Type and quoted references

The brace table records exact printed type references. Determine whether each quoted fragment is a partial card name or a partial type from the surrounding clause.

| Brace-delimited type | Cards | Example |
| --- | --- | --- |
| `Admiral` | 2 | `OP16-060` |
| `Alabasta` | 20 | `EB03-006` |
| `Amazon Lily` | 9 | `EB03-029` |
| `Animal` | 11 | `EB01-009` |
| `Animal Kingdom Pirates` | 21 | `EB03-039` |
| `Baroque Works` | 7 | `OP01-079` |
| `Big Mom Pirates` | 28 | `EB03-033` |
| `Blackbeard Pirates` | 26 | `OP09-083` |
| `Celestial Dragons` | 13 | `OP05-084` |
| `Cross Guild` | 13 | `EB05-021` |
| `Donquixote Pirates` | 28 | `EB01-019` |
| `Dressrosa` | 40 | `EB01-042` |
| `Drum Kingdom` | 4 | `OP08-001` |
| `East Blue` | 22 | `EB02-011` |
| `Egghead` | 21 | `EB03-059` |
| `Elbaph` | 10 | `OP17-080` |
| `FILM` | 30 | `EB03-020` |
| `Firetank Pirates` | 3 | `OP11-042` |
| `Fish-Man` | 32 | `EB02-011` |
| `Fish-Man Island` | 4 | `OP11-030` |
| `Five Elders` | 5 | `OP13-082` |
| `Foxy Pirates` | 12 | `EB04-033` |
| `GERMA 66` | 8 | `EB02-039` |
| `Galley-La Company` | 3 | `OP03-058` |
| `Heart Pirates` | 7 | `OP01-049` |
| `Holy Knights of God` | 5 | `OP18-084` |
| `Homies` | 2 | `OP04-111` |
| `Impel Down` | 30 | `EB01-021` |
| `Jailer Beast` | 1 | `OP02-073` |
| `Kid Pirates` | 10 | `EB04-035` |
| `Kuja Pirates` | 14 | `EB03-029` |
| `Kurozumi Clan` | 1 | `OP01-099` |
| `Land of Wano` | 41 | `EB01-001` |
| `Mary Geoise` | 2 | `OP13-079` |
| `Merfolk` | 21 | `EB02-055` |
| `Minks` | 14 | `EB04-013` |
| `Mountain Bandits` | 1 | `OP13-009` |
| `Muggy Kingdom` | 1 | `ST12-003` |
| `Music` | 2 | `OP13-024` |
| `Navy` | 46 | `EB02-044` |
| `Neptunian` | 11 | `EB03-052` |
| `New Fish-Man Pirates` | 4 | `OP06-024` |
| `ODYSSEY` | 17 | `EB03-037` |
| `Punk Hazard` | 6 | `EB05-007` |
| `Red-Haired Pirates` | 13 | `OP09-002` |
| `Revolutionary Army` | 40 | `EB02-002` |
| `Rocks Pirates` | 1 | `OP17-118` |
| `SMILE` | 9 | `EB01-024` |
| `SWORD` | 6 | `EB03-008` |
| `Scientist` | 2 | `EB02-056` |
| `Shandian Warrior` | 10 | `OP06-113` |
| `Sky Island` | 11 | `EB02-052` |
| `Straw Hat Crew` | 78 | `EB02-003` |
| `Sugar` | 1 | `OP18-071` |
| `Supernovas` | 39 | `EB01-012` |
| `The Akazaya Nine` | 2 | `OP01-040` |
| `The Franky Family` | 2 | `OP18-034` |
| `The Seven Warlords of the Sea` | 16 | `OP01-060` |
| `The Tontattas` | 1 | `OP10-053` |
| `The Vinsmoke Family` | 6 | `EB05-031` |
| `Thriller Bark Pirates` | 30 | `EB03-045` |
| `Vassals` | 1 | `OP15-073` |
| `Vice Admiral` | 1 | `OP18-117` |
| `Water Seven` | 11 | `EB01-031` |
| `Whitebeard Pirates` | 2 | `EB01-002` |

| Quoted fragment | Cards | Example |
| --- | --- | --- |
| `Ace` | 1 | `OP16-015` |
| `Baroque Works` | 34 | `EB01-027` |
| `CP` | 30 | `EB01-043` |
| `GERMA` | 7 | `EB03-038` |
| `Navy` | 1 | `EB04-044` |
| `Red-Haired Pirates` | 5 | `OP17-021` |
| `Rocks Pirates` | 8 | `OP17-039` |
| `Roger Pirates` | 9 | `OP12-007` |
| `Whitebeard Pirates` | 52 | `EB02-028` |
