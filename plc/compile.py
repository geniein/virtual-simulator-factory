"""Offline PLCopen TC6 importer for a small, explicitly bounded BOOL subset."""
import argparse
import json
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET
from fb import Blocks, PINS, preset, check


class Compiler:
    def __init__(self, blocks=None):
        self.blocks=blocks or Blocks()
        self.instances={}
        self.called=set()
        self.readonly=set()
        self.tags = {}
        self.debug_tags = {}
        self.code = []

    def instance(self,name,typ):
        name,typ=name.upper(),typ.upper()
        check(name not in self.tags and name not in self.instances,'duplicate instance '+name)
        check(typ in PINS or typ in self.blocks.templates, 'unknown FB type '+typ)
        self.instances[name]=typ

    def declare(self, name, address):
        match = re.fullmatch(r'%([IQM])X([0-7])\.([0-7])', address.upper())
        check(match, 'expected %IX, %QX or %MX byte.bit (0..7): '+address)
        bank, byte, bit = match.groups()
        tag = bank + str(int(byte)*8 + int(bit))
        name = name.upper()
        check(name not in self.instances and name not in self.tags and tag not in self.tags.values(), 'duplicate name or address: '+name)
        self.tags[name] = tag

    def tag(self, name):
        key = name.strip().upper()
        check(key in self.tags, 'unknown variable: '+name)
        return self.tags[key]

    def store(self, name, expression):
        target = self.tag(name)
        check('.' not in name and name.upper() not in self.readonly and not target.startswith('I'), 'input is read-only: '+name)
        self.code.append(expression+['='+target])
        check(sum(map(len,self.code))<=4096,'instruction limit')

    def st(self, text, nested=False):
        text = re.sub(r'\(\*.*?\*\)|//[^\n]*',' ',text,flags=re.S)
        if not nested:
            text=self.blocks.extract(text)
        tokens = re.findall(r':=|(?:T|TIME)#\d+(?:MS|S|M)|\d+|[A-Za-z_]\w*(?:\.\w+)?|%\w+\.\d+|\S',text.upper())+['<EOF>']
        pos = 0

        def pop(expected=None):
            nonlocal pos
            t = tokens[pos]
            check(t!='<EOF>' and (not expected or t==expected), f'expected {expected}, got {t}')
            pos += 1
            return t

        def expr(level=0):
            t = pop()
            if t == '(':
                result = expr()
                pop(')')
            elif t == 'NOT':
                result = expr(3)+['NOT']
            elif t in ('TRUE','FALSE'):
                result = [t]
            else:
                result = [self.tag(t)]
            while {'OR':1,'AND':2}.get(tokens[pos],0)>level:
                op = pop()
                result += expr(1 if op=='OR' else 2)+[op]
            return result

        if tokens[pos]=='PROGRAM':
            pop()
            pop()
        while tokens[pos] in ('VAR','VAR_INPUT','VAR_OUTPUT'):
            pop()
            while tokens[pos]!='END_VAR':
                name = pop()
                check(not nested,'nested declarations unsupported')
                if tokens[pos]=='AT':
                    pop()
                    self.declare(name,pop())
                    pop(':')
                    pop('BOOL')
                else:
                    pop(':')
                    self.instance(name,pop())
                pop(';')
            pop()
        while tokens[pos] not in ('END_PROGRAM','<EOF>'):
            name = pop()
            if tokens[pos]=='(':
                pop()
                args={}
                while tokens[pos]!=')':
                    pin=pop()
                    check(pin not in args, 'duplicate pin '+pin)
                    pop(':=')
                    args[pin]=preset(pin,pop()) if pin in ('PT','PV') and self.instances.get(name) in PINS else expr()
                    if tokens[pos]!=')':
                        pop(',')
                pop(')')
                self.blocks.call(self,name,args)
            else:
                pop(':=')
                self.store(name,expr())
            pop(';')
        if tokens[pos]=='END_PROGRAM':
            pop()
        check(tokens[pos]=='<EOF>', 'multiple programs unsupported')

    def ld(self, body):
        elements = {}
        for e in body:
            check(e.tag in ('contact','coil','leftPowerRail','rightPowerRail','comment','block','inVariable'), 'unsupported LD: '+e.tag)
            key = e.attrib['localId']
            check(key not in elements,'duplicate localId')
            elements[key]=e
            check(e.get('storage','none')=='none' and e.get('edge','none')=='none','unsupported storage or edge')
        compiled=set()
        def wiring(port,trail):
            wires=port.findall('connection')
            check(wires,'unwired input')
            code=[]
            for i,w in enumerate(wires):
                src=elements[w.attrib['refLocalId']]
                check(src.tag!='coil','coil as wire source unsupported')
                if src.tag=='block':
                    check(w.get('formalParameter','Q').upper()=='Q','only Q output supported')
                code+=power(src,trail)
                if i:
                    code.append('OR')
                check(len(code)<=4096,'LD network too large')
            return code

        def power(e, trail):
            key=e.attrib['localId']
            check(key not in trail,'cyclic wire')
            if e.tag=='leftPowerRail':
                return ['TRUE']
            if e.tag=='inVariable':
                term=e.findtext('expression','').strip().upper()
                return [term if term in ('TRUE','FALSE') else self.tag(term)]
            if e.tag=='block':
                name=e.attrib['instanceName'].upper()
                if key not in compiled:
                    check(self.instances.get(name)==e.attrib['typeName'].upper(),'wrong LD block '+name)
                    args={}
                    for pin in e.findall('inputVariables/variable'):
                        param=pin.attrib['formalParameter'].upper()
                        check(param not in args and pin.get('negated','false') in ('false','0'),'invalid pin')
                        port=pin.find('connectionPointIn')
                        check(port is not None,'missing port '+param)
                        if param in ('PT','PV') and self.instances[name] in PINS:
                            wires=port.findall('connection')
                            check(len(wires)==1,'expected constant preset')
                            src=elements[wires[0].attrib['refLocalId']]
                            args[param]=preset(param,src.findtext('expression','').strip())
                        else:
                            args[param]=wiring(port,trail|{key})
                    self.blocks.call(self,name,args)
                    compiled.add(key)
                return [self.tag(name+'.Q')]
            check(e.tag in ('contact','coil'),'unexpected source: '+e.tag)
            port=e.find('connectionPointIn')
            check(port is not None,'disconnected element '+key)
            code=wiring(port,trail|{key})
            if e.tag=='contact':
                code.append(self.tag(e.findtext('variable','')))
            if e.get('negated') in ('true','1'):
                code.append('NOT')
            if e.tag=='contact':
                code.append('AND')
            return code
        for e in body:
            if e.tag=='block':
                power(e,set())
            if e.tag=='coil':
                self.store(e.findtext('variable',''),power(e,set()))

    def xml(self, data, name):
        check(b'<!DOCTYPE' not in data, 'DTD unsupported')
        root=ET.fromstring(data)
        for e in root.iter():
            e.tag=e.tag.split('}')[-1]
        programs=[e for e in root.iter('pou') if e.get('pouType')=='program'
                  and (not name or e.get('name','').upper()==name.upper())]
        check(len(programs)==1,'select one program using --pou NAME')
        program=programs[0]
        # Convert project-local ST FB declarations to the same template as a .st file.
        for fb in root.iter('pou'):
            if fb.get('pouType')!='functionBlock' or fb.find('body/ST') is None:
                continue
            parts=['FUNCTION_BLOCK '+fb.attrib['name']]
            for group in fb.findall('interface/*'):
                role={'inputVars':'VAR_INPUT','outputVars':'VAR_OUTPUT','localVars':'VAR'}.get(group.tag)
                check(role,'unsupported FB declaration '+group.tag)
                parts.append(role)
                for member in group.findall('variable'):
                    check(member.find('initialValue') is None and not member.get('address'),'unsupported FB member')
                    derived=member.find('type/derived')
                    typ=derived.attrib['name'] if derived is not None else 'BOOL'
                    check(derived is not None or member.find('type/BOOL') is not None,'unsupported FB type')
                    parts.append(member.attrib['name']+' : '+typ+';')
                parts.append('END_VAR')
            parts.extend([''.join(fb.find('body/ST').itertext()),'END_FUNCTION_BLOCK'])
            self.st('\n'.join(parts))
        for v in program.findall('interface/*/variable'):
            check(v.find('initialValue') is None,'initializers unsupported')
            derived=v.find('type/derived')
            if derived is not None:
                self.instance(v.attrib['name'],derived.attrib['name'])
            else:
                check(v.find('type/BOOL') is not None,'expected BOOL or standard FB')
                self.declare(v.attrib['name'],v.get('address',''))
        body=program.find('body')
        check(body is not None and len(body)==1,'one LD or ST body required')
        if body[0].tag=='ST':
            self.st(''.join(body[0].itertext()))
        elif body[0].tag=='LD':
            self.ld(body[0])
        else:
            raise ValueError('unsupported body '+body[0].tag)


def compile_file(path,name=None,symbols=None):
    c=Compiler()
    if path.suffix.lower()=='.st':
        c.st(path.read_text(encoding='utf-8-sig'))
    else:
        c.xml(path.read_bytes(),name)
    check(c.code,'empty program')
    if symbols:
        symbols.write_text(json.dumps(dict(tags={**c.tags,**c.debug_tags},networks=c.code)),encoding='utf8')
    return ''.join(' '.join(line)+'\n' for line in c.code)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('source',type=Path)
    parser.add_argument('--pou')
    parser.add_argument('--symbols',type=Path)
    parser.add_argument('-o',type=Path)
    args=parser.parse_args()
    try:
        ir=compile_file(args.source,args.pou,args.symbols)
        if args.o:
            args.o.write_text(ir,encoding='ascii')
        else:
            sys.stdout.write(ir)
    except (ValueError, KeyError, ET.ParseError, RecursionError, OSError) as e:
        sys.exit('PLC compile error: '+str(e))
