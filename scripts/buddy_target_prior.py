"""Versioned Buddy damage-target calibration shared by inference and PPO training."""
import hashlib
import json
import math
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F


CARDS=Path(__file__).resolve().parents[1]/"data/cards.json"
SCHEMA="buddy-conditional-leader-target-v1"
ATTACK = np.float32(5 / 18)
LEADER = np.float32(1 / 7)
REVIEWED_LEADERS = {"ST01-001", "OP01-001", "OP13-003", "OP18-021"}


class TargetRule:
    def __init__(self, cards):
        self.index = {k: i + 1 for i, k in enumerate(sorted(cards))}
        self.count = len(cards)
        self.leaders = {self.index[k] for k in REVIEWED_LEADERS}
        # Unknown special text is skipped. The four reviewed Leaders have only
        # continuous or main-phase effects; effective public power includes them.
        self.safe = {self.index[k] for k, c in cards.items() if k in REVIEWED_LEADERS or
                     (c["kind"] == "CHARACTER" and (not c.get("effect") or
                      c["effect"] in ("[Rush] (This card can attack on the turn in which it is played.)",
                       "[Blocker] (After your opponent declares an attack, you may rest this card to make it the new target of the attack.)")))}

    def pairs(self, context, options):
        if context[64] != 1 or (context[17] > 0) == (context[49] > 0):
            return []
        groups = defaultdict(list)
        eligible = np.flatnonzero((options[:,40] == ATTACK) & (options[:,21] == LEADER))
        for i in eligible:
            row = options[i]
            source, target = (round(float(row[k]) * self.count) for k in (0,20))
            if source in self.safe and target in self.leaders and row[2] == .25 and row[22] in (.5, 1.):
                groups[row[:20].tobytes()].append(int(i))
        pairs = []
        for group in groups.values():
            # Two copies of the same attacker may share all public features.
            # Refuse to infer individual identity in that case.
            if len(group) != 2: continue
            a,b = group
            if options[a,22] == options[b,22]: continue
            if (options[a,22] == .5) == (context[17] > 0): rich, empty = a,b
            else: rich, empty = b,a
            if options[rich,6] >= options[rich,26]:
                pairs.append((empty,rich))
        return pairs



@lru_cache(maxsize=1)
def card_digest():
    return hashlib.sha256(CARDS.read_bytes()).hexdigest()


@lru_cache(maxsize=1)
def current_rule():
    return TargetRule(json.loads(CARDS.read_bytes()))


def validate(prior):
    if not isinstance(prior,dict) or prior.get("schema")!=SCHEMA or prior.get("inputDimensions")!=[272,256,48]:
        raise ValueError("Invalid Buddy target-calibration schema")
    if (prior.get("cardDatabaseSHA256")!=card_digest() or prior.get("rulesVersion")!="buddy-20261203" or
        prior.get("encoder")!="opai-public-history-20261203.1"):
        raise ValueError("Buddy target calibration has incompatible cards, rules or encoder")
    for field in ("poolHash","founderSHA256"):
        value=prior.get(field)
        if not isinstance(value,str) or len(value)!=64 or any(c not in "0123456789abcdef" for c in value):
            raise ValueError("Invalid calibration provenance "+field)
    bias=prior.get("bias")
    if not isinstance(bias,(int,float)) or not math.isfinite(bias) or not 0<=bias<=16:
        raise ValueError("Invalid Buddy target-calibration bias")
    return dict(prior)


def load_buddy_target_calibration(path,*,founder_sha256,pool_hash,rules_version,encoder):
    prior=validate(json.loads(Path(path).read_bytes()))
    if (prior["founderSHA256"],prior["poolHash"],prior["rulesVersion"],prior["encoder"]) != (
        founder_sha256,pool_hash,rules_version,encoder):
        raise ValueError("Buddy target calibration does not match supplied founder, pool, rules and encoder")
    return prior


def packed_pairs(menus,device):
    positions=[]
    offset=0
    rule=current_rule()
    for base,context,opts in menus:
        positions.extend((offset+a,offset+b) for a,b in rule.pairs(context,opts))
        offset+=len(base)
    if not positions:return None
    return torch.tensor(positions,dtype=torch.long,device=device).T.unbind()


def conditional_log_probs(original,pairs,bias,temperature,owners):
    if not bias or pairs is None:return original
    empty,rich=pairs
    left,right=original[empty],original[rich]
    mass=torch.logaddexp(left,right)
    per_pair=temperature[owners[empty]] if torch.is_tensor(temperature) else temperature
    delta=right-left+bias/per_pair
    result=original.clone()
    result[empty]=mass+F.logsigmoid(-delta)
    result[rich]=mass+F.logsigmoid(delta)
    return result


def greedy_target(chosen,probs,pairs,owners):
    if pairs is None:return chosen
    empty,rich=pairs
    group=owners[empty]
    before=chosen[group]
    # Keep the initial action-group decision even if its adjusted conditional
    # probabilities split differently. This also preserves cross-group ties.
    replace=((before==empty) & (probs[rich]>probs[empty])) | ((before==rich) & (probs[empty]>probs[rich]))
    result=chosen.clone()
    result[group[replace]]=torch.where(before[replace]==empty[replace],rich[replace],empty[replace])
    return result
