"""Local bridge contract tests, without binding sockets or importing MLX."""
import io, json, tempfile, unittest, wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import run_structure_lab as bridge

def wav(seconds):
    buffer=io.BytesIO()
    with wave.open(buffer,'wb') as f:
        f.setnchannels(1);f.setsampwidth(2);f.setframerate(22050);f.writeframes(b'\0\0'*22050*seconds)
    return buffer.getvalue()

class BridgeTests(unittest.TestCase):
    def request(self,body,origin='http://127.0.0.1:8765',fmt='wav'):
        h=bridge.Handler.__new__(bridge.Handler)
        h.server=SimpleNamespace(server_port=8765)
        h.headers={'Host':'127.0.0.1:8765','Origin':origin,'Content-Length':str(len(body))}
        h.path=f'/api/analyze?format={fmt}&mode=live';h.rfile=io.BytesIO(body);result=[]
        h.send_json=lambda code,data:result.append((code,data))
        with patch.object(bridge,'find_backend',return_value=('/fake/allin1-mlx','mlx')):
            def fake_run(path,directory,live):
                self.assertTrue(live);self.assertEqual(path.read_bytes(),body)
                return {'segments':[{'start':0,'end':24,'label':'verse'}]}
            with patch.object(bridge,'run_model',side_effect=fake_run):h.do_POST()
        return result[0]
    def test_pcm(self):self.assertEqual(self.request(wav(24))[0],200)
    def test_short(self):self.assertEqual(self.request(wav(2))[0],400)
    def test_origin(self):self.assertEqual(self.request(wav(24),'https://untrusted.example')[0],403)
    def test_format(self):self.assertEqual(self.request(b'x',fmt='mp3')[0],400)
    def test_busy(self):
        with bridge.MODEL_LOCK:self.assertEqual(self.request(wav(24))[0],409)
    def test_command(self):
        args=bridge.make_command('/fake','mlx','track.wav','struct',True)
        self.assertEqual(args[args.index('--model')+1],'harmonix-fold0')
        self.assertIn('--mlx-cli',args)
        self.assertNotIn('--model',bridge.make_command('/fake','mlx','track.wav','struct'))
    def test_single_fold_compat(self):
        class Legacy:
            def __call__(self, inputs, output_attentions=None):
                return SimpleNamespace(logits_beat=inputs, embeddings="embedding", attention=output_attentions)
        self.assertTrue(bridge.adapt_single_fold_call(Legacy))
        result=Legacy()(123,output_attentions=True,return_embeddings=False)
        self.assertEqual(result.logits_beat,123);self.assertIsNone(result.embeddings);self.assertTrue(result.attention)
        self.assertEqual(Legacy()(456).embeddings,"embedding")
        self.assertFalse(bridge.adapt_single_fold_call(Legacy))
    def test_new_signature_unchanged(self):
        class Current:
            def __call__(self, inputs, return_embeddings=True):return (inputs,return_embeddings)
        before=Current.__call__
        self.assertFalse(bridge.adapt_single_fold_call(Current));self.assertIs(Current.__call__,before)
    def test_vocal_activity_hysteresis(self):
        import numpy as np
        sr=8000; hop=2000
        # 4 seconds of silence/weak bleed, 3 s of vocal-like level, short
        # breath, then more presence and 2 seconds of absence. No music.
        levels=[.001]*16+[.10]*12+[.001]*3+[.10]*8+[.001]*8
        voice=np.repeat(np.asarray(levels,dtype=np.float32),hop)
        backing=np.full_like(voice,.10)
        stems={'vocals':np.stack([voice,-voice]),'bass':backing,'drums':backing*.1,'other':backing*.2}
        trace=bridge.vocal_activity_from_stems(stems,sr)
        frames=trace['frames'];self.assertEqual(len(frames),len(levels))
        self.assertEqual(frames[8],0);self.assertEqual(frames[17],1)
        self.assertEqual(frames[29:31],[1,1]);self.assertEqual(frames[-1],0)
    def test_vocal_tap_is_non_destructive(self):
        import numpy as np
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'voice.json';data=np.ones(8000,dtype=np.float32)*.1
            stems={'vocals':data,'bass':data*.1,'drums':data*.1,'other':data*.1}
            calls=[]
            module=SimpleNamespace(spectrogram_from_stems=lambda s,sr,**kw:calls.append((s,sr,kw)) or 'spec')
            bridge.attach_vocal_tap(module,path)
            self.assertEqual(module.spectrogram_from_stems(stems,8000,return_mx=True),'spec')
            self.assertEqual(bridge.read_vocal_trace(path)['frames'][-1],1);self.assertIs(calls[0][0],stems)
    def test_partial_model_error_keeps_vocals(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            def fake_process(args,**kwargs):
                trace=Path(kwargs['env']['MASCOT_VOCAL_TRACE_PATH'])
                trace.write_text(json.dumps({'source':'demucs','hop_seconds':.25,'frames':[0,1]}))
                return SimpleNamespace(returncode=1,stdout='',stderr='structure failure')
            with patch.object(bridge,'find_backend',return_value=('/fake','mlx')),patch.object(bridge.subprocess,'run',side_effect=fake_process):
                result=bridge.run_model(root/'track.wav',root,True)
            self.assertEqual(result['segments'],[]);self.assertEqual(result['vocal_activity']['frames'],[0,1]);self.assertIn('structure failure',result['structure_error'])
    def test_native_vocal_endpoint(self):
        h=bridge.Handler.__new__(bridge.Handler);h.server=SimpleNamespace(server_port=8765)
        data=b'\0\0'*11025;h.headers={'Host':'127.0.0.1:8765','Origin':'http://127.0.0.1:8765','Content-Length':str(len(data))}
        h.path='/api/vocal-stream?session=test&start=0';h.rfile=io.BytesIO(data);items=[];h.send_json=lambda code,body:items.append((code,body))
        class MockStream:
            def __init__(self,session,start):self.stream_id=session;self.expected=start;self.process=SimpleNamespace(poll=lambda:None)
            def push(self,start,pcm):self.expected=start+len(pcm)//2;return {'available':True,'result':None}
            def close(self):pass
        with patch.object(bridge,'VOCAL_SESSION',None),patch.object(bridge,'VOCAL_WORKER',SimpleNamespace(is_file=lambda:True)),patch.object(bridge,'NativeVocalStream',MockStream):
            h.do_POST();self.assertEqual(items[0][0],200)
        h.headers['Origin']='https://example.com';items.clear();h.do_POST();self.assertEqual(items[0][0],403)
    def test_model_result(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            def fake_process(args,**kwargs):
                (root/'struct'/'track.json').write_text(json.dumps({'path':'secret','segments':[{'start':0,'end':24,'label':'verse'}]}))
                return SimpleNamespace(returncode=0,stdout='',stderr='')
            with patch.object(bridge,'find_backend',return_value=('/fake','mlx')),patch.object(bridge.subprocess,'run',side_effect=fake_process):
                result=bridge.run_model(root/'track.wav',root,True)
            self.assertNotIn('path',result);self.assertTrue(result['runtime_seconds']>=0)

if __name__=='__main__':unittest.main()
