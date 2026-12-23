from pathlib import Path
import unittest
from compile import Compiler, compile_file

EXAMPLES = Path(__file__).with_name('examples')


def batch_reference(ir, sequence):
    # Independent oracle for the two example programs only (10 ms STEP).
    bits = {}
    since = None
    count = 0
    previous = False
    for tick, mask in enumerate(sequence):
        bits.update(I0=bool(mask & 1), I1=bool(mask & 2))
        for statement in ir.splitlines():
            *inputs, op = statement.split()
            if op.startswith('='):
                bits[op[1:]] = bits[inputs[0]]
            elif op.startswith('TON:'):
                if not bits[inputs[0]]:
                    since = None
                elif since is None:
                    since = tick
                bits['B0'] = since is not None and tick-since >= 3
            elif op.startswith('CTU:'):
                signal = bits[inputs[0]]
                count = 0 if bits[inputs[1]] else count + int(signal and not previous)
                previous = signal
                bits['B1'] = count >= 2
            else:
                raise ValueError(op)
        yield int(bits['Q0']) + 2*int(bits['Q1'])


class BlockTests(unittest.TestCase):
    def test_batch(self):
        for ext in ('xml','st'):
            ir=compile_file(EXAMPLES/('Batch.'+ext))
            self.assertEqual(ir.count('TON:0:30'),1)
            self.assertEqual(ir.count('CTU:1:2'),1)
            seq=[1,1,1,0,1,1,1,1,1,0,1,1,1,1,0,2]
            self.assertEqual(list(batch_reference(ir,seq)),[0,0,0,0,0,0,0,1,1,0,0,0,0,3,2,0])

    def test_instances(self):
        c=Compiler()
        c.st('''FUNCTION_BLOCK Gate
        VAR_INPUT X:BOOL; END_VAR
        VAR_OUTPUT OK:BOOL; END_VAR
        VAR Delay:TOF; END_VAR
        Delay(IN:=X, PT:=TIME#2s);
        OK:=Delay.Q;
        END_FUNCTION_BLOCK
        VAR A:Gate; B:Gate; END_VAR
        A(X:=TRUE); B(X:=FALSE);''')
        self.assertEqual(c.code,[['TRUE','=L0'],['L0','TOF:0:2000'],['B0','=L1'],
                                 ['FALSE','=L2'],['L2','TOF:1:2000'],['B1','=L3']])

    def test_standard_blocks(self):
        c=Compiler()
        c.st('''VAR A:TP; B:CTD; C:R_TRIG; D:F_TRIG; END_VAR
        A(PT:=T#1m,IN:=TRUE); B(PV:=42,LD:=FALSE,CD:=A.Q);
        C(CLK:=B.Q); D(CLK:=NOT C.Q);''')
        self.assertEqual(c.code,[['TRUE','TP:0:60000'],['B0','FALSE','CTD:1:42'],
                                 ['B1','R_TRIG:2:0'],['B2','NOT','F_TRIG:3:0']])

    def test_project_local_fb(self):
        c=Compiler()
        c.xml(b"""<pous>
        <pou name="Invert" pouType="functionBlock"><interface>
        <inputVars><variable name="X"><type><BOOL/></type></variable></inputVars>
        <outputVars><variable name="Q"><type><BOOL/></type></variable></outputVars>
        </interface><body><ST>Q := NOT X;</ST></body></pou>
        <pou name="Main" pouType="program"><interface><localVars>
        <variable name="Inst"><type><derived name="Invert"/></type></variable>
        <variable name="Out" address="%QX0.0"><type><BOOL/></type></variable>
        </localVars></interface><body><ST>Inst(X:=TRUE); Out:=Inst.Q;</ST></body></pou>
        </pous>""", None)
        self.assertEqual(c.code,[['TRUE','=L0'],['L0','NOT','=L1'],['L1','=Q0']])

    def test_invalid(self):
        call='D(IN:=TRUE,PT:=T#10ms);'
        for body in [call*2, 'D(IN:=TRUE);','D(IN:=TRUE,PT:=5);',call+'D.Q:=TRUE;',
                     'D(IN:=D.Q,PT:=T#0ms);','D(IN:=TRUE,PT:=T#999999999m);']:
            with self.assertRaises(ValueError):
                Compiler().st('VAR D:TON; END_VAR '+body)


if __name__=='__main__':
    unittest.main()
