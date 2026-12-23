import unittest
from compile import Compiler

class LanguageTests(unittest.TestCase):
    def test_st_xml(self):
        c=Compiler()
        c.xml(b'''<pou name="MAIN" pouType="program"><interface><localVars>
        <variable name="A" address="%IX0.0"><type><BOOL/></type></variable>
        <variable name="Q" address="%QX0.0"><type><BOOL/></type></variable>
        </localVars></interface><body><ST><xhtml xmlns="http://www.w3.org/1999/xhtml"><![CDATA[
        q := NOT (A OR FALSE) AND TRUE;
        ]]></xhtml></ST></body></pou>''','main')
        self.assertEqual(c.code,[['I0','FALSE','OR','NOT','TRUE','AND','=Q0']])

    def test_parallel(self):
        import xml.etree.ElementTree as ET
        c=Compiler()
        c.declare('A','%IX0.1')
        c.declare('Q','%QX0.1')
        c.ld(ET.fromstring('''<LD><leftPowerRail localId="1"/>
        <contact localId="2"><connectionPointIn><connection refLocalId="1"/></connectionPointIn><variable>A</variable></contact>
        <coil localId="3"><connectionPointIn><connection refLocalId="2"/><connection refLocalId="1"/></connectionPointIn><variable>Q</variable></coil></LD>'''))
        self.assertEqual(c.code,[['TRUE','I1','AND','TRUE','OR','=Q1']])

    def test_invalid_input(self):
        for text in ['A := TRUE;', 'Q := BAD;', 'Q := TON(A);','Q := A OR;', 'Q := A + TRUE;']:
            c=Compiler()
            c.declare('A','%IX0.0')
            c.declare('Q','%QX0.0')
            with self.assertRaises(ValueError):
                c.st(text)

if __name__=='__main__':
    unittest.main()
