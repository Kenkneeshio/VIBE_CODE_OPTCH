import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

scripts=Path(__file__).resolve().parents[1]/"scripts"


def module(name):
    spec=importlib.util.spec_from_file_location(name,scripts/(name+".py"))
    loaded=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


resources=module("neural_resources")


class ResourceTests(unittest.TestCase):
    def test_live_targets_back_off_and_recover(self):
        target=resources.targets()
        self.assertEqual(target,dict(cpu=90,ram=90,gpu=90))
        governor=resources.ResourceController(target,16)
        free=governor.sample(target,30,40,20,10,18000)
        squeezed=governor.sample(resources.targets(cpu=35,ram=60,gpu=40),96,91,99,97,512)
        self.assertLess(squeezed["workers"],free["workers"])
        self.assertLess(squeezed["gpuShare"],free["gpuShare"])
        self.assertLess(squeezed["gpuDuty"],free["gpuDuty"])
        self.assertEqual(squeezed["inFlight"],1)
        self.assertTrue(squeezed["memoryPressure"])
        for _ in range(30):
            recovered=governor.sample(target,10,40,12,10,18000)
        self.assertEqual(recovered["workers"],16)
        self.assertEqual(recovered["gpuDuty"],100)
        self.assertEqual(recovered["gpuShare"],100)
        self.assertFalse(recovered["memoryPressure"])

    def test_invalid_targets(self):
        for bad in (0,101,False,32.5):
            with self.assertRaises(ValueError):resources.targets(ram=bad)

    def test_feature_spill_preserves_training_rows_and_splits(self):
        import numpy as np
        ppo=module("neural-ppo")
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/"games.jsonl"
            data=[]
            for game in range(30):
                group="ram/"+str(game)
                for ply in (0,2):
                    row=dict(group=group,seat="p1",outcome=1,played=1,oldLogP=-.4,ply=ply,features=[[game,ply],[game+1,ply+1]])
                    if ply==2:row["replay"]=dict(group=group,winner="p1",student="p1")
                    data.append(json.dumps(row))
            path.write_text("\n".join(data))
            args=(path,{"mean":[1.,0.],"scale":[1.,1.]},{"games":30,"decisions":60},620)
            with patch.object(ppo.pacer,"read",return_value={}):
                plain=ppo.read_data(*args)
            with patch.object(ppo.pacer,"read",return_value={"memoryPressure":True}):
                spill=ppo.read_data(*args)
            self.assertTrue(ppo.pacer.spilled)
            self.assertEqual(plain[2],spill[2])
            for left,right in zip(plain[:2],spill[:2]):
                self.assertEqual(len(left),len(right))
                for a,b in zip(left,right):
                    np.testing.assert_array_equal(a[0],b[0])
                    self.assertEqual(a[1:],b[1:])


if __name__=="__main__":unittest.main()
