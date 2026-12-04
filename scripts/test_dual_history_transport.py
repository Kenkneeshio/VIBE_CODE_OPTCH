import base64
import io
import struct
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from dual_history_rollouts import Inference, RulesWorker, decode, encode


def worker_with_reply(reply):
    worker=RulesWorker.__new__(RulesWorker)
    worker.name="duel"
    worker.bytes=0
    worker.reader=io.BytesIO(reply)
    worker.process=SimpleNamespace(stdin=io.BytesIO(),poll=lambda:0)
    return worker


def frame(header,body):
    metadata=encode(header)
    return b"\x1e"+struct.pack("<II",len(metadata),len(body))+metadata+body


class TransportTest(unittest.TestCase):
    def test_binary_batch_reconstructs_original_archive_fields_for_each_view(self):
        views=[{"id":"first","actions":2},{"id":"second","actions":3}]
        fields=[(bytes([10+i])*(4*272*v["actions"]),bytes([20+i])*(4*256),
                 bytes([30+i])*(4*48*v["actions"])) for i,v in enumerate(views)]
        wire=frame({"views":views,"done":[]},b"".join(x for row in fields for x in row))
        worker=worker_with_reply(wire)
        result=worker.request({"op":"step"})
        self.assertEqual(worker.bytes,len(wire))
        restored=decode(encode(result))
        for actual,stored,expected in zip(result["views"],restored["views"],fields):
            for key,data in zip(("base","context","options"),expected):
                self.assertEqual(actual[key],data)
                self.assertEqual(stored[key],base64.b64encode(data).decode("ascii"))

    def test_old_worker_and_errors_are_still_readable(self):
        old=worker_with_reply(b'{"views":[],"done":[]}\n')
        self.assertEqual(old.request({})["done"],[])
        with self.assertRaisesRegex(RuntimeError,"test error"):
            worker_with_reply(frame({"error":"test error"},b"")).request({})
        good=frame({"views":[{"actions":2}]},bytes(4*(2*320+256)))
        with self.assertRaises(EOFError):worker_with_reply(good[:-1]).request({})
        with self.assertRaises(ValueError):worker_with_reply(frame({"views":[]},b"!")).request({})

    def test_invalid_binary_sizes_fail_before_reading_body(self):
        body=bytes(4*(320+256))
        for bad in (True,1.,0,-2,"1",None):
            with self.subTest(bad=bad),self.assertRaisesRegex(ValueError,"action count"):
                worker_with_reply(frame({"views":[{"actions":bad}]},body)).request({})
        with self.assertRaisesRegex(ValueError,"Conflicting"):
            worker_with_reply(frame({"views":[{"actions":1,"codec":"zstd-f32-v1"}]},body)).request({})
        meta=b'{"views":[]}'
        with self.assertRaisesRegex(EOFError,"metadata"):
            worker_with_reply(b"\x1e"+struct.pack("<II",len(meta)+1,0)+meta).request({})
        with patch("dual_history_rollouts.MAX_FRAME_BYTES",30):
            with self.assertRaisesRegex(ValueError,"frame size"):
                worker_with_reply(b"\x1e"+struct.pack("<II",20,20)).request({})
            with self.assertRaisesRegex(ValueError,"line size"):
                worker_with_reply(b" "*32+b"\n").request({})
        with self.assertRaisesRegex(EOFError,"JSON line"):
            worker_with_reply(meta).request({})

    def test_independent_model_tickets_keep_their_assignments_and_errors(self):
        def choose(model,views,**_):
            if model=="bad":raise ValueError("bad candidate")
            return [(model,x) for x in views]
        service=Inference(choose,42)
        try:
            first=service.submit("a",[1,2],1,True)
            second=service.submit("b",[3],1,True)
            self.assertEqual(second.result(timeout=4),[("b",3)])
            self.assertEqual(first.result(timeout=4),[("a",1),("a",2)])
            with self.assertRaisesRegex(ValueError,"bad candidate"):
                service.submit("bad",[4],1,True).result(timeout=4)
            self.assertEqual(service.score("a",[5],1,True),[("a",5)])
        finally:service.close()

    def test_queued_cancellation_and_close_are_isolated(self):
        busy=threading.Event();resume=threading.Event();seen=[]
        def choose(model,views,**_):
            seen.append(views)
            if model=="hold":
                busy.set()
                if not resume.wait(3):raise AssertionError("Missing test release")
            return views
        service=Inference(choose,120)
        try:
            first=service.submit("hold",[1],1,True)
            self.assertTrue(busy.wait(3))
            canceled=service.submit("other",[2],1,True)
            kept=service.submit("other",[3],1,True)
            self.assertTrue(canceled.cancel())
            self.assertFalse(first.cancel())
            closing=threading.Thread(target=service.close);closing.start()
            resume.set();closing.join(timeout=3)
            self.assertFalse(closing.is_alive())
            self.assertEqual(first.result(timeout=3),[1])
            self.assertEqual(kept.result(timeout=3),[3])
            self.assertTrue(canceled.cancelled())
            self.assertEqual(seen,[[1],[3]])
            with self.assertRaisesRegex(RuntimeError,"closed"):
                service.submit("other",[4],1,True)
        finally:
            resume.set()
            service.close()


if __name__=="__main__":unittest.main()
